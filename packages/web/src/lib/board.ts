import { AGENT_NAMES, cacheReadShare, validateBundle } from '@rungist/core';
import type { BoardDetail, BoardRun, BoardSummary } from './api.js';
import { verifyChain } from './verify.js';

export type RunSeal = 'checking' | 'unaltered' | 'void' | 'unreachable';
export interface BoardCheckState { seals: Readonly<Record<string, RunSeal>>; running: boolean; checkedAt: number | undefined }
type Loader = (id: string) => Promise<string | undefined>;

export async function sealOf(run: Pick<BoardRun, 'id' | 'root_hash'>, load: Loader): Promise<Exclude<RunSeal, 'checking'>> {
  let served: string | undefined, parsed: unknown;
  try { served = await load(run.id); }
  catch (error) { if (!(error instanceof Error)) throw error; return 'unreachable'; }
  if (served === undefined) return 'unreachable';
  try { parsed = JSON.parse(served); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; return 'void'; }
  const checked = await validateBundle(parsed);
  if (!checked.ok) return 'void';
  const chain = await verifyChain(checked.bundle, run.id, served);
  return chain.ok && chain.root === run.root_hash ? 'unaltered' : 'void';
}

const LANES = 4;
export class BoardCheck {
  private state: BoardCheckState = { seals: {}, running: false, checkedAt: undefined };
  private listeners = new Set<() => void>();
  private turn = 0;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): BoardCheckState => this.state;
  async verify(runs: readonly BoardRun[], load: Loader, now: () => number = Date.now): Promise<void> {
    const mine = ++this.turn, queue = [...runs];
    this.set({ seals: Object.fromEntries(runs.map(run => [run.id, 'checking'])), running: true, checkedAt: undefined });
    const lane = async (): Promise<void> => {
      for (let run = queue.shift(); run; run = queue.shift()) {
        const seal = await sealOf(run, load);
        if (mine !== this.turn) return;
        this.set({ seals: { ...this.state.seals, [run.id]: seal } });
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    if (mine === this.turn) this.set({ running: false, checkedAt: now() });
  }
  private set(patch: Partial<BoardCheckState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
export function sealTally(runs: readonly BoardRun[], seals: BoardCheckState['seals']): { unaltered: number; void: number; unreachable: number; checked: number } {
  const tally = { unaltered: 0, void: 0, unreachable: 0, checked: 0 };
  for (const run of runs) {
    const seal = seals[run.id];
    if (seal && seal !== 'checking') { tally[seal]++; tally.checked++; }
  }
  return tally;
}
export const nexusShare = (row: Pick<BoardSummary, 'nexus_fresh_input_tokens' | 'nexus_cache_read_tokens'>): string | undefined =>
  cacheReadShare({ freshInputTokens: row.nexus_fresh_input_tokens, cacheReadTokens: row.nexus_cache_read_tokens });
export const runNexusShare = (run: BoardRun): string | undefined =>
  run.nexus_cache_read_tokens === null || run.nexus_fresh_input_tokens === null ? undefined : cacheReadShare({ freshInputTokens: run.nexus_fresh_input_tokens, cacheReadTokens: run.nexus_cache_read_tokens });

export interface BoardAudit {
  schema: 'rungist.board-audit.v1'; exportedAt: string;
  board: { slug: string; name: string; description: string; url: string; runs: number; commits: number; secretsScrubbed: number; valuesScrubbed: number; outputsWithheld: number; nexusRuns: number; nexusCacheReadShare: string | null };
  runs: { id: string; url: string; title: string; rootHash: string; steps: number; commits: number; secretsScrubbed: number | null; valuesScrubbed: number | null; outputsWithheld: number | null; nexusCacheReadTokens: number | null; nexusFreshInputTokens: number | null; addedAt: string; browserCheck: Exclude<RunSeal, 'checking'> | 'not-run' }[];
}
export function boardAudit({ board, runs }: BoardDetail, seals: BoardCheckState['seals'], origin: string, exportedAt: string): BoardAudit {
  return {
    schema: 'rungist.board-audit.v1', exportedAt,
    board: { slug: board.slug, name: board.name, description: board.description, url: `${origin}/b/${board.slug}`, runs: board.run_count, commits: board.commit_count, secretsScrubbed: board.secrets_scrubbed,
      valuesScrubbed: board.values_scrubbed, outputsWithheld: board.outputs_withheld, nexusRuns: board.nexus_run_count, nexusCacheReadShare: nexusShare(board) ?? null },
    runs: runs.map(run => {
      const seal = seals[run.id];
      return { id: run.id, url: `${origin}/t/${run.id}`, title: run.title, rootHash: run.root_hash, steps: run.step_count, commits: run.commit_count, secretsScrubbed: run.secrets_scrubbed, valuesScrubbed: run.values_scrubbed,
        outputsWithheld: run.outputs_withheld, nexusCacheReadTokens: run.nexus_cache_read_tokens, nexusFreshInputTokens: run.nexus_fresh_input_tokens, addedAt: run.added_at, browserCheck: !seal || seal === 'checking' ? 'not-run' : seal };
    }),
  };
}
// WHY: spreadsheet apps run a cell that starts with = + - or @ as a formula, and run titles are publisher text.
const csvCell = (value: string | number | null): string => {
  if (typeof value !== 'string') return value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export function auditCsv(audit: BoardAudit): string {
  const columns = ['id', 'url', 'title', 'rootHash', 'steps', 'commits', 'secretsScrubbed', 'valuesScrubbed', 'outputsWithheld', 'nexusCacheReadTokens', 'nexusFreshInputTokens', 'addedAt', 'browserCheck'] as const;
  return [columns.join(','), ...audit.runs.map(run => columns.map(column => csvCell(run[column])).join(','))].join('\r\n') + '\r\n';
}

function agentsOf(run: BoardRun): string[] {
  let sessions: unknown;
  try { sessions = JSON.parse(run.sessions_json ?? '[]'); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; return []; }
  if (!Array.isArray(sessions)) return [];
  return sessions.flatMap((s: { agent?: unknown; provider?: unknown; requestedModel?: unknown } | null) => [s?.agent, Object.hasOwn(AGENT_NAMES, String(s?.agent)) ? AGENT_NAMES[s?.agent as keyof typeof AGENT_NAMES] : undefined, s?.provider, s?.requestedModel])
    .filter((value): value is string => typeof value === 'string');
}
export function searchRuns(runs: readonly BoardRun[], query: string): readonly BoardRun[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return runs;
  return runs.filter(run => {
    const text = [run.title, run.summary, run.id, run.root_hash, run.repo_url ?? '', ...agentsOf(run)].join('\n').toLowerCase();
    return words.every(word => text.includes(word));
  });
}
