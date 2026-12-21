import { useMemo, useState } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { num, plural, sLabel } from '../lib/format.js';
import { compaction } from '../lib/compaction.js';
import { assetUrl, clipUrl, unpublishedPromptNote } from '../lib/model.js';
import { chapters, factLine, promptChapters, recipeFacts, when } from '../lib/recipe.js';
import type { Chapter } from '../lib/recipe.js';
import { Inline } from './Code.js';
import { CopyButton } from './CopyButton.js';
import { Clip } from './Clip.js';
import { SiteFooter } from './DocPage.js';
import { Split } from './icons.js';
import { AgentTurn, HumanGap, HumanTurn, Leds, NOTHING_RECORDED, agentBadge, promptLabel } from './Turn.js';

const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'captured with rungist checkpoint', backfill: 'rendered later from the commit' } as const;

type Shot = Chapter['checkpoints'][number];
function ShotFigure({ bundle, id, shot, onSelectStep, onOpenCompare }: { bundle: RunGistBundle; id: string | undefined; shot: Shot; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void }) {
  const asset = bundle.assets.find(a => a.sha256 === shot.asset), video = bundle.steps[shot.step].checkpoint?.video;
  const clip = video ? bundle.assets.find(a => a.sha256 === video) : undefined, later = shot.capturedBy === 'backfill';
  return (
    <figure className="rcp-shot">
      {clip && id
        ? <div className="rcp-frame rcp-clip" style={{ '--ar': clip.width / clip.height }}><Clip src={clipUrl(id, clip.sha256)} poster={assetUrl(shot.asset)} label={shot.caption ?? `The cut at ${sLabel(shot.step)}`} durationMs={clip.durationMs} /></div>
        : <button type="button" className="rcp-frame" onClick={() => onSelectStep(shot.step)} aria-label={`Open ${sLabel(shot.step)} in the timeline`}>
          <img src={assetUrl(shot.asset)} alt={shot.caption ?? `The product at ${sLabel(shot.step)}`} loading="lazy" decoding="async" {...(asset ? { width: asset.width, height: asset.height } : {})} />
        </button>}
      <figcaption>
        <span>{clip ? `The cut at ${sLabel(shot.step)}, ${later ? 'encoded later from the commit' : capturedBy[shot.capturedBy]}.` : `The product at ${sLabel(shot.step)}, ${capturedBy[shot.capturedBy]}.`}</span>
        {clip && <button type="button" className="btn sm" onClick={() => onSelectStep(shot.step)}>Open in timeline</button>}
        {shot.before >= 0 && <button type="button" className="btn sm" onClick={() => onOpenCompare(shot.step)}><Split />Compare before / after</button>}
      </figcaption>
    </figure>
  );
}

interface ChapterProps { bundle: RunGistBundle; id: string | undefined; chapter: Chapter; label: string; promptOnly: boolean; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void }
function ChapterCard({ bundle, id: traceId, chapter, label, promptOnly, onSelectStep, onOpenCompare }: ChapterProps) {
  const { prompt, commit } = chapter, at = when(chapter.startedAt), id = `rcp-${chapter.number}`, jump = commit?.step ?? chapter.steps.at(-1)!;
  const work = useMemo(() => compaction(chapter.steps.map(i => bundle.steps[i]), !bundle.sessions[chapter.session]?.timeSource), [bundle, chapter]);
  return (
    <article className="rcp-ch" aria-labelledby={`${id}-when`}>
      <p className="rcp-when" id={`${id}-when`}><b>{String(chapter.number).padStart(2, '0')}</b><span>{at.date}</span><span>{at.time}</span></p>
      {prompt
        ? <HumanTurn label={label} text={prompt.text} edited={prompt.edited} max={520} lines={12}><CopyButton text={prompt.text} label="Copy prompt" done="Prompt copied" className="btn sm" /></HumanTurn>
        : chapter.promptState === 'unpublished' ? <HumanGap note={unpublishedPromptNote(chapter.newSession, true)} /> : null}
      {promptOnly ? (
        <p className="rcp-then"><Leds /><span>Agent</span><i>{work.lead ? <Inline text={work.lead} /> : work.empty ? NOTHING_RECORDED : work.parts.join(' · ')}</i><button type="button" onClick={() => onSelectStep(jump)}>Open {sLabel(jump)} in the timeline</button></p>
      ) : (
        <AgentTurn badge={agentBadge(bundle, chapter.session)} work={work} variant="recipe" details={
          <div className="rcp-calls">
            {chapter.steps.map(index => <button type="button" key={index} onClick={() => onSelectStep(index)} title={`Open ${sLabel(index)} in the timeline`}><em>{sLabel(index)}</em><span>{bundle.steps[index].title}</span><i>Open in timeline</i></button>)}
          </div>}>
          {chapter.checkpoints.map(shot => <ShotFigure key={shot.step} bundle={bundle} id={traceId} shot={shot} onSelectStep={onSelectStep} onOpenCompare={onOpenCompare} />)}
          {commit?.url && <p className="agent-notes"><span><a href={commit.url} target="_blank" rel="noopener noreferrer" title={commit.subject}>Open commit {commit.sha.slice(0, 7)}</a></span></p>}
        </AgentTurn>
      )}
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
      <div className="rcp-in sheet">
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
        <ol className="rcp-list">{shown.map(chapter => <li key={chapter.number}><ChapterCard bundle={bundle} id={id} chapter={chapter} label={chapter.prompt ? promptLabel(prompts.indexOf(chapter) + 1, prompts.length) : ''} promptOnly={brief} onSelectStep={onSelectStep} onOpenCompare={onOpenCompare} /></li>)}</ol>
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
