import { cacheReadShare, SITE } from '@rungist/core';
import type { MouseEvent } from 'react';
import type { Featured } from '../lib/api.js';
import { plural } from '../lib/format.js';
import { assetUrl } from '../lib/model.js';
import { SiteFooter } from './DocPage.js';
import { Upload } from './icons.js';

export const shortTitle = (title: string): string => title.split(/\s[—–|·:]\s|\s-\s|:\s/)[0].trim() || title;
export function flagshipFacts(run: Featured): string {
  const nexus = typeof run.nexus_fresh_input_tokens === 'number' && typeof run.nexus_cache_read_tokens === 'number' ? cacheReadShare({ freshInputTokens: run.nexus_fresh_input_tokens, cacheReadTokens: run.nexus_cache_read_tokens }) : undefined;
  return [...(nexus ? [`Fireworks Nexus · ${nexus} cached`] : []), plural(run.step_count, 'step'), ...(run.commit_count ? [plural(run.commit_count, 'commit')] : []), ...(!nexus && run.checkpoint_count ? [plural(run.checkpoint_count, 'checkpoint')] : [])].join(' · ');
}

const MEDIUMS: [RegExp, string][] = [
  [/\b(?:game|arcade)\b/i, 'Game'], [/\b(?:film|video|trailer)\b/i, 'Film'], [/\bcompiler\b/i, 'Compiler'], [/\bself-build\b/i, 'Self-build'], [/\bui\b.*\bpolish\b/i, 'UI polish'],
  [/\b(?:website|landing page|web app)\b/i, 'Website'], [/\bapi\b/i, 'API'], [/\bcli\b/i, 'CLI'],
];
// WHY: a run carries no medium field, so the card reads it from the words its publisher chose, title first.
export function medium(run: Pick<Featured, 'title' | 'summary'>): string {
  for (const text of [run.title, run.summary]) for (const [words, name] of MEDIUMS) if (words.test(text)) return name;
  return 'Build';
}
const slot = (index: number): string => String(index + 1).padStart(2, '0');

const POSTER = /^[a-f0-9]{64}$/;
const SHELF = 5;
const follow = (run: () => void) => (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); run(); };

interface Props { featured: Featured[]; current: string; onOpen: (id: string) => void; onImport: () => void; onBoards: () => void; onGallery: () => void }
export function Flagships({ featured, current, onOpen, onImport, onBoards, onGallery }: Props) {
  const runs = featured.slice(0, SHELF);
  return (
    <section className="flag" aria-label="What HowICooked does">
      <div className="flag-say">
        <h1>Show how you <em>cooked</em> it.</h1>
        <p>{SITE.pitch}</p>
        <div className="flag-acts">
          <button className="btn solid" onClick={onImport}><Upload />Drop a session log</button>
          <button className="btn" onClick={onGallery}>Browse the gallery</button>
          <a className="btn" href="/boards" onClick={follow(onBoards)}>Proof Boards</a>
        </div>
      </div>
      <nav className="flag-runs" aria-label="Featured runs">
      <h2><button type="button" onClick={onGallery}>Explore all {featured.length} live recipes<span aria-hidden="true"> →</span></button></h2>
      <ul>
        {runs.map((run, index) => (
          <li key={run.id}>
            <a href={`/t/${run.id}`} aria-current={run.id === current ? 'page' : undefined} title={run.title} onClick={follow(() => onOpen(run.id))}>
              {run.primary_asset && POSTER.test(run.primary_asset) && <img src={assetUrl(run.primary_asset)} alt="" width={64} height={36} loading="lazy" decoding="async" />}
              <span><i>{slot(index)} · {medium(run)}</i><b>{shortTitle(run.title)}</b><small>{flagshipFacts(run)}</small></span>
            </a>
          </li>
        ))}
      </ul>
      </nav>
    </section>
  );
}

interface GalleryProps { featured: Featured[]; current: string | undefined; onOpen: (id: string) => void }
export function Gallery({ featured, current, onOpen }: GalleryProps) {
  return (
    <main className="gal" aria-labelledby="gal-title">
      <div className="gal-in">
        <header className="gal-h">
          <h2 id="gal-title">{plural(featured.length, 'build')} you can check yourself</h2>
          <p>Every card is a real build, published from its agent log. Open one to replay its prompts and checkpoints, read its diffs and re-check its SHA-256 seal in your browser.</p>
        </header>
        <ul className="gal-grid">
          {featured.map((run, index) => (
            <li key={run.id}>
              <a className="gcard" href={`/t/${run.id}`} aria-current={run.id === current ? 'page' : undefined} onClick={follow(() => onOpen(run.id))}>
                <span className="gthumb">{run.primary_asset && POSTER.test(run.primary_asset) && <img src={assetUrl(run.primary_asset)} alt="" loading="lazy" decoding="async" />}</span>
                <span className="gtag">{slot(index)} · {medium(run)}</span>
                <span className="gjump" aria-hidden="true">↗</span>
                <div className="gcap">
                  <b>{run.title}</b>
                  <p>{run.summary}</p>
                  <small>{flagshipFacts(run)}</small>
                </div>
              </a>
            </li>
          ))}
        </ul>
        <SiteFooter />
      </div>
    </main>
  );
}
