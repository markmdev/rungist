import { useCallback, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { dur, sLabel } from '../lib/format.js';
import { commandOf, failed, units } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import type { Player, Snapshot } from '../lib/player.js';
import { Pause, Play } from './icons.js';

interface Props { bundle: RunGistBundle; calls: ReelCall[]; metric: 'time' | 'output' | 'none'; player: Player; now: Snapshot }
export function Transport({ bundle, calls, metric, player, now }: Props) {
  const [tip, setTip] = useState<{ x: number; text: string }>();
  const dragging = useRef(false);
  const head = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const off = player.onFrame(x => { el.style.left = `${x * 100}%`; });
    return () => { off(); };
  }, [player]);
  const lit = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const off = player.onFrame(x => { el.style.clipPath = `inset(0 ${100 - x * 100}% 0 0)`; });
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
  const gap = 27 / width, edge = 1 - 30 / width;
  const labelled = useMemo(() => {
    const keep = new Set<number>();
    let last = -1;
    for (const [i, x] of starts.entries()) if (x - last >= gap && Math.abs(x - starts[now.step]) >= gap && x <= edge) { keep.add(i); last = x; }
    return keep;
  }, [starts, now.step, gap, edge]);
  const bars = slots.map((c, i) => <i key={i} className={!c ? 'z' : failed(c.call) ? 'e' : ''} style={{ height: `${c ? c.height : 0}%` }} />);
  const at = (e: PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  const hover = (x: number) => {
    const slot = slots[Math.min(total - 1, Math.floor(x * total))];
    const step = slot ? slot.step : starts.findLastIndex(s => s <= x);
    const detail = slot ? `${commandOf(slot.call)}${slot.call.durationMs !== undefined ? ` · ${dur(slot.call.durationMs)}` : ''}${failed(slot.call) ? ` · exit ${slot.call.exitCode}` : ''}` : bundle.steps[step].title;
    setTip({ x: Math.min(92, Math.max(8, x * 100)), text: `${sLabel(step)} · ${detail}` });
  };
  const current = bundle.steps[now.step];
  return (
    <div className="transport">
      <button className="play" aria-label={now.playing ? 'Pause' : 'Play'} onClick={() => player.toggle()}>{now.playing ? <Pause /> : <Play />}</button>
      <div className="reel" ref={track} role="slider" tabIndex={0} aria-label="Run timeline" aria-valuemin={1} aria-valuemax={bundle.steps.length} aria-valuenow={now.step + 1} aria-valuetext={`${sLabel(now.step)} ${current.title}`}
        onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); player.pause(); player.seek(at(e)); }}
        onPointerMove={e => { const x = at(e); if (dragging.current) player.seek(x); hover(x); }}
        onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }} onPointerLeave={() => setTip(undefined)}>
        <div className="marks">{starts.map((x, i) => <span key={i} className={`${i === now.step ? 'on' : labelled.has(i) ? '' : 'quiet'} ${x > edge ? 'end' : ''}`} style={{ left: `${x * 100}%` }}>{sLabel(i)}</span>)}</div>
        <div className={`bars ${dense ? 'dense' : ''}`}>{bars}</div>
        <div className={`bars lit ${dense ? 'dense' : ''}`} ref={lit}>{bars}</div>
        <div className="flags">{slots.map((c, i) => c?.flag ? <i key={i} className={c.flag === 'commit' ? 'c' : ''} style={{ left: `${(i + .5) / total * 100}%` }} /> : null)}</div>
        <div className="head" ref={head} />
        {tip && <div className="tip" style={{ left: `${tip.x}%` }}>{tip.text}</div>}
      </div>
      <div className="ctl">
        <span className="pos">{sLabel(now.step)} · {current.tools.length ? `call ${now.call + 1} of ${current.tools.length}` : 'no tool calls'}</span>
        <span className="lg"><i className="c" />commit</span><span className="lg"><i />test run</span>
        {metric !== 'none' && <span className="lg">bar height · {metric === 'time' ? 'tool time' : 'output size'}</span>}
        <span className="keys"><kbd>←</kbd><kbd>→</kbd> step <kbd>Space</kbd> play</span>
        <span className="sp">{[1, 2].map(speed => <button key={speed} aria-pressed={now.speed === speed} onClick={() => player.setSpeed(speed)}>{speed}×</button>)}</span>
      </div>
    </div>
  );
}
