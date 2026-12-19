import { UNTRUSTED_HEADER } from './markdown.js';
import { toolFiles } from './parsers/shared.js';
import { auditAndScrubText } from './privacy-audit.js';
import type { Recording } from './parsers/import.js';
import type { RunStep, SourceSession, Usage } from './schema.js';

type Session = Omit<SourceSession, 'usage' | 'agent'> & Recording & { agent: string; usage?: Partial<Usage> };
export interface Trace {
  sessions: readonly Session[];
  steps: readonly RunStep[];
}
type Amount = number | null;
export interface Change { a: Amount; b: Amount; delta: Amount }
type Totals = Record<keyof Usage | 'inputTokens' | 'cacheReadPercent', Amount>;
export interface TraceComparison {
  tokens: Record<keyof Totals | 'callsPerCommit', Change>;
  workflow: {
    steps: Change; commits: Change; filesTouched: Change; uniqueTools: Change; durationSeconds: Change;
    filesAdded: string[]; filesRemoved: string[]; toolsAdded: string[]; toolsRemoved: string[];
  };
  prompts: {
    firstA: string | null; firstB: string | null; sameFirst: boolean | null;
    count: Change; deSlopIterations: Change; shared: number; overlapPercent: Amount;
  };
}

function sum(numbers: Amount[]): Amount {
  if (!numbers.length) return null;
  let total = 0;
  for (const value of numbers) {
    if (value === null || !Number.isSafeInteger(total + value)) return null;
    total += value;
  }
  return total;
}
const ratio = (a: Amount, b: Amount, scale = 1): Amount => a !== null && b ? (a * scale) / b : null;
function measured(session: Session, key: keyof Usage): Amount {
  const value = session.usage?.[key];
  if (value === undefined || !Number.isSafeInteger(value) || value < 0 || session.unreportedUsage?.includes(key)) return null;
  if (session.usage?.calls === 0 && Object.values(session.usage).every(n => n === 0)) return null;
  return value;
}
function totals(sessions: readonly Session[]): Totals {
  const total = (key: keyof Usage) => sum(sessions.map(s => measured(s, key)));
  const freshInputTokens = total('freshInputTokens'), cacheReadTokens = total('cacheReadTokens');
  const inputTokens = sum(sessions.map(s => s.inputTokens ?? sum([measured(s, 'freshInputTokens'), measured(s, 'cacheReadTokens')])));
  return { calls: total('calls'), inputTokens, freshInputTokens, cacheReadTokens, outputTokens: total('outputTokens'),
    reasoningTokens: total('reasoningTokens'), cacheReadPercent: ratio(cacheReadTokens, inputTokens, 100) };
}
const distinct = (values: string[]) => [...new Set(values)].sort();
const models = (values: string[]) => distinct(values.filter(s => s && s !== 'unknown'));
const nexusModel = (name: string) => /^(?:nexus(?:[/-]|$)|fireworks[/-]nexus(?:[/-]|$))/i.test(name);
function isNexus(session: Session) {
  if (nexusModel(session.requestedModel) || /^(?:fireworks[- ]?nexus|nexus)$/i.test(session.provider)) return true;
  const recorded = session.reportedModels;
  return session.requestedModel === 'unknown' && recorded?.length && recorded.every(nexusModel);
}
export function summarizeNexusTelemetry(trace: Trace) {
  const sessions = trace.sessions.flatMap((s, index) => isNexus(s) ? [{ index, s }] : []);
  const perSession = sessions.map(({ index, s }) => ({
    index, provider: s.provider, requestedModel: s.requestedModel, ...totals([s]),
    reportedModels: models(s.reportedModels ?? []), routedModels: models(s.routedModels ?? []),
    toolCalls: trace.steps.reduce((n, step) => n + (step.session === index ? step.tools.length : 0), 0),
  }));
  return {
    sessionCount: sessions.length, totalSessions: trace.sessions.length, perSession,
    ...totals(sessions.map(({ s }) => s)), toolCalls: perSession.reduce((n, s) => n + s.toolCalls, 0),
    requestedModels: models(perSession.map(s => s.requestedModel)),
    reportedModels: models(perSession.flatMap(s => s.reportedModels)),
    routedModels: models(perSession.flatMap(s => s.routedModels)),
  };
}
function duration(sessions: readonly Session[]): Amount {
  let first = Infinity, last = -Infinity;
  for (const session of sessions) {
    const a = Date.parse(session.startedAt), b = Date.parse(session.endedAt);
    if (session.timeSource || !Number.isFinite(a) || !Number.isFinite(b) || a > b) return null;
    first = Math.min(first, a);
    last = Math.max(last, b);
  }
  return last > first ? (last - first) / 1000 : null;
}
function facts(trace: Trace) {
  const usage = totals(trace.sessions);
  const commits = new Set(trace.steps.flatMap(s => s.commit ? [s.commit.sha] : [])).size;
  const files = new Set(trace.steps.flatMap(s => [
    ...s.changes?.files.map(f => f.path) ?? [],
    ...s.tools.filter(t => !t.withheld && (t.exitCode === 0 || t.exitCode === undefined && t.output !== undefined))
      .flatMap(toolFiles).filter(path => !/^(?:[\\/]|[a-z]:|~|\$|\[)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path)),
  ]));
  const tools = new Set(trace.steps.flatMap(s => s.tools.map(t => t.name)));
  const prompts = trace.steps.flatMap(s => s.prompt?.trim() ? [s.prompt.trim()] : []);
  const normalized = prompts.map(s => s.replace(/\s+/g, ' '));
  return { usage, commits, files, tools, prompts, unique: new Set(normalized), first: normalized[0] ?? null,
    deSlop: normalized.slice(1).filter(s => /\b(?:de[- ]?slop|(?:remove|cut|strip|reduce) (?:the )?(?:ai )?slop)\b/i.test(s)).length,
    callsPerCommit: ratio(usage.calls, commits), duration: duration(trace.sessions) };
}
const change = (a: Amount, b: Amount): Change => ({ a, b, delta: a === null || b === null ? null : b - a });
const difference = (a: Set<string>, b: Set<string>) => [...a].filter(s => !b.has(s)).sort();

export function compareTraces(traceA: Trace, traceB: Trace): TraceComparison {
  const a = facts(traceA), b = facts(traceB);
  const shared = [...a.unique].filter(s => b.unique.has(s)).length;
  const metric = (key: keyof Totals) => change(a.usage[key], b.usage[key]);
  return {
    tokens: {
      calls: metric('calls'), inputTokens: metric('inputTokens'), freshInputTokens: metric('freshInputTokens'),
      cacheReadTokens: metric('cacheReadTokens'), cacheReadPercent: metric('cacheReadPercent'), outputTokens: metric('outputTokens'),
      reasoningTokens: metric('reasoningTokens'), callsPerCommit: change(a.callsPerCommit, b.callsPerCommit),
    },
    workflow: {
      steps: change(traceA.steps.length, traceB.steps.length), commits: change(a.commits, b.commits),
      filesTouched: change(a.files.size, b.files.size), uniqueTools: change(a.tools.size, b.tools.size),
      durationSeconds: change(a.duration, b.duration), filesAdded: difference(b.files, a.files), filesRemoved: difference(a.files, b.files),
      toolsAdded: difference(b.tools, a.tools), toolsRemoved: difference(a.tools, b.tools),
    },
    prompts: {
      firstA: a.first, firstB: b.first, sameFirst: a.first && b.first ? a.first === b.first : null,
      count: change(a.prompts.length, b.prompts.length), deSlopIterations: change(a.deSlop, b.deSlop), shared,
      overlapPercent: ratio(shared, a.unique.size + b.unique.size - shared, 100),
    },
  };
}

function safe(text: string): string {
  return auditAndScrubText(text).text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/&/g, '&amp;').replace(/[\\|\x60*_{}\[\]()#!<>]/g, '\\$&');
}
const format = (n: Amount, unit = '') => n === null ? '—' : String(Number(n.toFixed(2))) + unit;
export function renderComparisonMarkdown(diff: TraceComparison): string {
  const { tokens: t, workflow: w, prompts: p } = diff;
  const lines = [UNTRUSTED_HEADER, '', '# Run comparison', '', '| Metric | Run A | Run B | B − A |', '| --- | ---: | ---: | ---: |'];
  function row(label: string, value: Change, percent = false) {
    const unit = percent ? '%' : '';
    const delta = (value.delta !== null && value.delta > 0 ? '+' : '') + format(value.delta, percent ? ' pp' : '');
    lines.push('| ' + [label, format(value.a, unit), format(value.b, unit), delta].join(' | ') + ' |');
  }
  row('Model calls', t.calls);
  row('Input tokens', t.inputTokens);
  row('Fresh input', t.freshInputTokens);
  row('Cache read', t.cacheReadTokens);
  row('Cache share of input', t.cacheReadPercent, true);
  row('Output tokens', t.outputTokens);
  row('Reasoning tokens', t.reasoningTokens);
  row('Calls per commit', t.callsPerCommit);
  row('Steps', w.steps);
  row('Distinct commits', w.commits);
  row('Files touched', w.filesTouched);
  row('Distinct tools', w.uniqueTools);
  row('Elapsed seconds', w.durationSeconds);
  row('Prompts', p.count);
  row('Explicit de-slop follow-ups', p.deSlopIterations);
  lines.push('', '— means unavailable. Cache share changes use percentage points.', '', '## Prompt overlap', '',
    p.shared + ' distinct prompts in common (' + format(p.overlapPercent, '%') + ' of the union).',
    '', '- **First prompt in A** ' + (p.firstA ? safe(p.firstA) : '—'),
    '- **First prompt in B** ' + (p.firstB ? safe(p.firstB) : '—'));
  for (const [title, list] of [['Files only in B', w.filesAdded], ['Files only in A', w.filesRemoved],
    ['Tools only in B', w.toolsAdded], ['Tools only in A', w.toolsRemoved]] as const) {
    if (list.length) lines.push('', '## ' + title, '', ...list.map(value => '- ' + safe(value)));
  }
  return lines.join('\n') + '\n';
}
