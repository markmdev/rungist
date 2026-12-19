export interface Snapshot { step: number; call: number; playing: boolean; speed: number }
const SECONDS_PER_STEP = 2.6;

export class Player {
  private pos = 1;
  private raf = 0;
  private last = 0;
  private listeners = new Set<() => void>();
  private frames = new Set<(x: number, glide: boolean) => void>();
  private snap: Snapshot = { step: 0, call: 0, playing: false, speed: 1 };
  constructor(private weights: number[] = [1]) {}

  private get n(): number { return this.weights.length; }
  private stepAt(): number { return Math.min(this.n - 1, Math.max(0, Math.floor(this.pos - 1e-9))); }
  private frac(): number { return Math.min(1, Math.max(0, this.pos - this.stepAt())); }
  x(): number {
    const total = this.weights.reduce((a, b) => a + b, 0), step = this.stepAt();
    let before = 0;
    for (let i = 0; i < step; i++) before += this.weights[i];
    return (before + this.frac() * this.weights[step]) / total;
  }
  private emit(playing = this.snap.playing, speed = this.snap.speed, glide = false): void {
    const step = this.stepAt(), call = Math.min(this.weights[step] - 1, Math.max(0, Math.floor(this.frac() * this.weights[step] - 1e-9)));
    for (const frame of this.frames) frame(this.x(), glide);
    if (step === this.snap.step && call === this.snap.call && playing === this.snap.playing && speed === this.snap.speed) return;
    this.snap = { step, call, playing, speed };
    for (const listener of this.listeners) listener();
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  onFrame(frame: (x: number, glide: boolean) => void): () => void { this.frames.add(frame); frame(this.x(), false); return () => this.frames.delete(frame); }
  snapshot = (): Snapshot => this.snap;
  load(weights: number[], step: number): void {
    cancelAnimationFrame(this.raf);
    this.weights = weights.length ? weights : [1];
    this.pos = Math.min(this.n, Math.max(1, step + 1));
    this.emit(false);
  }
  // WHY: a jump between steps glides; dragging and playback must track the pointer and the clock exactly.
  goto(step: number): void { this.pos = Math.min(this.n, Math.max(1, step + 1)); this.emit(undefined, undefined, true); }
  nudge(delta: number): void { this.goto(this.stepAt() + delta); }
  seek(x: number): void {
    const total = this.weights.reduce((a, b) => a + b, 0);
    let left = Math.min(1, Math.max(0, x)) * total, step = 0;
    while (step < this.n - 1 && left > this.weights[step]) { left -= this.weights[step]; step++; }
    this.pos = Math.max(step + 1e-6, step + Math.min(1, left / this.weights[step]));
    this.emit();
  }
  private tick = (now: number): void => {
    if (!this.snap.playing) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.pos += dt * this.snap.speed / SECONDS_PER_STEP;
    if (this.pos >= this.n) { this.pos = this.n; this.emit(false); return; }
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  };
  play(): void {
    if (this.pos >= this.n - 1e-6) this.pos = 1e-6;
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    this.emit(true);
    this.raf = requestAnimationFrame(this.tick);
  }
  pause(): void { cancelAnimationFrame(this.raf); this.emit(false); }
  toggle(): void { if (this.snap.playing) this.pause(); else this.play(); }
  setSpeed(speed: number): void { this.emit(this.snap.playing, speed); }
}
