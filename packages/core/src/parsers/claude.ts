import { metric, object } from './import.js';
import type { Measurements } from './import.js';
import type { FileChange, RunStep, ToolCall, Usage } from '../schema.js';
import { MAX_DIFF_BYTES, byteLength } from '../limits.js';
import { addUsage, array, bounds, commitFromOutput, content, count, isCheckpoint, isTest, makeTool, nat, newStep, number, parsedSession, readLines, record, string, timestamp, titleFor } from './shared.js';
import type { ParsedSession } from './shared.js';

function mainChain(rows: Record<string, unknown>[], drops: Map<string, number>): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) if (typeof row.uuid === 'string') byId.set(row.uuid, row);
  const candidates = rows.filter(r => r.type === 'user' || r.type === 'assistant');
  const eligible = candidates.filter(r => {
    if (r.isSidechain === true || r.agentId !== undefined) { count(drops, 'sidechain'); return false; }
    return true;
  });
  if (!eligible.some(r => typeof r.uuid === 'string')) return eligible;
  const sorted = eligible.map((r, i) => ({ r, i })).sort((a, b) => (timestamp(b.r.timestamp) ?? '').localeCompare(timestamp(a.r.timestamp) ?? '') || b.i - a.i);
  for (const { r } of sorted) {
    const seen = new Set<Record<string, unknown>>();
    const chain: Record<string, unknown>[] = [];
    let cursor: Record<string, unknown> | undefined = r;
    while (cursor && !seen.has(cursor) && cursor.isSidechain !== true && cursor.agentId === undefined) {
      seen.add(cursor);
      if (cursor.type === 'user' || cursor.type === 'assistant') chain.push(cursor);
      cursor = byId.get(string(cursor.parentUuid) ?? '');
    }
    if (cursor) continue;
    for (const row of eligible) if (!seen.has(row)) count(drops, 'non-main-chain');
    return chain.reverse();
  }
  throw new Error('Claude transcript has no main chain');
}
function patch(result: Record<string, unknown>, input: Record<string, unknown>, cwd?: string): FileChange | undefined {
  const hunks = array(result.structuredPatch);
  let file = string(result.filePath ?? input.file_path ?? input.path)?.replaceAll('\\', '/');
  if (!file || !hunks.length) return;
  cwd = cwd?.replaceAll('\\', '/').replace(/\/$/, '');
  if (cwd && file.startsWith(cwd + '/')) file = file.slice(cwd.length + 1);
  if (/^(?:[A-Za-z]:|\/|~\/)|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f]/.test(file)) return;
  let additions = 0, deletions = 0;
  const status = result.type === 'create' ? 'added' : result.type === 'delete' ? 'deleted' : 'modified';
  const lines = [`--- ${status === 'added' ? '/dev/null' : 'a/' + file}`, `+++ ${status === 'deleted' ? '/dev/null' : 'b/' + file}`];
  for (const h of hunks) {
    const o = record(h), coords = [o.oldStart, o.oldLines, o.newStart, o.newLines];
    if (!coords.every(n => number(n) !== undefined && Number(n) >= 0) || !Array.isArray(o.lines) || !o.lines.every(l => typeof l === 'string' && /^[ +\\-]/.test(l))) return;
    const [os, ol, ns, nl] = coords;
    lines.push(`@@ -${os},${ol} +${ns},${nl} @@`);
    for (const line of o.lines as string[]) { if (line.startsWith('+')) additions++; if (line.startsWith('-')) deletions++; lines.push(line); }
  }
  const diff = lines.join('\n') + '\n';
  return { path: file, status, additions, deletions, ...(byteLength(diff) <= MAX_DIFF_BYTES ? { diff } : {}) };
}
function usageOf(value: unknown, measurements?: Measurements): Usage {
  const u = measurements ? object(value) : record(value);
  const fresh = nat(u.input_tokens) + nat(u.cache_creation_input_tokens), reasoning = u.reasoning_tokens ?? u.reasoning_output_tokens;
  if (measurements) {
    metric(u.cache_creation_input_tokens);
    return measurements.note({ calls: 1, freshInputTokens: metric(u.input_tokens) !== undefined ? fresh : undefined,
      cacheReadTokens: metric(u.cache_read_input_tokens), outputTokens: metric(u.output_tokens), reasoningTokens: metric(reasoning) });
  }
  return { calls: 1, freshInputTokens: fresh, cacheReadTokens: nat(u.cache_read_input_tokens), outputTokens: nat(u.output_tokens), reasoningTokens: nat(reasoning) };
}
export async function parseClaude(raw: string, measurements?: Measurements): Promise<ParsedSession> {
  const drops = new Map<string, number>();
  const rows = readLines(raw, drops, /^(?:accountUuid|organizationUuid|sessionId|requestId|agent_id)$/);
  const chain = mainChain(rows, drops);
  const times = bounds(chain.map(r => r.timestamp));
  const steps: RunStep[] = [], toolCwds = new WeakMap<ToolCall, string>();
  const commitHints = new Map<RunStep, string>();
  const results = new Map<string, { at: string; part: Record<string, unknown>; raw: unknown }>();
  const lastUsage = new Map<string, Record<string, unknown>>();
  for (const row of chain) {
    const msg = record(row.message);
    if (row.type === 'assistant' && typeof msg.id === 'string' && msg.usage) lastUsage.set(msg.id, measurements ? object(msg.usage) : record(msg.usage));
    if (row.type === 'user') for (const part of array(msg.content).map(record)) {
      if (part.type === 'tool_result' && typeof part.tool_use_id === 'string') results.set(part.tool_use_id, { at: timestamp(row.timestamp) ?? times[0], part, raw: row.toolUseResult });
    }
  }
  let current: RunStep | undefined, model: string | undefined, version: string | undefined, provider: string | undefined;
  const seenTools = new Set<string>(), billed = new Set<string>();
  const start = (at: string, kind: RunStep['kind'], title: string) => { const s = newStep(at, kind, title); steps.push(s); current = s; return s; };
  for (const row of chain) {
    const msg = record(row.message), at = timestamp(row.timestamp) ?? times[0];
    version ??= string(row.version); provider ??= string(row.provider);
    if (row.type === 'user') {
      if (row.isMeta === true) { count(drops, 'meta-message'); continue; }
      const prompt = content(msg.content);
      if (prompt !== undefined) start(at, 'prompt', 'User prompt').prompt = prompt;
      continue;
    }
    if (row.type !== 'assistant') continue;
    model ??= string(msg.model);
    measurements?.model(msg.model, msg.routed_model);
    let s = current ?? start(at, 'milestone', 'Agent response');
    s.endedAt = s.endedAt > at ? s.endedAt : at;
    const id = string(msg.id);
    if ((id ? lastUsage.has(id) && !billed.has(id) : msg.usage)) {
      addUsage(s.usage, usageOf(id ? lastUsage.get(id) : msg.usage, measurements));
      if (id) billed.add(id);
    } else if (!id || !lastUsage.has(id)) measurements?.note({});
    const text = content(msg.content);
    if (text !== undefined) s.messages.push(text);
    for (const p of array(msg.content).map(record)) {
      if (p.type === 'thinking' || p.type === 'redacted_thinking') { count(drops, 'reasoning'); continue; }
      if (p.type !== 'tool_use' || typeof p.name !== 'string' || typeof p.id !== 'string' || seenTools.has(p.id)) continue;
      seenTools.add(p.id);
      const input = record(p.input), call = makeTool(p.name, input), result = results.get(p.id), raw = record(result?.raw);
      const cwd = string(input.cwd ?? row.cwd);
      if (cwd) toolCwds.set(call, cwd);
      const out = content(result?.part.content) ?? string(raw.stdout ?? raw.stderr);
      if (out !== undefined) call.output = out;
      const exit = number(raw.exitCode ?? raw.exit_code);
      if (exit !== undefined) call.exitCode = exit;
      const duration = number(raw.durationMs ?? raw.duration_ms);
      if (duration !== undefined && duration >= 0) call.durationMs = duration;
      const sha = /\bgit\s+commit\b/.test(call.input) ? commitFromOutput(out) : undefined;
      if (sha || isTest(call) || isCheckpoint(call)) s = start(at, isCheckpoint(call) ? 'checkpoint' : 'milestone', titleFor(call));
      const change = result?.part.is_error === true ? undefined : patch(raw, input, cwd);
      if (change && s.changes?.files.some(f => f.path === change.path)) s = start(at, 'milestone', titleFor(call));
      if (sha) commitHints.set(s, sha);
      if (isCheckpoint(call) && result && result.part.is_error !== true) s.checkpoint = { capturedBy: 'agent' };
      if (!s.tools.length && s.title === 'Agent response') s.title = titleFor(call, cwd);
      s.tools.push(call);
      if (result && result.at > s.endedAt) s.endedAt = result.at;
      if (change) (s.changes ??= { source: 'tool', files: [] }).files.push(change);
    }
  }
  const result = await parsedSession(raw, 'claude-code', provider ?? 'unknown', model ?? 'unknown', times, steps, drops, toolCwds, commitHints);
  if (version) result.session.cliVersion = version;
  return result;
}
