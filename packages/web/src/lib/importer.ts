import { computeStepHashes, describeLeaks, isOutsideWorkspace, isSafeRepoUrl, newReport, parseSessionText, redactBundle, scanTraceForLeaks, sessionCwds, sha256, validateBundle } from '@rungist/core';
import type { ParsedSession, RunGistBundle, RunStep, ToolCall } from '@rungist/core';
import { clipWords } from './format.js';

export interface LocalSession { name: string; bytes: number; parsed: ParsedSession; workspace: string | undefined; identity: string[]; summary?: string }
export interface Edits { title: string; summary: string; literals: string[]; prompt?: string }
export type Draft = { ok: true; bundle: RunGistBundle; promptStep: number } | { ok: false; error: string; detail?: string };

const homeFolder = /^(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])([^\\/]+)/i;
const sharedFolders = new Set(['shared', 'public']);
function identityValues(parsed: ParsedSession, cwds: readonly string[]): string[] {
  const found = new Set<string>();
  const folders = [...cwds, ...parsed.steps.flatMap(step => step.tools.map(tool => parsed.toolCwds.get(tool) ?? ''))];
  for (const folder of folders) {
    const user = homeFolder.exec(folder)?.[1];
    if (user && !sharedFolders.has(user.toLowerCase())) found.add(user);
  }
  return [...found];
}
export async function readSession(name: string, bytes: Uint8Array, modifiedAt?: number): Promise<LocalSession> {
  const raw = new TextDecoder().decode(bytes);
  const parsed = await parseSessionText(raw, { filename: name, ...(modifiedAt ? { timestamp: new Date(modifiedAt).toISOString() } : {}) });
  parsed.session.rawSha256 = await sha256(bytes);
  const cwds = [...sessionCwds(raw)];
  const workspace = cwds.find(cwd => /^(?:[A-Za-z]:[\\/]|\/)/.test(cwd));
  return { name, bytes: bytes.length, parsed, workspace, identity: identityValues(parsed, cwds) };
}
export function defaultTitle(local: LocalSession): string {
  const prompt = local.parsed.steps.find(s => s.prompt !== undefined)?.prompt?.split('\n').find(line => line.trim())?.trim();
  const title = (prompt ?? local.name.replace(/\.(?:jsonl?|md|txt)$/i, '')).replace(/\s+/g, ' ');
  return clipWords(title, 72);
}
export async function draft(local: LocalSession, edits: Edits): Promise<Draft> {
  const { parsed, workspace, identity } = local;
  const cwds = new WeakMap<ToolCall, string>(), outside = new WeakSet<ToolCall>();
  const steps: RunStep[] = parsed.steps.map(step => {
    const copy = { ...step };
    for (const tool of step.tools) {
      const cwd = parsed.toolCwds.get(tool), evidence = parsed.unsafeToolEvidence.get(tool);
      if (cwd) cwds.set(tool, cwd);
      if (workspace && isOutsideWorkspace(workspace, tool.input, [tool.output, evidence].filter(Boolean).join('\n'), cwd)) {
        outside.add(tool);
        if (copy.changes?.source === 'tool') delete copy.changes;
      }
    }
    return copy;
  });
  const promptStep = steps.findIndex(s => s.prompt !== undefined);
  if (edits.prompt !== undefined && promptStep >= 0) steps[promptStep] = { ...steps[promptStep], prompt: edits.prompt, promptEdited: true };
  const bundle: RunGistBundle = {
    schemaVersion: 'rungist.v1', title: edits.title.trim() || 'Coding-agent run', summary: edits.summary.trim(),
    sessions: [structuredClone(parsed.session)], steps, assets: [],
    redaction: { ...newReport(), dropped: parsed.dropped.map(d => ({ ...d })), reviewedByPublisher: true },
    provenance: { algorithm: 'sha256-chain-v1', stepHashes: [] },
  };
  const privacy = { ...(workspace ? { repoRoot: workspace } : {}), literalValues: [...identity, ...edits.literals] };
  const clean = redactBundle(bundle, privacy, cwds, outside);
  for (const session of clean.sessions) if (session.repo && (!isSafeRepoUrl(session.repo.url) || session.repo.url.includes('[REDACTED]'))) delete session.repo;
  const leaks = scanTraceForLeaks(clean, privacy);
  if (leaks.length) return { ok: false, error: 'UNSCRUBBED_CONTENT', detail: describeLeaks(leaks) };
  clean.provenance.stepHashes = await computeStepHashes(clean.steps);
  const checked = await validateBundle(clean);
  return checked.ok ? { ok: true, bundle: checked.bundle, promptStep } : { ok: false, error: checked.error };
}

export interface ScrubSide { head: string; cut: string; tail: string }
export interface ScrubRow { where: string; before: ScrubSide; after: ScrubSide }
const CONTEXT = 34, CUT = 56;
function scrubRow(where: string, before: string, after: string): ScrubRow {
  let head = 0, tail = 0;
  const most = Math.min(before.length, after.length);
  while (head < most && before[head] === after[head]) head++;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const lead = before.slice(Math.max(0, head - CONTEXT), head), rest = tail ? before.slice(-tail).slice(0, CONTEXT) : '';
  const side = (text: string): ScrubSide => {
    const cut = text.slice(head, text.length - tail);
    return { head: `${head > CONTEXT ? '…' : ''}${lead}`, cut: cut.length > CUT ? `${cut.slice(0, CUT - 1)}…` : cut, tail: `${rest}${tail > CONTEXT ? '…' : ''}` };
  };
  return { where, before: side(before), after: side(after) };
}
export function scrubPreview(local: LocalSession, bundle: RunGistBundle, limit = 6): ScrubRow[] {
  const rows: ScrubRow[] = [], seen = new Set<string>();
  const add = (where: string, before: string | undefined, after: string | undefined): void => {
    if (before === undefined || after === undefined || before === after) return;
    const was = before.split('\n'), now = after.split('\n');
    for (const [i, line] of (was.length === now.length ? was : [was.find(text => text.trim()) ?? '']).entries()) {
      const next = was.length === now.length ? now[i] : now.find(text => text.trim()) ?? '';
      if (line === next || !line.trim() || seen.has(`${line}\n${next}`)) continue;
      seen.add(`${line}\n${next}`);
      rows.push(scrubRow(where, line.trim(), next.trim()));
    }
  };
  for (const [i, raw] of local.parsed.steps.entries()) {
    const clean = bundle.steps[i];
    if (!clean || rows.length >= limit) break;
    if (!clean.promptEdited) add(`Step ${i + 1} · prompt`, raw.prompt, clean.prompt);
    for (const [k, tool] of raw.tools.entries()) {
      const kept = clean.tools[k];
      if (!kept) continue;
      add(`Step ${i + 1} · command`, tool.input, kept.input);
      if (!kept.withheld) add(`Step ${i + 1} · output`, tool.output, kept.output);
    }
    for (const [k, message] of raw.messages.entries()) add(`Step ${i + 1} · message`, message, clean.messages[k]);
  }
  return rows.slice(0, limit);
}

export interface DraftState { title: string; summary: string; literals: string; prompt: string | undefined; basePrompt: string | undefined; result: Draft | undefined; revision: number; drafted: number }
// WHY: the last finished draft stays on screen while the next one is computed, so only a draft of the current revision may leave the tab.
export const publishable = (state: DraftState): RunGistBundle | undefined => state.drafted === state.revision && state.result?.ok ? state.result.bundle : undefined;
export class Drafting {
  private state: DraftState;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly local: LocalSession) {
    this.state = { title: defaultTitle(local), summary: local.summary ?? '', literals: '', prompt: undefined, basePrompt: undefined, result: undefined, revision: 1, drafted: 0 };
    void this.run();
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): DraftState => this.state;
  edit(patch: Partial<Pick<DraftState, 'title' | 'summary' | 'literals' | 'prompt'>>): void {
    this.set({ ...patch, revision: this.state.revision + 1 });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), 180);
  }
  private set(patch: Partial<DraftState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private async run(): Promise<void> {
    const { title, summary, literals, prompt, basePrompt, revision } = this.state;
    const values = literals.split(/[\n,]/).map(s => s.trim()).filter(Boolean);
    const result = await draft(this.local, { title, summary, literals: values, ...(prompt !== undefined && prompt !== basePrompt ? { prompt } : {}) });
    if (revision !== this.state.revision) return;
    this.set({ result, drafted: revision, ...(result.ok && prompt === undefined ? { basePrompt: result.promptStep >= 0 ? result.bundle.steps[result.promptStep].prompt : undefined } : {}) });
  }
}
