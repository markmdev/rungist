import { computeStepHashes, isOutsideWorkspace, isSafeRepoUrl, newReport, parseSessionText, redactBundle, sessionCwds, sha256, validateBundle } from '@rungist/core';
import type { ParsedSession, RunGistBundle, RunStep, ToolCall } from '@rungist/core';

export interface LocalSession { name: string; bytes: number; parsed: ParsedSession; workspace: string | undefined; identity: string[] }
export interface Edits { title: string; summary: string; literals: string[]; prompt?: string }
export type Draft = { ok: true; bundle: RunGistBundle; promptStep: number } | { ok: false; error: string };

const homeFolder = /^(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])([^\\/]+)/i;
const sharedFolders = new Set(['shared', 'public']);
const emailAddress = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const publicAddress = /^git@|[@.]noreply\.github\.com$/i;
function eachString(value: unknown, visit: (text: string) => void): void {
  if (typeof value === 'string') visit(value);
  else if (value && typeof value === 'object') for (const inner of Object.values(value)) eachString(inner, visit);
}
function identityValues(parsed: ParsedSession, cwds: readonly string[]): string[] {
  const found = new Set<string>();
  const folders = [...cwds, ...parsed.steps.flatMap(step => step.tools.map(tool => parsed.toolCwds.get(tool) ?? ''))];
  for (const folder of folders) {
    const user = homeFolder.exec(folder)?.[1];
    if (user && !sharedFolders.has(user.toLowerCase())) found.add(user);
  }
  eachString([parsed.session, parsed.steps], text => { for (const [email] of text.matchAll(emailAddress)) if (!publicAddress.test(email)) found.add(email); });
  return [...found];
}
export async function readSession(name: string, bytes: Uint8Array): Promise<LocalSession> {
  const raw = new TextDecoder().decode(bytes);
  const parsed = await parseSessionText(raw);
  parsed.session.rawSha256 = await sha256(bytes);
  const cwds = [...sessionCwds(raw)];
  const workspace = cwds.find(cwd => /^(?:[A-Za-z]:[\\/]|\/)/.test(cwd));
  return { name, bytes: bytes.length, parsed, workspace, identity: identityValues(parsed, cwds) };
}
export function defaultTitle(local: LocalSession): string {
  const prompt = local.parsed.steps.find(s => s.prompt !== undefined)?.prompt?.split('\n').find(line => line.trim())?.trim();
  const title = (prompt ?? local.name.replace(/\.jsonl?$/i, '')).replace(/\s+/g, ' ');
  return title.length <= 72 ? title : `${title.slice(0, 71).replace(/\s+\S*$/, '')}…`;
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
  const clean = redactBundle(bundle, { ...(workspace ? { repoRoot: workspace } : {}), literalValues: [...identity, ...edits.literals] }, cwds, outside);
  for (const session of clean.sessions) if (session.repo && (!isSafeRepoUrl(session.repo.url) || session.repo.url.includes('[REDACTED]'))) delete session.repo;
  clean.provenance.stepHashes = await computeStepHashes(clean.steps);
  const checked = await validateBundle(clean);
  return checked.ok ? { ok: true, bundle: checked.bundle, promptStep } : { ok: false, error: checked.error };
}

export interface DraftState { title: string; summary: string; literals: string; prompt: string | undefined; basePrompt: string | undefined; result: Draft | undefined }
export class Drafting {
  private state: DraftState;
  private listeners = new Set<() => void>();
  private turn = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private local: LocalSession) {
    this.state = { title: defaultTitle(local), summary: '', literals: '', prompt: undefined, basePrompt: undefined, result: undefined };
    void this.run();
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): DraftState => this.state;
  edit(patch: Partial<Pick<DraftState, 'title' | 'summary' | 'literals' | 'prompt'>>): void {
    this.set(patch);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), 180);
  }
  private set(patch: Partial<DraftState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private async run(): Promise<void> {
    const mine = ++this.turn, { title, summary, literals, prompt, basePrompt } = this.state;
    const values = literals.split(/[\n,]/).map(s => s.trim()).filter(Boolean);
    const result = await draft(this.local, { title, summary, literals: values, ...(prompt !== undefined && prompt !== basePrompt ? { prompt } : {}) });
    if (mine !== this.turn) return;
    this.set({ result, ...(result.ok && prompt === undefined ? { basePrompt: result.promptStep >= 0 ? result.bundle.steps[result.promptStep].prompt : undefined } : {}) });
  }
}
