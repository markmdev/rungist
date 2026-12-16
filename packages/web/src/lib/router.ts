import { validateBundle } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { listFeatured, loadTrace } from './api.js';
import type { Featured } from './api.js';
import { openingStep, units } from './model.js';
import { Player } from './player.js';
import { ProofCheck } from './proof.js';
import type { Trace } from './proof.js';

export type View = { kind: 'loading' } | { kind: 'empty' } | { kind: 'missing' } | { kind: 'error'; detail: string } | { kind: 'trace'; trace: Trace; check: ProofCheck; key: number };
export interface Shell { view: View; featured: Featured[] }

const routeId = (): string | undefined => location.pathname.match(/^\/t\/([^/]+?)\/?$/)?.[1];
const hashStep = (): number | undefined => { const n = Number(location.hash.match(/^#s(\d+)$/)?.[1]); return Number.isSafeInteger(n) && n > 0 ? n - 1 : undefined; };

export class Router {
  readonly player = new Player();
  private state: Shell = { view: { kind: 'loading' }, featured: [] };
  private listeners = new Set<() => void>();
  private turn = 0;
  private shown = 0;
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
  private async route(): Promise<void> {
    const id = routeId() ?? this.state.featured.at(0)?.id;
    if (id) await this.open(id);
    else { this.turn++; this.show({ kind: 'empty' }); }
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
  private show(view: View): void {
    if (view.kind === 'trace') {
      const steps = view.trace.bundle.steps;
      this.player.load(steps.map(units), Math.min(hashStep() ?? openingStep(steps), steps.length - 1));
    }
    document.title = view.kind === 'trace' ? `${view.trace.bundle.title} · RunGist` : 'RunGist';
    window.scrollTo(0, 0);
    this.set({ view });
  }
  private set(patch: Partial<Shell>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
