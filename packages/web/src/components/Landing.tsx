import { agentPrompt, installCommand, publishCommand, SITE } from '@rungist/core';
import { useState } from 'react';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import type { Featured } from '../lib/api.js';
import { assetUrl } from '../lib/model.js';
import { CopyButton } from './CopyButton.js';
import { SiteFooter } from './DocPage.js';
import { Check, Play, Upload } from './icons.js';

const WAYS = {
  cli: { tab: 'Install CLI', copy: 'Copy commands', note: 'Needs git and Node.js 22 or newer. Run the second line in the repo your agent worked in.' },
  agent: { tab: 'Point your agent', copy: 'Copy agent prompt', note: 'Paste it into Codex or Claude Code. Your agent reads the skill and publishes for you.' },
} as const;
type Way = keyof typeof WAYS;

const ORDER = Object.keys(WAYS) as Way[];

function InstallBlock({ ref }: { ref: Ref<HTMLDivElement> }) {
  const [way, setWay] = useState<Way>('cli');
  const lines = way === 'cli' ? [installCommand(location.origin), publishCommand(location.origin)] : [agentPrompt(location.origin)];
  const step = (e: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const to = e.key === 'ArrowRight' ? (from + 1) % ORDER.length : e.key === 'ArrowLeft' ? (from + ORDER.length - 1) % ORDER.length : e.key === 'Home' ? 0 : e.key === 'End' ? ORDER.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    setWay(ORDER[to]);
    const tab = e.currentTarget.parentElement?.children[to];
    if (tab instanceof HTMLElement) tab.focus();
  };
  return (
    <div className="inst" id="install" ref={ref} tabIndex={-1}>
      <div className="inst-top">
        <div className="inst-tabs" role="tablist" aria-label="How to install">
          {ORDER.map((key, index) => <button key={key} role="tab" id={`inst-${key}`} tabIndex={way === key ? 0 : -1} aria-selected={way === key} aria-controls="inst-panel" onClick={() => setWay(key)} onKeyDown={e => step(e, index)}>{WAYS[key].tab}</button>)}
        </div>
        <span className="inst-leds" aria-hidden="true"><i /><i /><i /></span>
      </div>
      <div role="tabpanel" id="inst-panel" aria-labelledby={`inst-${way}`}>
        <pre className={`inst-code ${way}`}>{lines.map(line => <code key={line}>{line}</code>)}</pre>
        <div className="inst-foot">
          <p className="inst-note">{WAYS[way].note}</p>
          <CopyButton key={way} className="inst-copy" text={lines.join('\n')} label={WAYS[way].copy} done="Copied!" />
        </div>
      </div>
    </div>
  );
}

const POSTER = /^[a-f0-9]{64}$/;
function Stickers({ featured }: { featured: Featured[] }) {
  const shots = featured.filter(run => run.primary_asset && POSTER.test(run.primary_asset)), card = shots.at(2) ?? shots.at(1);
  return (
    <div className="stk" aria-hidden="true">
      {card && <span className="stk-card"><img src={assetUrl(card.primary_asset!)} alt="" loading="lazy" decoding="async" /><i>checkpoint</i></span>}
      <span className="stk-tabs"><i>Step 1</i><i>Step 4</i><i>Step 8</i></span>
      <span className="stk-play"><Play /></span>
      {shots[0] && <span className="stk-bezel"><img src={assetUrl(shots[0].primary_asset!)} alt="" loading="lazy" decoding="async" /><i><b /><b /><b />Checkpoint</i></span>}
      <span className="stk-seal"><Check />sha-256 unaltered</span>
      <span className="stk-diff"><b>+ prompt</b><b>+ diff</b><b>+ checkpoint</b></span>
    </div>
  );
}

interface Props { featured: Featured[]; install: Ref<HTMLDivElement>; scroller: Ref<HTMLDivElement>; onImport: () => void; onExamples?: () => void; children?: ReactNode }
export function Landing({ featured, install, scroller, onImport, onExamples, children }: Props) {
  const [lead, rest] = SITE.headline.split('recipe');
  return (
    <div className="land" ref={scroller}>
      <section className="hero" aria-labelledby="hero-title">
        <Stickers featured={featured} />
        <div className="hero-in">
          <p className="hero-tag">{SITE.tagline}</p>
          <h1 id="hero-title">{lead}<em>recipe</em>{rest}</h1>
          <p className="hero-sub">{SITE.pitch}</p>
          <InstallBlock ref={install} />
          <div className="hero-acts">
            {onExamples && <button className="btn" onClick={onExamples}>Explore live builds<span aria-hidden="true"> ↓</span></button>}
            <button className="btn" onClick={onImport}><Upload />Drop a .jsonl log</button>
          </div>
          <ul className="hero-trust">{SITE.trust.map(line => <li key={line}><Check />{line}</li>)}</ul>
        </div>
      </section>
      {children}
      <div className="land-foot"><SiteFooter /></div>
    </div>
  );
}
