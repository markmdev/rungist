import { isSitePage, SITE, SITE_PAGES, validateBundle } from '@rungist/core';
import type { RunGistBundle, SitePageId } from '@rungist/core';
import { listBoards, listFeatured, loadBoard, loadTrace } from './api.js';
import type { BoardDetail, BoardSummary, Featured } from './api.js';
import { BoardCheck } from './board.js';
import { openingStep, units } from './model.js';
import { Player } from './player.js';
import { ProofCheck } from './proof.js';
import type { Trace } from './proof.js';

export interface Opened { trace: Trace; check: ProofCheck; key: number }
export type View = { kind: 'loading' } | { kind: 'home'; example?: Opened; failed?: string } | { kind: 'missing' } | { kind: 'error'; detail: string } | ({ kind: 'trace' } & Opened)
  | { kind: 'doc'; page: SitePageId } | { kind: 'boards'; boards: BoardSummary[] } | { kind: 'board'; detail: BoardDetail; check: BoardCheck } | { kind: 'board-missing' };
export interface Shell { view: View; featured: Featured[] }

const routeId = (): string | undefined => location.pathname.match(/^\/t\/([^/]+?)\/?$/)?.[1];
const routeDoc = (): SitePageId | undefined => { const id = location.pathname.match(/^\/([a-z]+)\/?$/)?.[1]; return id && isSitePage(id) ? id : undefined; };
const routeBoard = (): string | undefined => location.pathname.match(/^\/b\/([a-z0-9-]+)\/?$/)?.[1];
export function stepFromUrl(search: string, hash: string): number | undefined {
  const digits = hash.match(/^#s(\d{1,6})$/)?.[1] ?? new URLSearchParams(search).get('step')?.match(/^\d{1,6}$/)?.[0];
  return digits !== undefined && Number(digits) > 0 ? Number(digits) - 1 : undefined;
}

export class Router {
  readonly player = new Player();
  private state: Shell = { view: location.pathname === '/' ? { kind: 'home' } : { kind: 'loading' }, featured: [] };
  private listeners = new Set<() => void>();
  private turn = 0;
  private shown = 0;
  private checks = new Map<string, BoardCheck>();
  private linked: number | undefined;
  private picked: string | undefined;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): Shell => this.state;

  start(): void {
    window.addEventListener('popstate', () => void this.reload());
    this.player.subscribe(this.link);
    void this.reload();
  }
  // WHY: replaceState keeps the address pointing at the step on screen without adding a history entry per step.
  private link = (): void => {
    const view = this.state.view, step = this.player.snapshot().step;
    if (this.linked === undefined || step === this.linked || view.kind !== 'trace' || !view.trace.id || routeId() !== view.trace.id) return;
    this.linked = step;
    history.replaceState(history.state, '', `${location.pathname}#s${step + 1}`);
  };
  go(path: string): void {
    if (location.pathname !== path) history.pushState(null, '', path);
    void this.route();
  }
  async home(): Promise<void> {
    if (location.pathname !== '/') history.pushState(null, '', '/');
    await this.reload();
  }
  pick(id: string): void {
    this.picked = id;
    if (location.pathname === '/') void this.open(id, true);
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
    const doc = routeDoc();
    if (doc) { this.turn++; return this.show({ kind: 'doc', page: doc }); }
    const board = routeBoard();
    if (board || /^\/boards\/?$/.test(location.pathname)) return this.openBoards(board);
    const id = routeId();
    if (id) return this.open(id, false);
    if (location.pathname !== '/') { this.turn++; return this.show({ kind: 'missing' }); }
    const example = this.picked ?? this.state.featured.at(0)?.id;
    if (example) return this.open(example, true);
    this.turn++;
    this.show({ kind: 'home' });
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
  private async open(id: string, home: boolean): Promise<void> {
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
    if (mine !== this.turn) return;
    if (!home) return this.show(next);
    const now = this.state.view, kept = now.kind === 'home' ? now.example : undefined;
    if (next.kind === 'trace') return this.show({ kind: 'home', example: { trace: next.trace, check: next.check, key: next.key } }, now.kind === 'home');
    if (!kept) return this.show({ kind: 'home', failed: id }, now.kind === 'home');
    this.picked = kept.trace.id;
    this.set({ view: { kind: 'home', example: kept, failed: id } });
  }
  private opened(trace: Trace): { kind: 'trace' } & Opened { return { kind: 'trace', trace, check: new ProofCheck(trace), key: ++this.shown }; }
  private show(view: View, inPlace = false): void {
    const opened = view.kind === 'trace' ? view : view.kind === 'home' ? view.example : undefined;
    if (opened) {
      const steps = opened.trace.bundle.steps;
      this.linked = undefined;
      this.player.load(steps.map(units), Math.min(stepFromUrl(location.search, location.hash) ?? openingStep(steps), steps.length - 1));
      this.linked = this.player.snapshot().step;
    }
    document.title = view.kind === 'trace' ? `${view.trace.bundle.title} · HowICooked` : view.kind === 'board' ? `${view.detail.board.name} · HowICooked` : view.kind === 'boards' ? 'Boards · HowICooked' : view.kind === 'doc' ? `${SITE_PAGES[view.page].title} · ${SITE.name}` : SITE.title;
    if (!inPlace) window.scrollTo(0, 0);
    this.set({ view });
  }
  private set(patch: Partial<Shell>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
