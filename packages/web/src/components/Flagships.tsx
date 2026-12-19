import { cacheReadShare } from '@rungist/core';
import type { Featured } from '../lib/api.js';
import { plural } from '../lib/format.js';
import { assetUrl } from '../lib/model.js';

export const shortTitle = (title: string): string => title.split(/\s[—–|·:]\s|\s-\s/)[0].trim() || title;
export function flagshipFacts(run: Featured): string {
  const nexus = typeof run.nexus_fresh_input_tokens === 'number' && typeof run.nexus_cache_read_tokens === 'number' ? cacheReadShare({ freshInputTokens: run.nexus_fresh_input_tokens, cacheReadTokens: run.nexus_cache_read_tokens }) : undefined;
  return [...(nexus ? [`Fireworks Nexus · ${nexus} cached`] : []), plural(run.step_count, 'step'), ...(run.commit_count ? [plural(run.commit_count, 'commit')] : []), ...(!nexus && run.checkpoint_count ? [plural(run.checkpoint_count, 'checkpoint')] : [])].join(' · ');
}

interface Props { featured: Featured[]; current: string; onOpen: (id: string) => void }
export function Flagships({ featured, current, onOpen }: Props) {
  const runs = featured.slice(0, 3);
  return (
    <nav className="flag" aria-label="Featured runs">
      <p className="flag-say"><em>Show how it was cooked.</em><span>The gist and time machine for what people make with AI: apps, sites, films.</span></p>
      <ul>
        {runs.map(run => (
          <li key={run.id}>
            <a href={`/t/${run.id}`} aria-current={run.id === current ? 'page' : undefined} title={run.title} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(run.id); }}>
              {run.primary_asset && /^[a-f0-9]{64}$/.test(run.primary_asset) && <img src={assetUrl(run.primary_asset)} alt="" width={64} height={36} loading="lazy" decoding="async" />}
              <span><b>{shortTitle(run.title)}</b><small>{flagshipFacts(run)}</small></span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
