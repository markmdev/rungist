import { validateBundle } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { listBoards, listFeatured, loadBoard, loadTrace } from './api.js';
import type { BoardDetail, BoardSummary, Featured } from './api.js';
import { BoardCheck } from './board.js';
import { openingStep, units } from './model.js';
import { Player } from './player.js';
import { ProofCheck } from './proof.js';
import type { Trace } from './proof.js';

export type View = { kind: 'loading' } | { kind: 'empty' } | { kind: 'missing' } | { kind: 'error'; detail: string } | { kind: 'trace'; trace: Trace; check: ProofCheck; key: number }
  | { kind: 'boards'; boards: BoardSummary[] } | { kind: 'board'; detail: BoardDetail; check: BoardCheck } | { kind: 'board-missing' };
export interface Shell { view: View; featured: Featured[] }

const routeId = (): string | undefined => location.pathname.match(/^\/t\/([^/]+?)\/?$/)?.[1];
const routeBoard = (): string | undefined => location.pathname.match(/^\/b\/([a-z0-9-]+)\/?$/)?.[1];
const hashStep = (): number | undefined => { const n = Number(location.hash.match(/^#s(\d+)$/)?.[1]); return Number.isSafeInteger(n) && n > 0 ? n - 1 : undefined; };

export class Router {
  readonly player = new Player();
  private state: Shell = { view: { kind: 'loading' }, featured: [] };
  private listeners = new Set<() => void>();
  private turn = 0;
  private shown = 0;
  private checks = new Map<string, BoardCheck>();
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): Shell => this.state;

  start(): void {
    window.addEventListener('popstate', () => void this.reload());
    void this.reload();
  }
  go(path: string): void {
    if (location.pathname !== path) history.pushState(null, '', path);
    void this.route();
  }
  async home(): Promise<void> {
    if (location.pathname !== '/') history.pushState(null, '', '/');
    await this.reload();
  }
  preview(bundle: RunGistBundle): void {
    this.turn++;
    this.show(this.opened({ id: undefined, bundle, served: undefined }));
  }

  private async reload(): Promise<void> {
    let featured: Featured[] = [];
    try { featured = await listFeatured(); }
    catch (error) { if (!(error instanceof Error)) throw error; }
    this.set({ featured });
    await this.route();
  }
  refresh(): Promise<void> { return this.route(); }
  private async route(): Promise<void> {
    const board = routeBoard();
    if (board || /^\/boards\/?$/.test(location.pathname)) return this.openBoards(board);
    const id = routeId() ?? this.state.featured.at(0)?.id;
    if (id) await this.open(id);
    else { this.turn++; this.show({ kind: 'empty' }); }
  }
  private async openBoards(slug: string | undefined): Promise<void> {
    const mine = ++this.turn;
    let next: View;
    try {
      if (slug === undefined) next = { kind: 'boards', boards: await listBoards() };
      else {
        const detail = await loadBoard(slug);
        if (detail && !this.checks.has(slug)) this.checks.set(slug, new BoardCheck());
        next = detail ? { kind: 'board', detail, check: this.checks.get(slug)! } : { kind: 'board-missing' };
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      next = { kind: 'error', detail: 'The server could not be reached.' };
    }
    if (mine === this.turn) this.show(next, slug !== undefined && this.state.view.kind === 'board' && this.state.view.detail.board.slug === slug);
  }
  private async open(id: string): Promise<void> {
    const mine = ++this.turn;
    let next: View;
    try {
      const served = await loadTrace(id);
      if (served === undefined) next = { kind: 'missing' };
      else {
        const checked = await validateBundle(JSON.parse(served));
        if (checked.ok) next = this.opened({ id, bundle: checked.bundle, served });
        else if (checked.error === 'INVALID_PROVENANCE') next = this.opened({ id, bundle: JSON.parse(served) as RunGistBundle, served });
        else next = { kind: 'error', detail: `The stored record failed validation (${checked.error}).` };
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      next = { kind: 'error', detail: error instanceof SyntaxError ? 'The stored record is not valid JSON.' : 'The server could not be reached.' };
    }
    if (mine === this.turn) this.show(next);
  }
  private opened(trace: Trace): View { return { kind: 'trace', trace, check: new ProofCheck(trace), key: ++this.shown }; }
  private show(view: View, inPlace = false): void {
    if (view.kind === 'trace') {
      const steps = view.trace.bundle.steps;
      this.player.load(steps.map(units), Math.min(hashStep() ?? openingStep(steps), steps.length - 1));
    }
    document.title = view.kind === 'trace' ? `${view.trace.bundle.title} · RunGist` : view.kind === 'board' ? `${view.detail.board.name} · RunGist` : view.kind === 'boards' ? 'Boards · RunGist' : 'RunGist';
    if (!inPlace) window.scrollTo(0, 0);
    this.set({ view });
  }
  private set(patch: Partial<Shell>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
