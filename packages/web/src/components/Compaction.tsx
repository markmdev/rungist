import { useCallback, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { Compaction } from '../lib/compaction.js';
import { Caret } from './icons.js';

const GHOST_ROWS = 6;

// WHY: the collapse plays once, when the reader first meets the rail; later visits and reduced-motion readers get the finished line.
function useSeen(): [boolean, (el: HTMLElement | null) => (() => void) | undefined] {
  const [seen, setSeen] = useState(false);
  const watch = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setSeen(true); observer.disconnect(); } }, { threshold: 0.6 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [seen, watch];
}

interface Props { work: Compaction; variant: 'stage' | 'recipe'; startOpen?: boolean; children?: ReactNode }
export function CompactionRail({ work, variant, startOpen = false, children }: Props) {
  const [open, setOpen] = useState(startOpen), [seen, watch] = useSeen(), id = useId();
  if (!work.parts.length) return null;
  const ghost = work.rows.slice(0, GHOST_ROWS), melts = ghost.length > 1 && !open;
  return (
    <div className={`cx ${variant} ${open ? 'open' : ''} ${melts ? 'melts' : ''} ${seen ? 'seen' : ''}`} ref={watch}>
      {melts && <div className="cx-ghost" aria-hidden="true"><div>{ghost.map((row, k) => <span key={k} style={{ '--k': k, '--n': ghost.length }}>{row.text}</span>)}</div></div>}
      <button type="button" className="cx-line" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Caret />
        <span className="cx-parts">{work.parts.map((part, k) => <span key={k}>{part}</span>)}</span>
        <em>{open ? 'Collapse' : 'Expand'}</em>
      </button>
      <div className="cx-body" id={id} inert={!open}>
        <div className="cx-in">
          <ol className="cx-rows">{work.rows.map((row, k) => <li key={k} className={row.exit !== undefined ? 'err' : row.held ? 'held' : ''}><i>{k + 1}</i><span>{row.text}</span>{row.exit !== undefined && <b>exit {row.exit}</b>}</li>)}</ol>
          {children}
        </div>
      </div>
    </div>
  );
}
