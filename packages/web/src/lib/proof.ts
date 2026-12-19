import { isVideo } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { loadAsset } from './api.js';
import { verifyCommits } from './github.js';
import type { GithubReport } from './github.js';
import { tamperStep, tamperTarget, verifyAssets, verifyChain } from './verify.js';
import type { ChainResult, ImageCheck } from './verify.js';

export interface Trace { id: string | undefined; bundle: RunGistBundle; served: string | undefined }
export interface ProofState {
  bundle: RunGistBundle; chain: ChainResult | undefined; revealed: number; running: boolean; tampered: number | undefined;
  images: ImageCheck | 'checking' | undefined; github: GithubReport | 'running' | undefined; ok: boolean | undefined;
}
export interface Proof extends ProofState { recompute: () => void; tamper: () => void; undo: () => void; checkGithub: () => void }

export class ProofCheck {
  private state: ProofState;
  private listeners = new Set<() => void>();
  private turn = 0;
  private imageTurn = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(private trace: Trace) {
    this.state = { bundle: trace.bundle, chain: undefined, revealed: Infinity, running: true, tampered: undefined, images: undefined, github: undefined, ok: undefined };
    void this.run(trace.bundle, trace.served, false);
    this.checkImages();
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): ProofState => this.state;
  recompute = (): void => { this.checkImages(); void this.run(this.state.bundle, this.state.tampered === undefined ? this.trace.served : undefined, true); };
  tamper = (): void => {
    const step = tamperTarget(this.trace.bundle), bundle = tamperStep(this.trace.bundle, step);
    this.set({ bundle, tampered: step });
    void this.run(bundle, undefined, true);
  };
  undo = (): void => { this.set({ bundle: this.trace.bundle, tampered: undefined }); void this.run(this.trace.bundle, this.trace.served, true); };
  checkGithub = (): void => { this.set({ github: 'running' }); void verifyCommits(this.trace.bundle).then(github => this.set({ github })); };

  private set(patch: Partial<Omit<ProofState, 'ok'>>): void {
    const next = { ...this.state, ...patch };
    this.state = { ...next, ok: !next.chain ? undefined : !next.chain.ok ? false : next.images === 'checking' ? undefined : !next.images?.bad.length };
    for (const listener of this.listeners) listener();
  }
  private checkImages(): void {
    const id = this.trace.id;
    if (!id || !this.trace.bundle.assets.length) return;
    const mine = ++this.imageTurn;
    this.set({ images: 'checking' });
    void verifyAssets(this.trace.bundle, (hash, asset) => loadAsset(hash, isVideo(asset) ? id : undefined)).then(images => { if (mine === this.imageTurn) this.set({ images }); });
  }
  private async run(bundle: RunGistBundle, served: string | undefined, animate: boolean): Promise<void> {
    const mine = ++this.turn;
    clearInterval(this.timer);
    this.set({ running: true, ...(animate ? { revealed: 0 } : {}) });
    const chain = await verifyChain(bundle, this.trace.id, served);
    if (mine !== this.turn) return;
    if (!animate) { this.set({ chain, running: false, revealed: Infinity }); return; }
    this.set({ chain, running: false });
    const total = chain.links.length + 1, stride = Math.max(1, Math.ceil(total / 24));
    this.timer = setInterval(() => {
      const next = this.state.revealed + stride;
      if (next >= total) clearInterval(this.timer);
      this.set({ revealed: next >= total ? Infinity : next });
    }, 50);
  }
}
