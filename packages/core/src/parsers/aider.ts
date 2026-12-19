import { MAX_DIFF_BYTES, byteLength } from '../limits.js';
import type { RunStep } from '../schema.js';
import { checkSteps, Measurements, metric, sessionTime, SessionParseError } from './import.js';
import type { ImportedSession, ImportOptions } from './import.js';
import { count, makeTool, newStep, parsedSession, truncateWords } from './shared.js';

const header = /^# aider chat started at (.+)$/i;
const prompt = /^####(?:\s+(.*))?$/;
const search = /^<{5,9} SEARCH\s*$/;
const separator = /^={5,9}\s*$/;
const replace = /^>{5,9} REPLACE\s*$/;
const fence = /^\s*([\x60~]{3,})/;
const filename = (v: string) => v.trim().replace(/^[*\x60]+|[:*\x60]+$/g, '');
const reportFields: Record<string, 'sent' | 'received' | 'cacheHit' | 'cacheWrite'> = {
  sent: 'sent', received: 'received', 'cache hit': 'cacheHit', 'cache write': 'cacheWrite',
};
const exact = (v: string) => /^[\d,]+$/.test(v) ? metric(Number(v.replaceAll(',', ''))) : undefined;
const safePath = (v: string) => v && !/^(?:[\\/]|[a-z]:|~|\$)|(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/i.test(v);

export interface AiderReport {
  step: number;
  sent?: string;
  received?: string;
  cacheHit?: string;
  cacheWrite?: string;
  messageCostUsd?: string;
  sessionCostUsd?: string;
}
export function isAiderHistory(raw: string, name?: string): boolean {
  return /^####\s+\S/m.test(raw) && (/(?:^|[\\/])\.?aider\.chat\.history\.md$/i.test(name ?? '') ||
    /^(?:# aider chat started at |>\s*(?:Aider v|Tokens:|Applied edit to |Commit [a-f0-9]{7,})|<{5,9} SEARCH\s*$)/im.test(raw));
}
function attachChange(step: RunStep, path: string, before: string[], after: string[]) {
  if (!safePath(path)) return;
  const diff = ['--- a/' + path, '+++ b/' + path, ...before.map(s => '-' + s), ...after.map(s => '+' + s)].join('\n');
  step.changes = { source: 'tool', files: [{ path, status: 'modified', additions: after.length, deletions: before.length,
    ...(byteLength(diff) <= MAX_DIFF_BYTES ? { diff } : {}) }] };
}
export async function parseAider(raw: string, options: ImportOptions = {}): Promise<ImportedSession<'aider'> & { usageReports: AiderReport[] }> {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const dates = new Map<number, string>();
  let local = false;
  for (const [i, line] of lines.entries()) {
    const date = line.trimEnd().match(header)?.[1];
    if (!date) continue;
    const naive = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(date);
    if (naive && !options.utcOffset) local = true;
    dates.set(i, date.replace(' ', 'T') + (naive ? options.utcOffset ?? 'Z' : ''));
  }
  const { times, timeSource } = sessionTime([...dates.values()], options);
  const steps: RunStep[] = [], drops = new Map<string, number>(), commitHints = new Map<RunStep, string>();
  const usageReports: AiderReport[] = [], measurements = new Measurements();
  const edits = new Map<string, { step: RunStep; before: string[]; after: string[] }[]>();
  let at = times[0], current: RunStep | undefined, model: string | undefined, version: string | undefined;
  let block = '', lastFile = '', pending: string[] = [];
  const flush = () => {
    const body = pending.join('\n').trim();
    if (body && current) current.messages.push(body);
    pending = [];
  };
  const start = (kind: RunStep['kind'], title: string) => {
    current = newStep(at, kind, title);
    steps.push(current);
    return current;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], text = line.trimEnd();
    if (!block && dates.has(i)) {
      flush();
      at = new Date(dates.get(i)!).toISOString();
      current = undefined;
      edits.clear();
      continue;
    }
    if (!block && prompt.test(text)) {
      flush();
      edits.clear();
      const parts = [text.match(prompt)?.[1] ?? ''];
      while (i + 1 < lines.length && prompt.test(lines[i + 1])) parts.push(lines[++i].trimEnd().match(prompt)?.[1] ?? '');
      const body = parts.join('\n').trim();
      if (!body) throw new SessionParseError('INVALID_RECORD', 'Empty Aider prompt.', i + 1);
      current = start('prompt', 'User prompt');
      current.prompt = body;
      continue;
    }
    if (!block && text.startsWith('>')) {
      flush();
      const info = text.slice(1).trim();
      version ??= info.match(/^Aider v(\S+)/i)?.[1];
      const requested = info.match(/^(?:Main )?Model:\s*(\S+)/i)?.[1];
      model ??= requested;
      measurements.model(requested);
      if (!current) continue;
      const applied = info.match(/^Applied edit to (.+)$/i)?.[1];
      if (applied) {
        const path = filename(applied);
        for (const edit of edits.get(path) ?? []) attachChange(edit.step, path, edit.before, edit.after);
        edits.delete(path);
        continue;
      }
      const commit = info.match(/^Commit\s+([a-f0-9]{7,64})\b:?\s*(.*)$/i);
      if (commit) {
        current = start('milestone', 'Commit changes');
        commitHints.set(current, commit[1].toLowerCase());
        if (commit[2]) current.messages.push(commit[2]);
        continue;
      }
      if (/^(?:Tokens|Cost):/i.test(info)) {
        const report: AiderReport = { step: steps.length - 1 };
        for (const [, amount, label] of info.matchAll(/([\d,.]+[km]?)\s+(sent|received|cache hit|cache write)\b/gi)) {
          report[reportFields[label.toLowerCase()]] = amount;
        }
        const cost = info.match(/Cost:\s*\$([\d.]+)\s+message(?:,\s*\$([\d.]+)\s+session)?/i);
        if (cost) report.messageCostUsd = cost[1];
        if (cost?.[2]) report.sessionCostUsd = cost[2];
        if (Object.keys(report).length === 1) throw new SessionParseError('INVALID_USAGE', 'Malformed Aider usage report.', i + 1);
        usageReports.push(report);
        if (report.sent || report.received) {
          measurements.note({ cacheReadTokens: exact(report.cacheHit ?? ''), outputTokens: exact(report.received ?? '') }, current);
        }
        continue;
      }
      if (info) count(drops, 'aider-notice');
      continue;
    }
    if (!current) continue;
    const marker = text.match(fence)?.[1];
    if (marker) {
      if (!block) { block = marker; lastFile = filename(pending.at(-1) ?? ''); }
      else if (text.trim() === block) block = '';
      pending.push(line);
      continue;
    }
    if (!search.test(text)) { pending.push(line); continue; }
    if (pending.length && !fence.test(pending.at(-1)!)) lastFile = filename(pending.pop()!);
    else if (pending.length) { pending.pop(); pending.pop(); }
    flush();
    const before: string[] = [], after: string[] = [];
    const first = i;
    while (++i < lines.length && !separator.test(lines[i])) before.push(lines[i]);
    while (++i < lines.length && !replace.test(lines[i])) after.push(lines[i]);
    if (i >= lines.length || !lastFile) throw new SessionParseError('TRUNCATED_EDIT', 'Incomplete Aider SEARCH/REPLACE block or missing filename.', first + 1);
    current = start('milestone', 'Propose file edit');
    current.tools.push(makeTool('replace_in_file', { path: lastFile, search: before.join('\n'), replace: after.join('\n') }));
    const list = edits.get(lastFile) ?? [];
    list.push({ step: current, before, after });
    edits.set(lastFile, list);
    if (block && lines[i + 1]?.trim() === block) { block = ''; i++; }
  }
  if (block) throw new SessionParseError('TRUNCATED_EDIT', 'Unclosed Markdown code fence.', lines.length);
  flush();
  const parsed: ImportedSession<'aider'> = await parsedSession(raw, 'aider', 'unknown', model ?? 'unknown', times, steps, drops, new WeakMap(), commitHints);
  if (version) parsed.session.cliVersion = version;
  if (timeSource || local) parsed.session.timeSource = timeSource ?? 'local-clock';
  measurements.apply(parsed.session);
  return checkSteps({ ...parsed, usageReports });
}
