import { cacheReadShare } from '@rungist/core';
import type { MouseEvent } from 'react';
import type { Featured } from '../lib/api.js';
import { plural } from '../lib/format.js';
import { assetUrl } from '../lib/model.js';
import { Upload } from './icons.js';

export const shortTitle = (title: string): string => title.split(/\s[—–|·:]\s|\s-\s/)[0].trim() || title;
export function flagshipFacts(run: Featured): string {
  const nexus = typeof run.nexus_fresh_input_tokens === 'number' && typeof run.nexus_cache_read_tokens === 'number' ? cacheReadShare({ freshInputTokens: run.nexus_fresh_input_tokens, cacheReadTokens: run.nexus_cache_read_tokens }) : undefined;
  return [...(nexus ? [`Fireworks Nexus · ${nexus} cached`] : []), plural(run.step_count, 'step'), ...(run.commit_count ? [plural(run.commit_count, 'commit')] : []), ...(!nexus && run.checkpoint_count ? [plural(run.checkpoint_count, 'checkpoint')] : [])].join(' · ');
}

const POSTER = /^[a-f0-9]{64}$/;
const follow = (run: () => void) => (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); run(); };

interface Props { featured: Featured[]; current: string; onOpen: (id: string) => void; onImport: () => void; onBoards: () => void; onGallery: () => void }
export function Flagships({ featured, current, onOpen, onImport, onBoards, onGallery }: Props) {
  const runs = featured.slice(0, 3);
  return (
    <section className="flag" aria-label="What HowICooked does">
      <div className="flag-say">
        <h1>AI demos look fake. Show the recipe.</h1>
        <p>Turn any Codex, Claude Code or Fireworks Nexus agent log into a shareable, verified build recipe: real prompts, visual checkpoints, secrets scrubbed on your machine.</p>
        <div className="flag-acts">
          <button className="btn solid" onClick={onImport}><Upload />Share your own log</button>
          <a className="btn" href="/boards" onClick={follow(onBoards)}>Proof Boards</a>
        </div>
      </div>
      <nav className="flag-runs" aria-label="Featured runs">
      <h2><button type="button" onClick={onGallery}>Explore all {featured.length} live recipes<span aria-hidden="true"> →</span></button></h2>
      <ul>
        {runs.map(run => (
          <li key={run.id}>
            <a href={`/t/${run.id}`} aria-current={run.id === current ? 'page' : undefined} title={run.title} onClick={follow(() => onOpen(run.id))}>
              {run.primary_asset && POSTER.test(run.primary_asset) && <img src={assetUrl(run.primary_asset)} alt="" width={64} height={36} loading="lazy" decoding="async" />}
              <span><b>{shortTitle(run.title)}</b><small>{flagshipFacts(run)}</small></span>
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
          <h2 id="gal-title">Live recipes</h2>
          <p>Every card is a real build, published from its agent log. Open one to replay its prompts and checkpoints, read its diffs and re-check its SHA-256 seal in your browser.</p>
        </header>
        <ul className="gal-grid">
          {featured.map(run => (
            <li key={run.id}>
              <a className="gcard" href={`/t/${run.id}`} aria-current={run.id === current ? 'page' : undefined} onClick={follow(() => onOpen(run.id))}>
                <span className="gthumb">{run.primary_asset && POSTER.test(run.primary_asset) && <img src={assetUrl(run.primary_asset)} alt="" loading="lazy" decoding="async" />}</span>
                <b>{run.title}</b>
                <p>{run.summary}</p>
                <small>{flagshipFacts(run)}</small>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
