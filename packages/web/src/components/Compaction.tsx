import { useCallback, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { Compaction } from '../lib/compaction.js';
import { reportBlocks } from '../lib/recipe.js';
import { Inline } from './Code.js';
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

export function Said({ messages }: { messages: readonly string[] }) {
  return (
    <div className="said">
      {messages.flatMap((message, m) => reportBlocks(message).map((block, i) => block.kind === 'p'
        ? <p key={`${m}.${i}`}><Inline text={block.text} /></p>
        : <ul key={`${m}.${i}`}>{block.items.map((item, k) => <li key={k}><Inline text={item} /></li>)}</ul>))}
    </div>
  );
}

interface Props { work: Compaction; variant: 'stage' | 'recipe'; startOpen?: boolean; children?: ReactNode }
export function CompactionRail({ work, variant, startOpen = false, children }: Props) {
  const [open, setOpen] = useState(startOpen), [seen, watch] = useSeen(), id = useId();
  if (!work.parts.length) return null;
  const parts = <span className="cx-parts">{work.parts.map((part, k) => <span key={k}>{part}</span>)}</span>;
  const said = work.messages.length > 0, did = work.rows.length > 0;
  if (!said && !did && !children) return <div className={`cx ${variant}`}><p className="cx-line">{parts}</p></div>;
  const ghost = work.rows.slice(0, GHOST_ROWS), melts = ghost.length > 1 && !open;
  const label = said && did ? 'Show full response & actions' : said ? 'Show full response' : did ? 'Show actions' : 'Show steps';
  return (
    <div className={`cx ${variant} ${open ? 'open' : ''} ${melts ? 'melts' : ''} ${seen ? 'seen' : ''}`} ref={watch}>
      {melts && <div className="cx-ghost" aria-hidden="true"><div>{ghost.map((row, k) => <span key={k} style={{ '--k': k, '--n': ghost.length }}>{row.text}</span>)}</div></div>}
      <button type="button" className="cx-line" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Caret />
        {parts}
        <em>{open ? 'Hide' : label}</em>
      </button>
      <div className="cx-body" id={id} inert={!open}>
        <div className="cx-in">
          {said && <Said messages={work.messages} />}
          {did && <ol className="cx-rows">{work.rows.map((row, k) => <li key={k} className={row.exit !== undefined ? 'err' : row.held ? 'held' : ''}><i>{k + 1}</i><span>{row.text}</span>{row.exit !== undefined && <b>exit {row.exit}</b>}</li>)}</ol>}
          {children}
        </div>
      </div>
    </div>
  );
}
