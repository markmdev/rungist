import { useMemo, useState } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { dur, num, plural, sLabel } from '../lib/format.js';
import { compaction } from '../lib/compaction.js';
import { assetUrl, clipUrl, unpublishedPromptNote } from '../lib/model.js';
import { chapters, factLine, promptChapters, recipeFacts, reportBlocks, when } from '../lib/recipe.js';
import type { Chapter } from '../lib/recipe.js';
import { Inline, Prose } from './Code.js';
import { CopyButton } from './CopyButton.js';
import { Clip } from './Clip.js';
import { CompactionRail } from './Compaction.js';
import { SiteFooter } from './DocPage.js';
import { Split } from './icons.js';

const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'captured with rungist checkpoint', backfill: 'rendered later from the commit' } as const;
const LONG_PROMPT = 520;

interface ChapterProps { bundle: RunGistBundle; id: string | undefined; chapter: Chapter; promptOnly: boolean; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void }
function ChapterCard({ bundle, id: traceId, chapter, promptOnly, onSelectStep, onOpenCompare }: ChapterProps) {
  const [fullPrompt, setFullPrompt] = useState(false), [fullReport, setFullReport] = useState(false);
  const { prompt, checkpoint, commit } = chapter, at = when(chapter.startedAt), id = `rcp-${chapter.number}`;
  const took = Math.max(0, Date.parse(chapter.endedAt) - Date.parse(chapter.startedAt));
  const blocks = chapter.report ? reportBlocks(chapter.report) : [], shownBlocks = fullReport ? blocks : blocks.slice(0, 1);
  const asset = checkpoint && bundle.assets.find(a => a.sha256 === checkpoint.asset), video = checkpoint && bundle.steps[checkpoint.step].checkpoint?.video;
  const clip = video ? bundle.assets.find(a => a.sha256 === video) : undefined, later = checkpoint?.capturedBy === 'backfill';
  const work = useMemo(() => compaction(chapter.steps.map(i => bundle.steps[i]), bundle.assets), [bundle, chapter]);
  const long = !!prompt && prompt.text.length > LONG_PROMPT;
  return (
    <article className={`rcp-ch ${promptOnly ? 'brief' : ''}`} aria-labelledby={`${id}-title`}>
      <div className="rcp-when">
        <b>{String(chapter.number).padStart(2, '0')}</b>
        <span>{at.date}</span>
        <span>{at.time}{took >= 1000 ? ` · ${dur(took)}` : ''}</span>
      </div>
      <div className="rcp-body">
        {prompt ? (
          <section className="rcp-prompt" aria-label="The prompt">
            <h3 className="rcp-label">The prompt{prompt.edited && <em>edited by the publisher</em>}</h3>
            <blockquote className={long && !fullPrompt ? 'clamp' : ''}><Prose text={prompt.text} /></blockquote>
            <div className="rcp-row">
              <CopyButton text={prompt.text} label="Copy prompt" done="Prompt copied" className="btn sm" />
              {long && <button type="button" className="rcp-more" aria-expanded={fullPrompt} onClick={() => setFullPrompt(!fullPrompt)}>{fullPrompt ? 'Show less' : `Read all ${num(prompt.text.length)} characters`}</button>}
            </div>
          </section>
        ) : chapter.promptState !== 'none' ? (
          <p className="rcp-note">{chapter.promptState === 'continues' ? 'Same prompt. The agent keeps going to the next milestone.' : unpublishedPromptNote(chapter.newSession, true)}</p>
        ) : null}

        {promptOnly && <p className="rcp-then"><span>Then the agent built</span><button type="button" id={`${id}-title`} onClick={() => onSelectStep(commit?.step ?? chapter.steps.at(-1)!)} title="Open this step in the timeline"><Inline text={chapter.headline} /></button></p>}

        {!promptOnly && checkpoint && (
          <figure className="rcp-shot">
            {clip && traceId
              ? <div className="rcp-frame rcp-clip" style={{ '--ar': clip.width / clip.height }}><Clip src={clipUrl(traceId, clip.sha256)} poster={assetUrl(checkpoint.asset)} label={checkpoint.caption ?? `The cut at ${sLabel(checkpoint.step)}`} durationMs={clip.durationMs} /></div>
              : <button type="button" className="rcp-frame" onClick={() => onSelectStep(checkpoint.step)} aria-label={`Open ${sLabel(checkpoint.step)} in the timeline`}>
                <img src={assetUrl(checkpoint.asset)} alt={checkpoint.caption ?? `The product at ${sLabel(checkpoint.step)}`} loading="lazy" decoding="async" {...(asset ? { width: asset.width, height: asset.height } : {})} />
              </button>}
            <figcaption>
              <span>{clip ? `The cut at ${sLabel(checkpoint.step)}, ${later ? 'encoded later from the commit' : capturedBy[checkpoint.capturedBy]}.` : `The product at ${sLabel(checkpoint.step)}, ${capturedBy[checkpoint.capturedBy]}.`}</span>
              {clip && <button type="button" className="btn sm" onClick={() => onSelectStep(checkpoint.step)}>Open in timeline</button>}
              {checkpoint.before >= 0 && <button type="button" className="btn sm" onClick={() => onOpenCompare(checkpoint.step)}><Split />Compare before / after</button>}
            </figcaption>
          </figure>
        )}

        {!promptOnly && <section className="rcp-out" aria-label="What the agent built">
          <h3 className="rcp-label">What the agent built</h3>
          <h2 id={`${id}-title`}><Inline text={chapter.headline} /></h2>
          {(commit || chapter.tests) && <p className="rcp-line"><span className="rcp-dots">
            {commit && <span title={commit.subject}>{commit.url ? <a href={commit.url} target="_blank" rel="noopener noreferrer">commit {commit.sha.slice(0, 7)}</a> : `commit ${commit.sha.slice(0, 7)}`}</span>}
            {chapter.tests && <span className={chapter.tests.status} title={chapter.tests.summary}>tests {chapter.tests.status}</span>}
          </span></p>}
          {shownBlocks.length > 0 && (
            <div className="rcp-report">
              {shownBlocks.map((block, i) => block.kind === 'p' ? <p key={i}><Inline text={block.text} /></p> : <ul key={i}>{block.items.map((item, k) => <li key={k}><Inline text={item} /></li>)}</ul>)}
              {blocks.length > 1 && <button type="button" className="rcp-more" aria-expanded={fullReport} onClick={() => setFullReport(!fullReport)}>{fullReport ? 'Show less' : 'Read the agent’s full report'}</button>}
            </div>
          )}
          <CompactionRail work={work} variant="recipe">
            <div className="rcp-calls">
              {chapter.steps.map(index => <button type="button" key={index} onClick={() => onSelectStep(index)} title={`Open ${sLabel(index)} in the timeline`}><em>{sLabel(index)}</em><span>{bundle.steps[index].title}</span><i>Open in timeline</i></button>)}
            </div>
          </CompactionRail>
        </section>}
      </div>
    </article>
  );
}

interface Props { bundle: RunGistBundle; id?: string | undefined; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void; onOpenShare?: () => void; footer?: boolean }
export function RecipeView({ bundle, id, onSelectStep, onOpenCompare, onOpenShare, footer = true }: Props) {
  const list = useMemo(() => chapters(bundle), [bundle]), facts = useMemo(() => recipeFacts(bundle), [bundle]);
  const prompts = useMemo(() => promptChapters(list), [list]), [promptOnly, setPromptOnly] = useState(false);
  const line = factLine(facts), brief = promptOnly && prompts.length > 0, shown = brief ? prompts : list;
  return (
    <main className="rcp" aria-labelledby="rcp-title">
      <div className="rcp-in">
        <header className="rcp-mast">
          <p className="rcp-eyebrow">How it was built</p>
          <h1 id="rcp-title">{bundle.title}</h1>
          {bundle.summary.trim() && <p className="rcp-sum">{bundle.summary}</p>}
          <p className="rcp-facts"><span className="rcp-dots">{line.map(fact => <span key={fact}>{fact}</span>)}</span></p>
          <div className="rcp-acts">
            {onOpenShare && <button type="button" className="btn solid" onClick={onOpenShare}>Share this build</button>}
            {facts.repo && <a className="btn" href={facts.repo.url} target="_blank" rel="noopener noreferrer">{facts.repo.label}<span aria-hidden="true">↗</span></a>}
          </div>
        </header>
        {prompts.length > 0 && (
          <div className="rcp-filter" role="group" aria-label="What to read">
            <button type="button" aria-pressed={!brief} onClick={() => setPromptOnly(false)}>All chapters<i>{num(list.length)}</i></button>
            <button type="button" aria-pressed={brief} onClick={() => setPromptOnly(true)}>Prompts only<i>{num(prompts.length)}</i></button>
          </div>
        )}
        <ol className="rcp-list">{shown.map(chapter => <li key={chapter.number}><ChapterCard bundle={bundle} id={id} chapter={chapter} promptOnly={brief} onSelectStep={onSelectStep} onOpenCompare={onOpenCompare} /></li>)}</ol>
        <footer className="rcp-end">
          <p>That is the whole build: {plural(facts.steps, 'step')}{facts.commits ? `, ${plural(facts.commits, 'commit')}` : ''}, by {facts.agents.join(' and ')}. Every step is sealed in a SHA-256 chain you can recompute in your browser.</p>
          <div className="rcp-acts">
            <button type="button" className="btn solid" onClick={() => onSelectStep(0)}>Replay it step by step</button>
            {onOpenShare && <button type="button" className="btn" onClick={onOpenShare}>Share this build</button>}
          </div>
        </footer>
        {footer && <SiteFooter />}
      </div>
    </main>
  );
}
