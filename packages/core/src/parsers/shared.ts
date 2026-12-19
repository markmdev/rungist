import { sha256 } from '../provenance.js';
import type { RedactionReport, RuleCount, RunStep, SourceSession, ToolCall, Usage } from '../schema.js';

export const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
export const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
export const string = (v: unknown): string | undefined => typeof v === 'string' ? v : undefined;
export const number = (v: unknown): number | undefined => typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;
export const nat = (v: unknown) => Math.max(0, number(v) ?? 0);
export const timestamp = (v: unknown): string | undefined => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined;
export const zeroUsage = (): Usage => ({ calls: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: 0 });
export function addUsage(a: Usage, b: Usage): void { for (const k of Object.keys(a) as (keyof Usage)[]) a[k] += b[k]; }
export function count(map: Map<string, number>, rule: string): void { map.set(rule, (map.get(rule) ?? 0) + 1); }
export const ruleCounts = (map: Map<string, number>): RuleCount[] => [...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([rule, count]) => ({ rule, count }));
export const newReport = (): RedactionReport => ({ engineVersion: 'rungist-redact-v1', dropped: [], withheldOutputs: 0, replaced: [], reviewedByPublisher: false });
export interface ParsedSession<A extends string = SourceSession['agent']> {
  session: Omit<SourceSession, 'agent'> & { agent: A }; steps: RunStep[]; dropped: RuleCount[];
  toolCwds: WeakMap<ToolCall, string>; unsafeToolEvidence: WeakMap<ToolCall, string>;
  commitHints: Map<RunStep, string>;
}
export function readLines(raw: string, drops: Map<string, number>, privateKeys: RegExp, inspect?: (this: object, key: string, value: unknown) => void) {
  const rows: Record<string, unknown>[] = [];
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line, function (key, value: unknown) {
        inspect?.call(this, key, value);
        if (privateKeys.test(key)) { count(drops, key.startsWith('creator_') ? 'creator_*' : key); return undefined; }
        return value;
      });
      if (Object.keys(record(parsed)).length) rows.push(record(parsed));
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; count(drops, 'invalid-jsonl'); }
  }
  return rows;
}
export const bounds = (values: unknown[]): [string, string] => {
  const dates = values.map(timestamp).filter((d): d is string => !!d).sort();
  if (!dates.length) throw new Error('Session contains no valid timestamps');
  return [dates[0], dates.at(-1)!];
};
export async function parsedSession<A extends string>(raw: string, agent: A, provider: string, requestedModel: string, times: [string, string], steps: RunStep[], drops: Map<string, number>, toolCwds: ParsedSession['toolCwds'], commitHints: ParsedSession['commitHints'], unsafeToolEvidence: ParsedSession['unsafeToolEvidence'] = new WeakMap()): Promise<ParsedSession<A>> {
  const usage = zeroUsage();
  for (const [i, step] of steps.entries()) { step.index = i; addUsage(usage, step.usage); }
  return { session: { agent, provider, requestedModel, startedAt: times[0], endedAt: times[1], rawSha256: await sha256(raw), usage }, steps, dropped: ruleCounts(drops), toolCwds, commitHints, unsafeToolEvidence };
}
export function content(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  const parts = array(v).flatMap(part => { const p = record(part); return ['input_text', 'output_text', 'text'].includes(String(p.type)) && typeof p.text === 'string' ? [p.text] : []; });
  return parts.length ? parts.join('\n') : undefined;
}
export function argumentsOf(v: unknown, privateKeys?: RegExp, drops?: Map<string, number>): Record<string, unknown> {
  if (typeof v !== 'string') return record(v);
  try { return record(JSON.parse(v, (key, value: unknown) => {
    if (!privateKeys?.test(key)) return value;
    if (drops) count(drops, key.startsWith('creator_') ? 'creator_*' : key);
    return undefined;
  })); } catch (error) { if (error instanceof SyntaxError) return {}; throw error; }
}
export function commandOf(o: Record<string, unknown>): string | undefined {
  return string(o.cmd) ?? string(o.command) ?? (Array.isArray(o.command) && o.command.every(s => typeof s === 'string') ? o.command.join(' ') : undefined);
}
export function makeTool(name: string, args: Record<string, unknown>): ToolCall {
  const category = /^(?:exec_command|shell(?:_command)?|run_shell_command|bash|terminal|run_terminal_cmd|write_stdin)$/i.test(name) ? 'shell' : /^(?:mcp__|mcp\.)/i.test(name) ? 'mcp' : /web|browse|fetch/i.test(name) ? 'web' : /search|grep|glob/i.test(name) ? 'search' : /image|screenshot/i.test(name) ? 'image' : /patch|read|write|edit|file/i.test(name) ? 'file' : 'other';
  if (/^write_stdin$/i.test(name)) {
    const chars = string(args.chars)?.trim();
    return { name, category, input: chars ? chars : 'poll running process' };
  }
  return { name, category, input: commandOf(args) ?? string(args.patch) ?? JSON.stringify(args) };
}
export const commitFromOutput = (out: string | undefined): string | undefined => out?.match(/^\[[^\]\r\n]+\s([a-f0-9]{7,64})\]\s/m)?.[1];
export const isCheckpoint = (tool: ToolCall): boolean => /(?:^|[\s/])rungist\s+checkpoint\b/.test(tool.input);
export const isTest = (tool: ToolCall): boolean => /(?:^|[\s;&|])(?:npm\s+(?:run\s+)?(?:test|build|typecheck)|vitest|tsc|pytest|cargo\s+test|wrangler\s+deploy)\b/.test(tool.input);
export const excerpt = (text: string, limit: number): string => text.trim().replace(/\s+/g, ' ').slice(0, limit);
export function truncateWords(text: string, max: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (max <= 0) return '';
  if (clean.length <= max) return clean;
  let boundary = 0;
  for (const match of clean.matchAll(/\s+|[,;:.!?](?=\s)|[–—]/g)) {
    const end = match.index + (/^\s/.test(match[0]) ? 0 : match[0].length);
    if (end >= max) break;
    boundary = end;
  }
  return `${clean.slice(0, boundary).trimEnd()}…`;
}
export const commitTitle = (commit: NonNullable<RunStep['commit']>): string => {
  const subject = commit.message.split(/\r?\n/, 1)[0].trim();
  return subject ? `Commit: ${truncateWords(subject, 48)}` : 'Commit changes';
};
export function assistantTitle(messages: string[]): string | undefined {
  for (const message of messages) {
    const text = message.replace(/```[\s\S]*?(?:```|$)/g, '').replace(/`[^`]*`/g, '')
      .replace(/!?(?:\[([^\]]*)\])\([^)]*\)/g, '$1')
      .replace(/\[(?:OUTSIDE_WORKSPACE|REDACTED)\]|(?:^|\s)[^\s]*[\\/][^\s]*/g, ' ')
      .replace(/^[\s#>*-]+/, '').replace(/[*_~`]/g, '');
    const clause = text.split(/\r?\n|[.!?,;:](?=\s|$)/, 1)[0].trim();
    if (/\p{L}/u.test(clause) && !/^run\s+(?:python3?\b|poll running process\b|set\s+-|cd\b|\[command withheld\b)/i.test(clause)) return truncateWords(clause, 56);
  }
}
export function toolFiles(tool: ToolCall): string[] {
  if (tool.category !== 'file') return [];
  return [...new Set([...tool.input.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm),
    ...tool.input.matchAll(/"(?:file_path|filePath|path|absolute_path)"\s*:\s*"([^"\n]+)"/g)].map(match => match[1].trim()).filter(Boolean))];
}
export function titleFor(tool: ToolCall, cwd?: string): string {
  if (tool.withheld === 'outside-workspace') return 'Inspect outside path';
  if (isCheckpoint(tool)) return 'Capture checkpoint';
  if (commitFromOutput(tool.output) && /\bgit\s+commit\b/.test(tool.input)) return 'Commit changes';
  const files = toolFiles(tool).map(path => cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)
    .filter(path => !/^(?:[\\/]|[A-Za-z]:|~|\$|\[)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path));
  if (files.length) {
    const adding = /^\*\*\* Add File:/m.test(tool.input) && !/^\*\*\* (?:Update|Delete) File:/m.test(tool.input);
    const pkg = files[0].match(/^(?:\.\/)?(packages\/[\w.-]+)\//)?.[1];
    const target = pkg && files.length > 1 && files.every(path => path.replace(/^\.\//, '').startsWith(`${pkg}/`)) ? pkg : files[0];
    const action = adding ? (target === pkg ? 'Scaffold' : 'Add') : /read/i.test(tool.name) ? 'Read' : 'Edit';
    return truncateWords(`${action} ${target}`, 56);
  }
  if (tool.category === 'shell') {
    const input = tool.input.trim();
    const cmd = /^[\s\S]*?<<[^\r\n]*/.exec(input)?.[0] ?? input;
    const pkg = cmd.match(/(?:packages\/|@rungist\/)([\w.-]+)/)?.[1] ?? cwd?.match(/(?:^|\/)packages\/([\w.-]+)/)?.[1];
    const build = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b/.test(cmd);
    const typecheck = /\b(?:typecheck|tsc)\b/.test(cmd);
    if (/\bwrangler\s+dev\b/.test(cmd)) return 'Run wrangler dev smoke test';
    if (/\bwrangler\s+deploy\b/.test(cmd)) return 'Deploy Cloudflare Worker';
    if (/\bplaywright\s+test\b/.test(cmd)) return 'Run Playwright verification';
    if (build && typecheck) return 'Build & typecheck';
    if (pkg && isTest(tool)) return truncateWords(`${typecheck ? 'Typecheck' : build ? 'Build' : 'Test'} packages/${pkg}`, 56);
    if (typecheck) return 'Typecheck project';
    if (build) return 'Build project';
    if (isTest(tool)) return 'Run tests';
    if (/\bgit\s+status\b/.test(cmd)) return 'Inspect git status';
    if (/^write_stdin$/i.test(tool.name) || cmd === 'poll running process') return 'Check running command';
    if (/\bpython3?\b[^\r\n]*<<-?\s*['"\w]/.test(cmd)) return 'Run verification script';
    return 'Run command';
  }
  if (tool.category === 'file') return /read/i.test(tool.name) ? 'Read file' : 'Update files';
  return truncateWords(tool.name.replaceAll('_', ' '), 56) || 'Use tool';
}
export const newStep = (at: string, kind: RunStep['kind'], title: string): RunStep => ({ index: 0, session: 0, kind, title, startedAt: at, endedAt: at, messages: [], tools: [], usage: zeroUsage() });
