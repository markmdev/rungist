import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { clipWords, sLabel } from '../lib/format.js';
import { Arrows, Chevron } from './icons.js';

interface Shot { step: number; src: string; caption: string }
interface Pair { before: number; after: number }
interface Props { shots: Shot[]; start: Pair; ratio: number }
export function Compare({ shots, start, ratio }: Props) {
  const [wipe, setWipe] = useState(50), [pair, setPair] = useState(start);
  const dragging = useRef(false);
  const before = shots.find(s => s.step === pair.before)!, after = shots.find(s => s.step === pair.after)!;
  const clamp = (x: number) => Math.min(96, Math.max(4, x));
  const at = (e: PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width * 100); };
  const keys = (e: KeyboardEvent) => {
    const move = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!move && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault(); e.stopPropagation();
    setWipe(w => e.key === 'Home' ? 4 : e.key === 'End' ? 96 : clamp(w + move * (e.shiftKey ? 10 : 2)));
  };
  const picker = (side: keyof Pair, other: keyof Pair) => (
    <label className={side === 'before' ? 'tagL' : 'tagR'} onPointerDown={e => e.stopPropagation()}>
      {sLabel(pair[side])} · {side.toUpperCase()}<Chevron />
      <select aria-label={side === 'before' ? 'Before checkpoint' : 'After checkpoint'} value={pair[side]} onChange={e => setPair({ ...pair, [side]: Number(e.target.value) })}>
        {shots.map(s => <option key={s.step} value={s.step} disabled={s.step === pair[other]}>{sLabel(s.step)} · {clipWords(s.caption, 48)}</option>)}
      </select>
    </label>
  );
  return (
    <div className="frame split" style={{ '--ar': ratio }}
      onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); setWipe(at(e)); }}
      onPointerMove={e => { if (dragging.current) setWipe(at(e)); }}
      onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
      <img src={before.src} alt={`${sLabel(before.step)} before`} draggable={false} />
      <img src={after.src} alt={after.caption} draggable={false} style={{ clipPath: `inset(0 0 0 ${wipe}%)` }} />
      {picker('before', 'after')}
      {picker('after', 'before')}
      <div className="divider" role="slider" tabIndex={0} aria-label={`Compare ${sLabel(before.step)} with ${sLabel(after.step)}`} aria-valuemin={4} aria-valuemax={96} aria-valuenow={Math.round(wipe)} aria-orientation="horizontal" style={{ left: `${wipe}%` }} onKeyDown={keys}><i><Arrows /></i></div>
    </div>
  );
}
