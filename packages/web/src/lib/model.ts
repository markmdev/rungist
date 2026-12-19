import { cacheReadShare, commitFromOutput, isNexusSession, isSafeRepoUrl, isTest } from '@rungist/core';
import type { FileChange, RunGistBundle, RunStep, SourceSession, ToolCall, Usage } from '@rungist/core';
import { sLabel } from './format.js';

export const failed = (call: ToolCall): boolean => call.exitCode !== undefined && call.exitCode !== 0;
export const units = (step: RunStep): number => Math.max(1, step.tools.length);
export const stepMs = (step: RunStep): number => Math.max(0, Date.parse(step.endedAt) - Date.parse(step.startedAt));
export const runMs = (bundle: RunGistBundle): number => bundle.sessions.reduce((ms, s) => ms + Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt)), 0);
export const commandOf = (call: ToolCall): string => (call.input.split('\n').find(line => line.trim()) ?? call.name).replace(/\s+/g, ' ').trim().slice(0, 200);
export function resultOf(call: ToolCall): string {
  if (failed(call)) return `exit ${call.exitCode}`;
  if (call.withheld) return 'output withheld';
  const last = call.output?.split('\n').findLast(line => line.trim())?.replace(/\s+/g, ' ').trim() ?? '';
  return last.length > 44 ? `${last.slice(0, 43)}…` : last;
}
export const assetUrl = (sha256: string): string => `/a/${sha256}`;
export const safeRepoUrl = (url: string | undefined): string | undefined => isSafeRepoUrl(url) ? url : undefined;

export function promptOwner(steps: readonly RunStep[], index: number): number {
  for (let i = index; i >= 0; i--) if (steps[i].prompt !== undefined) return i;
  return -1;
}
export function priorShot(steps: readonly RunStep[], index: number): number {
  for (let i = index - 1; i >= 0; i--) if (steps[i].checkpoint?.asset) return i;
  return -1;
}
export function openingStep(steps: readonly RunStep[]): number {
  const shot = steps.findLastIndex(s => s.checkpoint?.asset);
  return shot >= 0 ? shot : steps.length - 1;
}
export function sumUsage(usages: readonly Usage[]): Usage {
  const total: Usage = { calls: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: 0 };
  for (const u of usages) for (const key of Object.keys(total) as (keyof Usage)[]) total[key] += u[key];
  return total;
}
export const inputTokens = (u: Usage): number => u.freshInputTokens + u.cacheReadTokens;
export const cachedShare = cacheReadShare;

export interface NexusSession { index: number; session: SourceSession; tools: number }
export interface NexusFacts { sessions: NexusSession[]; of: number; providers: string[]; models: string[]; tools: number; usage: Usage }
export function nexusFacts(bundle: RunGistBundle): NexusFacts | undefined {
  const sessions = bundle.sessions.flatMap((session, index) => isNexusSession(session)
    ? [{ index, session, tools: bundle.steps.reduce((n, step) => n + (step.session === index ? step.tools.length : 0), 0) }] : []);
  if (!sessions.length) return;
  return {
    sessions, of: bundle.sessions.length,
    providers: [...new Set(sessions.map(s => s.session.provider))], models: [...new Set(sessions.map(s => s.session.requestedModel))],
    tools: sessions.reduce((n, s) => n + s.tools, 0), usage: sumUsage(sessions.map(s => s.session.usage)),
  };
}

export interface ReelCall { step: number; call: ToolCall; height: number; flag?: 'commit' | 'test' }
export function reel(bundle: RunGistBundle): { calls: ReelCall[]; metric: 'time' | 'output' | 'none' } {
  const all = bundle.steps.flatMap(s => s.tools);
  const timed = all.filter(c => c.durationMs !== undefined).length;
  const metric = !all.length ? 'none' : timed * 2 >= all.length ? 'time' : 'output';
  const weigh = (c: ToolCall) => Math.log1p(metric === 'time' ? c.durationMs ?? 0 : c.output?.length ?? 0);
  const max = Math.max(1, ...all.map(weigh));
  const calls: ReelCall[] = [];
  for (const [step, s] of bundle.steps.entries()) {
    for (const call of s.tools) {
      const flag = /\bgit\s+commit\b/.test(call.input) && commitFromOutput(call.output) ? 'commit' : isTest(call) ? 'test' : undefined;
      calls.push({ step, call, height: 12 + 88 * (weigh(call) / max) ** 1.5, ...(flag ? { flag } : {}) });
    }
  }
  return { calls, metric };
}

export interface ReelLabel { shown: boolean; flipped: boolean; left: number; right: number }
export const REEL_LABEL_GAP = 6;
export function reelLabels(starts: readonly number[], current: number, width: number): ReelLabel[] {
  const labels = starts.map((x, i) => {
    const at = x * width, wide = 5 + 5.7 * sLabel(i).length, flipped = at + wide > width;
    return { shown: i === current, flipped, left: flipped ? at - wide : at, right: flipped ? at : at + wide };
  });
  const clear = (a: ReelLabel, b: ReelLabel | undefined): boolean => !b || a.left - b.right >= REEL_LABEL_GAP || b.left - a.right >= REEL_LABEL_GAP;
  let last: ReelLabel | undefined;
  for (const [i, label] of labels.entries()) {
    if (i !== current && (!clear(label, last) || !clear(label, labels[current]))) continue;
    label.shown = true;
    last = label;
  }
  return labels;
}

export interface TreeFile extends FileChange { changedHere: boolean }
export interface TreeDir { dir: string; files: TreeFile[] }
export function cumulativeTree(steps: readonly RunStep[], index: number): { dirs: TreeDir[]; total: number } {
  const files = new Map<string, TreeFile>();
  for (let i = 0; i <= index; i++) for (const f of steps[i].changes?.files ?? []) {
    if (f.status === 'deleted' && i < index) files.delete(f.path);
    else files.set(f.path, { ...f, changedHere: i === index });
  }
  const dirs = new Map<string, TreeFile[]>();
  for (const f of files.values()) {
    const parts = f.path.split('/');
    const dir = parts.length > 1 ? parts.slice(0, Math.min(parts.length - 1, 3)).join('/') + '/' : '';
    dirs.set(dir, [...dirs.get(dir) ?? [], f]);
  }
  return { dirs: [...dirs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([dir, list]) => ({ dir, files: list })), total: [...files.values()].filter(f => f.status !== 'deleted').length };
}
export const hasAnyChanges = (bundle: RunGistBundle): boolean => bundle.steps.some(s => s.changes);
export const sourceLabel: Record<NonNullable<RunStep['changes']>['source'], string> = {
  git: 'git diff between commits',
  tool: 'patches the edit tool reported',
  heredoc: 'whole files recovered from shell heredocs',
};
export function recovered(bundle: RunGistBundle): { step: number; call: ToolCall }[] {
  return bundle.steps.flatMap((s, step) => s.tools.filter(failed).map(call => ({ step, call })));
}
export const agentName = (agent: 'codex' | 'claude-code'): string => agent === 'codex' ? 'Codex' : 'Claude Code';
export function repoOwner(bundle: RunGistBundle): string | undefined {
  const url = safeRepoUrl(bundle.sessions.find(s => s.repo)?.repo?.url);
  return url ? new URL(url).pathname.split('/').filter(Boolean)[0] : undefined;
}
