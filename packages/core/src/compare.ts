import { isNexusSession } from './facts.js';
import type { Recording } from './parsers/import.js';
import type { RunStep, SourceSession, Usage } from './schema.js';

type Session = Omit<SourceSession, 'usage' | 'agent'> & Recording & { agent: string; usage?: Partial<Usage> };
export interface Trace {
  sessions: readonly Session[];
  steps: readonly RunStep[];
}
type Amount = number | null;
type Totals = Record<keyof Usage | 'inputTokens' | 'cacheReadPercent', Amount>;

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
export function summarizeNexusTelemetry(trace: Trace) {
  const sessions = trace.sessions.flatMap((s, index) => isNexusSession(s) ? [{ index, s }] : []);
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
