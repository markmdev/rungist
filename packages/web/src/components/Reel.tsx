import { useCallback, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { dur, sLabel } from '../lib/format.js';
import { commandOf, failed, reelLabels, reelLabelText, units } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import type { Player, Snapshot } from '../lib/player.js';
import { Next, Pause, Play, Prev } from './icons.js';

interface Props { bundle: RunGistBundle; calls: ReelCall[]; player: Player; now: Snapshot }
export function Transport({ bundle, calls, player, now }: Props) {
  const [tip, setTip] = useState<{ x: number; text: string }>();
  const dragging = useRef(false);
  const head = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const off = player.onFrame((x, glide) => { el.classList.toggle('glide', glide); el.style.setProperty('--x', String(x)); });
    return () => { off(); };
  }, [player]);
  const lit = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const off = player.onFrame((x, glide) => { el.classList.toggle('glide', glide); el.style.clipPath = `inset(0 ${100 - x * 100}% 0 0)`; });
    return () => { off(); };
  }, [player]);
  const slots = useMemo(() => bundle.steps.flatMap((s, step) => s.tools.length ? calls.filter(c => c.step === step) : [undefined]), [bundle, calls]);
  const total = slots.length, dense = total > 420;
  const starts = useMemo(() => { let at = 0; return bundle.steps.map(s => { const x = at / total; at += units(s); return x; }); }, [bundle, total]);
  const [width, setWidth] = useState(660);
  const track = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 660));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const labels = useMemo(() => reelLabels(starts, now.step, width), [starts, now.step, width]);
  const bars = slots.map((c, i) => <i key={i} className={!c ? 'z' : failed(c.call) ? 'e' : ''} style={{ height: `${c ? c.height : 0}%` }} />);
  const labelled = (e: PointerEvent): number | undefined => { const label = e.target instanceof Element ? e.target.closest('[data-step]') : null; return label ? Number(label.getAttribute('data-step')) : undefined; };
  const at = (e: PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  const hover = (x: number) => {
    const slot = slots[Math.min(total - 1, Math.floor(x * total))];
    const step = slot ? slot.step : starts.findLastIndex(s => s <= x);
    const detail = slot ? `${commandOf(slot.call)}${slot.call.durationMs !== undefined ? ` · ${dur(slot.call.durationMs)}` : ''}${failed(slot.call) ? ` · exit ${slot.call.exitCode}` : ''}` : bundle.steps[step].title;
    setTip({ x: Math.min(92, Math.max(8, x * 100)), text: `${sLabel(step)} · ${detail}` });
  };
  const current = bundle.steps[now.step], cuts = bundle.steps.filter(s => s.checkpoint?.asset).length;
  const versions = cuts < 2 ? '' : cuts <= 4 ? Array.from({ length: cuts }, (_, k) => `v${k + 1}`).join(' → ') : `v1 → … → v${cuts}`;
  return (
    <footer className="transport" aria-label="Run timeline">
      <button className="play" aria-label={now.playing ? 'Pause' : 'Play'} onClick={() => player.toggle()}>{now.playing ? <Pause /> : <Play />}</button>
      <div className="reel" ref={track} role="slider" tabIndex={0} aria-label="Run timeline" aria-valuemin={1} aria-valuemax={bundle.steps.length} aria-valuenow={now.step + 1} aria-valuetext={`${sLabel(now.step)} ${current.title}`}
        onPointerDown={e => { const step = labelled(e); player.pause(); if (step !== undefined) { player.goto(step); return; } dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); player.seek(at(e)); }}
        onPointerMove={e => { const step = dragging.current ? undefined : labelled(e), x = at(e); if (step !== undefined) { setTip({ x: Math.min(92, Math.max(8, x * 100)), text: `${sLabel(step)} · ${bundle.steps[step].title}` }); return; } if (dragging.current) player.seek(x); hover(x); }}
        onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }} onPointerLeave={() => setTip(undefined)}>
        <div className="marks">{starts.map((x, i) => <span key={i} className={`${i === now.step ? 'on' : labels[i].shown ? '' : 'quiet'} ${labels[i].flipped ? 'end' : ''}`} style={{ left: `${x * 100}%` }}><b data-step={i}>{reelLabelText(i, width)}</b></span>)}</div>
        <div className={`bars ${dense ? 'dense' : ''}`}>{bars}</div>
        <div className={`bars lit ${dense ? 'dense' : ''}`} ref={lit}>{bars}</div>
        <div className="flags">{slots.map((c, i) => c?.flag ? <i key={i} className={c.flag === 'commit' ? 'c' : ''} title={c.flag === 'commit' ? 'Commit' : 'Test run'} style={{ left: `${(i + .5) / total * 100}%` }} /> : null)}{starts.map((x, i) => bundle.steps[i].checkpoint?.asset ? <i key={`k${i}`} className={bundle.steps[i].checkpoint?.video ? 'k clip' : 'k'} title={bundle.steps[i].checkpoint?.video ? 'Video checkpoint' : 'Checkpoint'} style={{ left: `${x * 100}%` }} /> : null)}</div>
        <div className="head" ref={head} />
        {tip && <div className="tip" style={{ left: `${tip.x}%`, transform: `translateX(-${tip.x}%)` }}>{tip.text}</div>}
      </div>
      <div className="ctl">
        <span className="pos">Step {now.step + 1} of {bundle.steps.length}</span>
        <span className="hint">{versions ? `Click a step to scrub ${versions}` : 'Click a step to scrub the build'}</span>
        <span className="legend" aria-hidden="true">{cuts > 0 && <span><i className={bundle.steps.some(s => s.checkpoint?.video) ? 'k v' : 'k'} />checkpoint</span>}{calls.some(c => c.flag === 'commit') && <span><i className="c" />commit</span>}{calls.some(c => c.flag && c.flag !== 'commit') && <span><i />test run</span>}</span>
        <span className="hops">
          <button aria-label="Previous step" disabled={now.step === 0} onClick={() => { player.pause(); player.nudge(-1); }}><Prev /></button>
          <button aria-label="Next step" disabled={now.step === bundle.steps.length - 1} onClick={() => { player.pause(); player.nudge(1); }}><Next /></button>
        </span>
        <span className="keys"><kbd>←</kbd><kbd>→</kbd> step <kbd>Space</kbd> play</span>
        <span className="sp">{[1, 2].map(speed => <button key={speed} aria-pressed={now.speed === speed} onClick={() => player.setSpeed(speed)}>{speed}×</button>)}</span>
      </div>
    </footer>
  );
}
