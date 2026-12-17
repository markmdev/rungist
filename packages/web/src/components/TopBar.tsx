import { useState } from 'react';
import type { Featured } from '../lib/api.js';
import { plural, short, shortHash, sLabel } from '../lib/format.js';
import type { Proof } from '../lib/proof.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { Fit } from './Fit.js';
import { Chain, Chevron, Copy, Dots, Logo, Shield, Upload } from './icons.js';

interface Current { id: string | undefined; title: string; owner: string | undefined; step: number; steps: number; local: boolean; nexus: string | undefined }
interface Props { current?: Current; proof?: Proof; featured: Featured[]; onOpen: (id: string) => void; onHome: () => void; onImport: () => void; onCopyAgent: () => void; onCopyLink: () => void; onSeal: () => void; onNexus: () => void }
export function TopBar({ current, proof, featured, onOpen, onHome, onImport, onCopyAgent, onCopyLink, onSeal, onNexus }: Props) {
  const [menu, setMenu] = useState(false), [more, setMore] = useState(false);
  const close = () => { setMenu(false); setMore(false); };
  useDocumentEvent('pointerdown', e => { if (!(e.target instanceof Element && e.target.closest('.switch,.menu,.more,.pop'))) close(); }, menu || more);
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') close(); }, menu || more);
  const done = proof?.chain && !proof.running && proof.revealed === Infinity && proof.ok !== undefined;
  const unread = proof?.images !== 'checking' && proof?.chain?.linkMatches !== false && !!proof?.images?.unread;
  const seal = !current || !proof || !done ? { cls: 'pending', label: 'Verifying…', mark: 'none' as const }
    : current.local ? { cls: 'pending', label: 'Local preview', mark: 'none' as const }
    : proof.ok ? { cls: '', label: 'Unaltered', mark: 'check' as const }
    : { cls: 'void', label: proof.chain!.brokenAt >= 0 ? `VOID · broken at ${sLabel(proof.chain!.brokenAt)}` : unread ? 'VOID · image unverified' : 'VOID · hash mismatch', mark: 'cross' as const };
  const act = (run: () => void) => () => { setMore(false); run(); };
  return <>
    <header className="bar">
      <a className="brand" href="/" aria-label="RunGist home" onClick={e => { e.preventDefault(); onHome(); }}><Logo /><b>RunGist</b></a>
      <nav className="crumb" aria-label="Trace">
        {current && <>
          {current.owner && <><span className="sep">/</span><span className="who">{current.owner}</span></>}
          <span className="sep">/</span>
          <button className="switch" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Fit text={current.title} /><Chevron /></button>
          <span className="sep">/</span><span className="stepno">Step {current.step + 1} of {current.steps}</span>
        </>}
      </nav>
      {menu && current && (
        <div className="menu" role="menu">
          {current.id && !featured.some(f => f.id === current.id) && <button role="menuitem" aria-current="true" onClick={() => setMenu(false)}><b>{current.title}</b><span className="tag">unlisted</span><small>Reachable only by its link</small></button>}
          {current.local && <button role="menuitem" aria-current="true" onClick={() => setMenu(false)}><b>{current.title}</b><span className="tag">local preview</span><small>Only in this tab until you publish</small></button>}
          {featured.map(f => (
            <button key={f.id} role="menuitem" aria-current={f.id === current.id} onClick={() => { setMenu(false); onOpen(f.id); }}>
              <b>{f.title}</b><span className="tag live">featured</span>
              <small>{plural(f.step_count, 'step')} · {plural(f.checkpoint_count, 'checkpoint')} · {plural(f.commit_count, 'commit')} · {short(f.fresh_input_tokens + f.cache_read_tokens + f.output_tokens)} tokens</small>
            </button>
          ))}
          {!featured.length && <div className="none">No featured runs are published on this server yet.</div>}
        </div>
      )}
      <div className="acts">
        <div className={`pop ${more ? 'open' : ''}`}>
          <button className="btn" onClick={act(onImport)}><Upload />Import .jsonl</button>
          {current && <button className="btn" onClick={act(onCopyAgent)}><Copy />Copy for Agent</button>}
          {current?.id && <button className="btn" onClick={act(onCopyLink)}><Chain />Copy Link</button>}
        </div>
        {current && <button className={`seal ${seal.cls}`} title="Open the receipt and recompute the SHA-256 chain in this browser" onClick={onSeal}><Shield mark={seal.mark} /><span className="lbl">{seal.label}</span>{done && !current.local && <span className="mono">sha256:{shortHash(proof!.chain!.root)}</span>}</button>}
        <button className="more" aria-label="More actions" aria-expanded={more} onClick={() => setMore(!more)}><Dots /></button>
      </div>
    </header>
    <div className="pitch">
      <p><b>GitHub Gist for coding-agent runs</b> — replayable, redacted, tamper-evident build receipts for PR reviews and client handoffs.</p>
      {current?.nexus && <button className="nx-chip" title="Open Telemetry for this run’s Fireworks Nexus sessions" onClick={onNexus}><i className="nx-mark" />{current.nexus}</button>}
    </div>
  </>;
}
