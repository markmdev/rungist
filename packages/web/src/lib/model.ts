import { agentName, cacheReadShare, measuredUsage, unreportedUsage, commitFromOutput, isSafeRepoUrl, isTest, summarizeNexusTelemetry } from '@rungist/core';

export { agentName, measuredUsage, unreportedUsage };
import type { FileChange, RunGistBundle, RunStep, ToolCall, Usage } from '@rungist/core';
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
export { clipPath as clipUrl, stillPath as assetUrl } from '@rungist/core';
export const safeRepoUrl = (url: string | undefined): string | undefined => isSafeRepoUrl(url) ? url : undefined;

export type StepPrompt =
  | { kind: 'own'; step: number }
  | { kind: 'unpublished'; newSession: boolean; step: number }
  | { kind: 'none'; newSession: boolean; step: number };
export const startsPrompt = (steps: readonly RunStep[], i: number): boolean => i === 0 || steps[i].kind === 'prompt' || steps[i].prompt !== undefined || steps[i].session !== steps[i - 1].session;
export function promptForStep(steps: readonly RunStep[], index: number): StepPrompt {
  for (let i = index; i >= 0; i--) {
    if (!startsPrompt(steps, i)) continue;
    if (steps[i].prompt?.trim()) return { kind: 'own', step: i };
    const newSession = i > 0 && steps[i].session !== steps[i - 1].session;
    return steps[i].kind === 'prompt' || steps[i].prompt !== undefined
      ? { kind: 'unpublished', newSession, step: i }
      : { kind: 'none', newSession, step: i };
  }
  return { kind: 'none', newSession: false, step: 0 };
}
export const unpublishedPromptNote = (newSession: boolean, atStart: boolean): string => newSession ? `${atStart ? 'A new session starts here. ' : ''}The publisher did not publish this session’s prompt.` : 'The publisher did not publish this prompt.';
export function promptOwner(steps: readonly RunStep[], index: number): number {
  const found = promptForStep(steps, index);
  return found.kind === 'own' ? found.step : -1;
}
export function priorShot(steps: readonly RunStep[], index: number): number {
  for (let i = index - 1; i >= 0; i--) if (steps[i].checkpoint?.asset) return i;
  return -1;
}
export const shotSteps = (steps: readonly RunStep[]): number[] => steps.flatMap((s, i) => s.checkpoint?.asset ? [i] : []);
export function comparePair(steps: readonly RunStep[], index: number): { before: number; after: number } | undefined {
  const shots = shotSteps(steps), at = shots.indexOf(index);
  if (at < 0 || shots.length < 2) return undefined;
  return at ? { before: shots[at - 1], after: index } : { before: index, after: shots.at(-1)! };
}
export function openingStep(steps: readonly RunStep[]): number {
  const shot = steps.findLastIndex(s => s.checkpoint?.asset);
  return shot >= 0 ? shot : steps.length - 1;
}
export const inputTokens = (u: Usage): number => u.freshInputTokens + u.cacheReadTokens;
export const cachedShare = cacheReadShare;

export type NexusTelemetry = ReturnType<typeof summarizeNexusTelemetry>;
export function nexusFacts(bundle: RunGistBundle): NexusTelemetry | undefined {
  const telemetry = summarizeNexusTelemetry(bundle);
  return telemetry.sessionCount ? telemetry : undefined;
}
export const percent = (value: number | null): string | undefined => value === null ? undefined : `${value.toFixed(1)}%`;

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
export const REEL_COMPACT_WIDTH = 480;
export const reelLabelText = (index: number, width: number): string => width < REEL_COMPACT_WIDTH ? String(index + 1) : sLabel(index);
export function reelLabels(starts: readonly number[], current: number, width: number): ReelLabel[] {
  const labels = starts.map((x, i) => {
    const at = x * width, wide = 5 + 5.7 * reelLabelText(i, width).length, flipped = at + wide > width;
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
