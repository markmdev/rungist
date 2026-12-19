import type { RunStep, SourceSession, Usage } from '../schema.js';
import type { ParsedSession } from './shared.js';
import { addUsage, number, record, string, timestamp, zeroUsage } from './shared.js';

export type SessionFormat = SourceSession['agent'] | 'aider' | 'gemini' | 'generic-jsonl';
export interface ImportOptions {
  filename?: string;
  timestamp?: string;
  utcOffset?: string;
}
export interface Recording {
  unreportedUsage?: (keyof Usage)[];
  inputTokens?: number;
  reportedModels?: string[];
  routedModels?: string[];
  timeSource?: 'file' | 'local-clock';
}
export type ImportedSession<A extends SessionFormat = SessionFormat> = ParsedSession<A> & {
  session: ParsedSession<A>['session'] & Recording;
};

type Issue = 'EMPTY_INPUT' | 'UNKNOWN_FORMAT' | 'INVALID_JSON' | 'INVALID_RECORD' | 'INVALID_TIMESTAMP' |
  'MISSING_TIMESTAMP' | 'INVALID_USAGE' | 'TRUNCATED_EDIT' | 'NO_STEPS' | 'INCOMPLETE_CALL';
export class SessionParseError extends Error {
  constructor(readonly code: Issue, message: string, readonly line?: number) {
    super(line ? message + ' (line ' + line + ')' : message);
    this.name = 'SessionParseError';
  }
}
export type Row = Record<string, unknown>;
export function object(value: unknown, line?: number): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SessionParseError('INVALID_RECORD', 'Expected a session record.', line);
  }
  return record(value);
}
export function json(text: string, line?: number): unknown {
  try { return JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new SessionParseError('INVALID_JSON', 'Malformed or truncated JSON.', line);
  }
}
export function rowsOf(raw: string): Row[] {
  const rows: Row[] = [];
  let line = 0;
  const clean = raw.replace(/^\uFEFF/, '');
  const first = clean.trimStart().split('\n', 1)[0].trimEnd();
  if (first && !first.endsWith('}') && clean.trim().includes('\n')) return [object(json(clean))];
  for (const text of clean.split('\n')) {
    line++;
    if (text.trim()) rows.push(object(json(text, line), line));
  }
  if (!rows.length) throw new SessionParseError('EMPTY_INPUT', 'The session file is empty.');
  return rows;
}
export function checkSteps<A extends SessionFormat, T extends ImportedSession<A>>(parsed: T): T {
  const useful = parsed.steps.some(s => s.prompt?.trim() || s.tools.length || s.messages.some(m => m.trim()));
  if (!useful) throw new SessionParseError('NO_STEPS', 'No prompts, responses or tool calls were recorded.');
  return parsed;
}

export function instant(value: unknown): string | undefined {
  if (value == null) return;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value < 1e12 ? value * 1000 : value);
    if (Number.isFinite(date.valueOf())) return date.toISOString();
  }
  const iso = timestamp(value);
  if (!iso || !/(?:Z|[+-]\d\d:\d\d)$/i.test(String(value))) {
    throw new SessionParseError('INVALID_TIMESTAMP', 'Expected an ISO timestamp with offset or Unix time.');
  }
  return iso;
}
export function sessionTime(values: unknown[], options: ImportOptions): { times: [string, string]; timeSource?: 'file' } {
  const events = values.map(instant).filter((v): v is string => !!v).sort();
  if (events.length) return { times: [events[0], events[events.length - 1]] };
  const file = instant(options.timestamp);
  if (!file) throw new SessionParseError('MISSING_TIMESTAMP', 'No timestamp recorded. Supply the source file timestamp in options.timestamp.');
  return { times: [file, file], timeSource: 'file' };
}

export function metric(value: unknown): number | undefined {
  if (value == null) return;
  const n = number(value);
  if (n === undefined || n < 0) throw new SessionParseError('INVALID_USAGE', 'Token and call counts must be nonnegative safe integers.');
  return n;
}
type Fields = { [K in keyof Usage]?: number | undefined } & { inputTokens?: number | undefined };
export function splitUsage(input: unknown, cache: unknown, output: unknown, reasoning: unknown, calls: unknown): Fields {
  const total = metric(input), cached = metric(cache);
  return {
    calls: metric(calls), inputTokens: total, cacheReadTokens: cached,
    freshInputTokens: total !== undefined && cached !== undefined ? metric(total - cached) : undefined,
    outputTokens: metric(output), reasoningTokens: metric(reasoning),
  };
}
const keys = Object.keys(zeroUsage()) as (keyof Usage)[];
export class Measurements {
  private readonly missing = new Set<keyof Usage>();
  private readonly models = new Set<string>();
  private readonly routes = new Set<string>();
  private total: number | undefined = 0;
  private records = 0;

  model(reported: unknown, routed?: unknown): void {
    if (string(reported)?.trim()) this.models.add(String(reported).trim());
    if (string(routed)?.trim()) this.routes.add(String(routed).trim());
  }
  note(fields: Fields, step?: RunStep): Usage {
    this.records++;
    const usage = zeroUsage();
    for (const key of keys) {
      const n = metric(fields[key]);
      if (n === undefined) this.missing.add(key);
      else usage[key] = n;
    }
    const input = fields.inputTokens ?? (fields.freshInputTokens !== undefined && fields.cacheReadTokens !== undefined
      ? fields.freshInputTokens + fields.cacheReadTokens : undefined);
    this.total = this.total !== undefined && input !== undefined ? metric(this.total + input) : undefined;
    if (step) addUsage(step.usage, usage);
    return usage;
  }
  apply(session: ImportedSession['session']): void {
    for (const key of keys) metric(session.usage[key]);
    const missing = this.records ? [...this.missing] : keys.slice();
    if (missing.length) session.unreportedUsage = missing;
    if (this.records && this.total !== undefined && missing.includes('freshInputTokens')) session.inputTokens = this.total;
    if (this.models.size) session.reportedModels = [...this.models].sort();
    if (this.routes.size) session.routedModels = [...this.routes].sort();
  }
}
