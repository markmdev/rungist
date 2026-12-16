import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { sLabel } from '../lib/format.js';
import { Arrows } from './icons.js';

interface Props { before: { step: number; src: string }; after: { step: number; src: string; alt: string }; ratio: number }
export function Compare({ before, after, ratio }: Props) {
  const [wipe, setWipe] = useState(50);
  const dragging = useRef(false);
  const clamp = (x: number) => Math.min(96, Math.max(4, x));
  const at = (e: PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width * 100); };
  const keys = (e: KeyboardEvent) => {
    const move = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!move && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault(); e.stopPropagation();
    setWipe(w => e.key === 'Home' ? 4 : e.key === 'End' ? 96 : clamp(w + move * (e.shiftKey ? 10 : 2)));
  };
  return (
    <div className="frame split" style={{ '--ar': ratio }}
      onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); setWipe(at(e)); }}
      onPointerMove={e => { if (dragging.current) setWipe(at(e)); }}
      onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
      <img src={before.src} alt={`${sLabel(before.step)} before`} draggable={false} />
      <img src={after.src} alt={after.alt} draggable={false} style={{ clipPath: `inset(0 0 0 ${wipe}%)` }} />
      <span className="tagL">{sLabel(before.step)} · BEFORE</span>
      <span className="tagR">{sLabel(after.step)} · AFTER</span>
      <div className="divider" role="slider" tabIndex={0} aria-label={`Compare ${sLabel(before.step)} with ${sLabel(after.step)}`} aria-valuemin={4} aria-valuemax={96} aria-valuenow={Math.round(wipe)} aria-orientation="horizontal" style={{ left: `${wipe}%` }} onKeyDown={keys}><i><Arrows /></i></div>
    </div>
  );
}
