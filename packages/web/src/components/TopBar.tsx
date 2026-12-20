import { useState } from 'react';
import type { Featured } from '../lib/api.js';
import { plural, sLabel } from '../lib/format.js';
import type { Proof } from '../lib/proof.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { Fit } from './Fit.js';
import { Chevron, Dots, Share, Upload } from './icons.js';
import { Mark } from './Rosette.js';

interface Current { id: string | undefined; title: string; local: boolean }
interface Props {
  current?: Current; proof?: Proof; featured?: Featured[]; crumbs?: string[]; at?: 'boards';
  onOpen?: (id: string) => void; onHome: () => void; onBoards: () => void; onImport: () => void; onShare?: () => void; onSeal?: () => void;
}
export function TopBar({ current, proof, featured = [], crumbs = [], at, onOpen, onHome, onBoards, onImport, onShare, onSeal }: Props) {
  const [menu, setMenu] = useState(false), [more, setMore] = useState(false);
  const close = () => { setMenu(false); setMore(false); };
  useDocumentEvent('pointerdown', e => { if (!(e.target instanceof Element && e.target.closest('.switch,.menu,.more,.actmenu'))) close(); }, menu || more);
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') close(); }, menu || more);
  const done = proof?.chain && !proof.running && proof.revealed === Infinity && proof.ok !== undefined;
  const unread = proof?.images !== 'checking' && proof?.chain?.linkMatches !== false && !!proof?.images?.unread;
  const seal = !current || !proof || !done ? { cls: 'pending', label: 'Verifying…', mark: 'none' as const }
    : current.local ? { cls: 'pending', label: 'Local preview', mark: 'none' as const }
    : proof.ok ? { cls: '', label: 'Verified', mark: 'check' as const }
    : { cls: 'void', label: proof.chain!.brokenAt >= 0 ? `VOID · broken at ${sLabel(proof.chain!.brokenAt)}` : unread ? 'VOID · image unverified' : 'VOID · hash mismatch', mark: 'cross' as const };
  const act = (run: () => void) => () => { setMore(false); run(); };
  return (
    <header className="bar">
      <a className="brand" href="/" aria-label="HowICooked home" onClick={e => { e.preventDefault(); onHome(); }}><span className="brand-badge"><Mark size={22} /></span><b>HowICooked</b></a>
      <nav className="crumb" aria-label="Location">
        {current && <><span className="sep">/</span><button className="switch" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Fit text={current.title} /><Chevron /></button></>}
        {crumbs.map((crumb, i) => <span className="here" key={i}><span className="sep">/</span><span className={i === crumbs.length - 1 ? 'last' : ''}>{crumb}</span></span>)}
      </nav>
      {menu && current && (
        <div className="menu" role="menu">
          {current.id && !featured.some(f => f.id === current.id) && <button role="menuitem" aria-current="true" onClick={() => setMenu(false)}><b>{current.title}</b><span className="tag">unlisted</span><small>Reachable only by its link</small></button>}
          {current.local && <button role="menuitem" aria-current="true" onClick={() => setMenu(false)}><b>{current.title}</b><span className="tag">local preview</span><small>Only in this tab until you publish</small></button>}
          {featured.map(f => (
            <button key={f.id} role="menuitem" aria-current={f.id === current.id} onClick={() => { setMenu(false); onOpen?.(f.id); }}>
              <b>{f.title}</b><span className="tag live">featured</span>
              <small>{plural(f.step_count, 'step')} · {plural(f.commit_count, 'commit')}</small>
            </button>
          ))}
          {!featured.length && <div className="none">No featured runs are published on this server yet.</div>}
        </div>
      )}
      <div className="acts">
        <a className="navlink wide" href="/boards" aria-current={at === 'boards' ? 'page' : undefined} onClick={e => { e.preventDefault(); onBoards(); }}>Boards</a>
        <button className="btn wide" onClick={onImport}><Upload />Import</button>
        {onShare && <button className="btn wide sharebtn" aria-haspopup="dialog" onClick={onShare}><Share />Share</button>}
        {current && <button className={`seal ${seal.cls}`} title={seal.cls === '' ? 'Your browser re-checked every step of this run against its link. Nothing was edited after it was published. Click to see the receipt.' : 'Open the receipt and re-check this run in your browser'} onClick={onSeal}><Mark size={22} digest={proof?.chain?.root} /><span className="lbl">{seal.label}{seal.mark === 'check' && <span className="wide"> unaltered</span>}</span></button>}
        <button className="more" aria-label="More actions" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}><Dots /></button>
        {more && (
          <div className="actmenu" role="menu">
            <button role="menuitem" onClick={act(onBoards)}><b>Boards</b><small>Runs grouped on one page</small></button>
            <button role="menuitem" onClick={act(onImport)}><b>Import</b><small>Scrub and publish a session</small></button>
            {onShare && <button role="menuitem" onClick={act(onShare)}><b>Share</b><small>Card, link, badge and PR receipt</small></button>}
          </div>
        )}
      </div>
    </header>
  );
}
