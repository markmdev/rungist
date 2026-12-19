import { object, splitUsage } from './import.js';
import type { Measurements } from './import.js';
import { isSafeRepoUrl } from '../validate.js';
import type { RunStep, ToolCall, Usage } from '../schema.js';
import { addUsage, argumentsOf, array, bounds, commandOf, commitFromOutput, content, count, isCheckpoint, isTest, makeTool, nat, newStep, number, parsedSession, readLines, record, string, timestamp, titleFor, toolFiles, zeroUsage } from './shared.js';
import type { ParsedSession } from './shared.js';

const privateKeys = /^(?:creator_.*|base_instructions|developer_instructions|world_state|reasoning|rate_limits|response_id|thread_id|session_id|turn_id|root_turn_id)$/;
const allowed = new Set(['session_meta', 'turn_context', 'response_item', 'token_usage_record', 'event_msg']);
function backend(response: unknown): string | undefined {
  if (typeof response !== 'string' || response.length > 8192) return;
  for (const piece of response.split(/[.:]/).flatMap(s => [s, s.replace(/^resp_/, '')])) {
    try {
      const decoded = atob(piece.replaceAll('-', '+').replaceAll('_', '/'));
      const id = decoded.match(/model_id:[\s"']*([\w./:@+-]+)/)?.[1];
      if (id) return id;
    } catch (error) { if (error instanceof DOMException && error.name === 'InvalidCharacterError') continue; throw error; }
  }
}
function fileUriPath(value: string | undefined): string | undefined {
  if (!value || !/^file:\/\//i.test(value)) return value;
  try { return decodeURIComponent(new URL(value).pathname); } catch (error) { if (error instanceof TypeError || error instanceof URIError) return value; throw error; }
}
function tokenUsage(p: Record<string, unknown>, measurements?: Measurements): Usage {
  const raw = p.usage ?? p.token_usage ?? p;
  const u = measurements ? object(raw) : record(raw);
  const cachedTokens = u.cached_input_tokens ?? u.cache_read_input_tokens ?? record(u.input_tokens_details).cached_tokens;
  const reasoning = u.reasoning_output_tokens ?? u.reasoning_tokens ?? record(u.output_tokens_details).reasoning_tokens;
  if (measurements) {
    measurements.model(p.model ?? u.model, p.routed_model ?? p.backend_model);
    return measurements.note(splitUsage(u.input_tokens, cachedTokens, u.output_tokens, reasoning, u.calls ?? p.calls ?? 1));
  }
  const input = nat(u.input_tokens);
  const cached = Math.min(input, nat(cachedTokens));
  return { calls: number(u.calls ?? p.calls) ?? 1, freshInputTokens: input - cached, cacheReadTokens: cached, outputTokens: nat(u.output_tokens), reasoningTokens: nat(reasoning) };
}
export async function parseCodex(raw: string, measurements?: Measurements): Promise<ParsedSession> {
  const drops = new Map<string, number>();
  const backends = new Set<string>();
  const responseIds = new WeakMap<object, string>();
  const rows = readLines(raw, drops, privateKeys, function (this: object, key, value) {
    if (key === 'response_id' && typeof value === 'string') responseIds.set(this, value);
  }).filter(row => {
    const p = record(row.payload);
    const pass = allowed.has(String(row.type)) && (row.type !== 'event_msg' || ['item_completed', 'item.completed'].includes(String(p.type))) &&
      (row.type !== 'response_item' || ['message', 'function_call', 'function_call_output', 'web_search_call'].includes(String(p.type)));
    if (!pass) count(drops, p.type === 'reasoning' || p.type === 'world_state' ? String(p.type) : 'unlisted-record');
    return pass;
  });
  const meta = record(rows.find(r => r.type === 'session_meta')?.payload);
  const times = bounds([...rows.map(r => r.timestamp), meta.timestamp]);
  const contexts = rows.filter(r => r.type === 'turn_context').map(r => record(r.payload));
  const completions = new Map<string, { item: Record<string, unknown>; at?: string }>();
  const outputs = new Map<string, { output: string; at?: string }>();
  for (const row of rows) {
    const p = record(row.payload), i = record(p.item), at = timestamp(row.timestamp);
    if (row.type === 'event_msg' && typeof i.id === 'string') completions.set(i.id, { item: i, ...(at ? { at } : {}) });
    if (row.type === 'response_item' && p.type === 'function_call_output' && typeof p.call_id === 'string') {
      const output = content(p.output) ?? content(record(p.output).content) ?? string(record(p.output).text);
      if (output !== undefined) outputs.set(p.call_id, { output, ...(at ? { at } : {}) });
    }
  }
  const claimed = new Set(rows.flatMap(row => { const p = record(row.payload); return row.type === 'response_item' && p.type === 'function_call' && typeof (p.call_id ?? p.id) === 'string' ? [String(p.call_id ?? p.id)] : []; }));
  const steps: RunStep[] = [];
  const toolCwds = new WeakMap<ToolCall, string>(), unsafeEvidence = new WeakMap<ToolCall, string>();
  const commitHints = new Map<RunStep, string>();
  const seen = new Set<string>(), responses = new Set<string>();
  let current: RunStep | undefined, closed = false, contextCwd = string(meta.cwd), pending = zeroUsage();
  const start = (at: string, kind: RunStep['kind'], title: string) => {
    const s = newStep(at, kind, title);
    addUsage(s.usage, pending); pending = zeroUsage(); steps.push(s); current = s; closed = false;
    return s;
  };
  for (const row of rows) {
    const p = record(row.payload), at = timestamp(row.timestamp) ?? times[0];
    if (row.type === 'turn_context') { contextCwd = string(p.cwd) ?? contextCwd; continue; }
    if (row.type === 'token_usage_record') {
      const id = responseIds.get(p) ?? responseIds.get(row);
      if (id) { if (responses.has(id)) continue; responses.add(id); }
      const opaque = backend(id);
      if (opaque) backends.add(opaque);
      addUsage(current?.usage ?? pending, tokenUsage(p, measurements));
      if (current && at > current.endedAt) current.endedAt = at;
      continue;
    }
    // WHY: newer Codex builds run shell commands from inside a scripted tool, so the command exists only as its own completion record.
    const ran = row.type === 'event_msg' ? record(p.item) : {}, scripted = ran.type === 'CommandExecution' && typeof ran.id === 'string' && !claimed.has(ran.id);
    if (row.type !== 'response_item' && !scripted) continue;
    if (!scripted && p.type === 'message') {
      if (p.role !== 'user' && p.role !== 'assistant') { count(drops, p.role === 'developer' ? 'developer-message' : 'unlisted-role'); continue; }
      const body = content(p.content);
      if (body === undefined) continue;
      if (p.role === 'user') {
        const trimmed = body.trim();
        if (trimmed.startsWith('<environment_context>') && trimmed.endsWith('</environment_context>')) { count(drops, 'environment-context'); continue; }
        if (/^# AGENTS\.md instructions\b[^\n]*\n+<INSTRUCTIONS>/.test(trimmed) || (trimmed.startsWith('<user_instructions>') && trimmed.endsWith('</user_instructions>'))) { count(drops, 'agent-instructions'); continue; }
        start(at, 'prompt', 'User prompt').prompt = body;
      }
      else { const s = current ?? start(at, 'milestone', 'Agent response'); s.messages.push(body); if (at > s.endedAt) s.endedAt = at; }
      continue;
    }
    if (!scripted && p.type !== 'function_call' && p.type !== 'web_search_call') continue;
    const id = string(scripted ? ran.id : p.call_id ?? p.id);
    if (id) { if (seen.has(id)) { count(drops, 'duplicate-tool-call'); continue; } seen.add(id); }
    const completion = id ? completions.get(id) : undefined, output = id && !scripted ? outputs.get(id) : undefined;
    const i = completion?.item ?? {}, shell = array(ran.command), args = scripted ? { cmd: shell.length === 3 && /^-l?c$/.test(String(shell[1])) ? shell[2] : commandOf(ran) } : p.type === 'web_search_call' ? record(p.action) : argumentsOf(p.arguments, privateKeys, drops);
    const call = makeTool(scripted ? 'exec_command' : string(p.name) ?? (p.type === 'web_search_call' ? 'web_search' : 'tool'), args);
    const fuller = content(i.aggregated_output ?? i.output ?? i.stdout) ?? content(record(i.output).content);
    const body = fuller ?? output?.output;
    if (body !== undefined) call.output = body;
    if (body !== output?.output && output?.output) unsafeEvidence.set(call, output.output);
    const headerExit = body?.match(/^(?:Process exited with code |Exit code: )(-?\d+)\b/m)?.[1];
    const exit = number(i.exit_code ?? i.exitCode ?? (headerExit === undefined ? undefined : Number(headerExit)));
    if (exit !== undefined) call.exitCode = exit;
    const duration = i.duration_ms ?? i.durationMs ?? (typeof i.duration === 'number' ? i.duration : typeof record(i.duration).secs === 'number' ? Number(record(i.duration).secs) * 1000 + Number(record(i.duration).nanos ?? 0) / 1e6 : undefined);
    if (typeof duration === 'number' && duration >= 0 && Number.isSafeInteger(Math.round(duration))) call.durationMs = Math.round(duration);
    const cwd = fileUriPath(string(i.cwd ?? i.workdir ?? args.cwd ?? args.workdir)) ?? contextCwd;
    if (cwd) toolCwds.set(call, cwd);
    const sha = /\bgit\s+commit\b/.test(call.input) ? commitFromOutput(body) : undefined;
    const checkpoint = isCheckpoint(call);
    const testRun = isTest(call);
    const prior: RunStep | undefined = current;
    const promptBoundary = prior?.kind === 'prompt' && (checkpoint || !!sha || testRun);
    const s: RunStep = !prior || closed || checkpoint || promptBoundary || prior.tools.length >= 16 ? start(at, checkpoint ? 'checkpoint' : 'milestone', titleFor(call, cwd)) : prior;
    const isFirstFile = toolFiles(call).length > 0 && !s.tools.some(t => toolFiles(t).length > 0);
    s.tools.push(call);
    if (sha) {
      commitHints.set(s, sha);
      if (s.kind !== 'prompt') s.title = titleFor(call, cwd);
    } else if ((isFirstFile || (testRun && !s.tools.some(t => toolFiles(t).length))) && !commitHints.has(s) && s.kind === 'milestone') {
      s.title = titleFor(call, cwd);
    }
    const end = [s.endedAt, at, completion?.at, output?.at].filter((d): d is string => !!d).sort().at(-1)!;
    s.endedAt = end;
    if (checkpoint && call.exitCode !== undefined) s.checkpoint = { capturedBy: 'agent' };
    closed = checkpoint || !!sha || (testRun && (s.tools.length >= 5 || promptBoundary));
  }
  if (!steps.length && pending.calls) start(times[0], 'milestone', 'Recorded usage');
  const result = await parsedSession(raw, 'codex', string(meta.model_provider ?? meta.provider) ?? 'unknown', string(meta.requested_model ?? contexts.find(c => typeof c.model === 'string')?.model ?? meta.model) ?? 'unknown', times, steps, drops, toolCwds, commitHints, unsafeEvidence);
  if (backends.size) result.session.backends = backends.size;
  const version = string(meta.cli_version);
  if (version) result.session.cliVersion = version;
  const git = record(meta.git), url = git.repository_url ?? git.url, branch = string(git.branch), startCommit = string(git.commit_hash ?? git.startCommit);
  if (isSafeRepoUrl(url) && branch && startCommit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(startCommit)) result.session.repo = { url, branch, startCommit };
  return result;
}
