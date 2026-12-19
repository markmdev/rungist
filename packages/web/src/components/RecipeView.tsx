import { useMemo, useState } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { dur, num, plural, sLabel } from '../lib/format.js';
import { assetUrl } from '../lib/model.js';
import { callRows, chapters, factLine, promptChapters, recipeFacts, reportBlocks, when } from '../lib/recipe.js';
import type { Chapter } from '../lib/recipe.js';
import { Inline, Prose } from './Code.js';
import { CopyButton } from './CopyButton.js';
import { Caret, Split } from './icons.js';

const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'captured with rungist checkpoint', backfill: 'rendered later from the commit' } as const;
const LONG_PROMPT = 520;

interface ChapterProps { bundle: RunGistBundle; chapter: Chapter; promptOnly: boolean; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void }
function ChapterCard({ bundle, chapter, promptOnly, onSelectStep, onOpenCompare }: ChapterProps) {
  const [fullPrompt, setFullPrompt] = useState(false), [fullReport, setFullReport] = useState(false), [calls, setCalls] = useState(false);
  const { prompt, checkpoint, commit } = chapter, at = when(chapter.startedAt), id = `rcp-${chapter.number}`;
  const took = Math.max(0, Date.parse(chapter.endedAt) - Date.parse(chapter.startedAt));
  const blocks = chapter.report ? reportBlocks(chapter.report) : [], shownBlocks = fullReport ? blocks : blocks.slice(0, 1);
  const asset = checkpoint && bundle.assets.find(a => a.sha256 === checkpoint.asset);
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
          <p className="rcp-note">{chapter.promptState === 'continues' ? 'Same prompt. The agent keeps going to the next milestone.' : 'A new session starts here. The publisher did not publish its prompt.'}</p>
        ) : null}

        {promptOnly && <p className="rcp-then"><span>Then the agent built</span><button type="button" id={`${id}-title`} onClick={() => onSelectStep(commit?.step ?? chapter.steps.at(-1)!)} title="Open this step in the timeline"><Inline text={chapter.headline} /></button></p>}

        {!promptOnly && checkpoint && (
          <figure className="rcp-shot">
            <button type="button" className="rcp-frame" onClick={() => onSelectStep(checkpoint.step)} aria-label={`Open ${sLabel(checkpoint.step)} in the timeline`}>
              <img src={assetUrl(checkpoint.asset)} alt={checkpoint.caption ?? `The product at ${sLabel(checkpoint.step)}`} loading="lazy" decoding="async" {...(asset ? { width: asset.width, height: asset.height } : {})} />
            </button>
            <figcaption>
              <span>The product at {sLabel(checkpoint.step)}, {capturedBy[checkpoint.capturedBy]}.</span>
              {checkpoint.before >= 0 && <button type="button" className="btn sm" onClick={() => onOpenCompare(checkpoint.step)}><Split />Compare before / after</button>}
            </figcaption>
          </figure>
        )}

        {!promptOnly && <section className="rcp-out" aria-label="What the agent built">
          <h3 className="rcp-label">What the agent built</h3>
          <h2 id={`${id}-title`}><Inline text={chapter.headline} /></h2>
          <p className="rcp-line"><span className="rcp-dots">
            {chapter.files > 0 && <span><b className="add">+{num(chapter.additions)}</b> <b className="del">−{num(chapter.deletions)}</b></span>}
            {chapter.files > 0 && <span>{plural(chapter.files, 'file')}</span>}
            {commit && <span title={commit.subject}>{commit.url ? <a href={commit.url} target="_blank" rel="noopener noreferrer">commit {commit.sha.slice(0, 7)}</a> : `commit ${commit.sha.slice(0, 7)}`}</span>}
            {chapter.tests && <span className={chapter.tests.status} title={chapter.tests.summary}>tests {chapter.tests.status}</span>}
            {!chapter.files && !commit && <span>{plural(chapter.tools, 'tool call')}</span>}
          </span></p>
          {shownBlocks.length > 0 && (
            <div className="rcp-report">
              {shownBlocks.map((block, i) => block.kind === 'p' ? <p key={i}><Inline text={block.text} /></p> : <ul key={i}>{block.items.map((item, k) => <li key={k}><Inline text={item} /></li>)}</ul>)}
              {blocks.length > 1 && <button type="button" className="rcp-more" aria-expanded={fullReport} onClick={() => setFullReport(!fullReport)}>{fullReport ? 'Show less' : 'Read the agent’s full report'}</button>}
            </div>
          )}
          {chapter.tools > 0 && <>
            <button type="button" className={`rcp-disc ${calls ? 'open' : ''}`} aria-expanded={calls} aria-controls={`${id}-calls`} onClick={() => setCalls(!calls)}>
              <Caret /><span>Inspect {plural(chapter.tools, 'tool call')}</span>{chapter.failed > 0 && <i>{num(chapter.failed)} failed, then the run carried on</i>}
            </button>
            {calls && (
              <div className="rcp-calls" id={`${id}-calls`}>
                {chapter.steps.map(index => {
                  const step = bundle.steps[index];
                  return (
                    <div className="rcp-step" key={index}>
                      <button type="button" onClick={() => onSelectStep(index)} title={`Open ${sLabel(index)} in the timeline`}><em>{sLabel(index)}</em><span>{step.title}</span><i>Open in timeline</i></button>
                      {step.tools.length > 0 && <ol>{callRows(step.tools).map((row, k) => <li key={k} className={row.exit !== undefined ? 'err' : row.held ? 'held' : ''}><span>{row.text}</span>{row.exit !== undefined && <b>exit {row.exit}</b>}</li>)}</ol>}
                    </div>
                  );
                })}
              </div>
            )}
          </>}
        </section>}
      </div>
    </article>
  );
}

interface Props { bundle: RunGistBundle; onSelectStep: (step: number) => void; onOpenCompare: (step: number) => void; onOpenShare?: () => void }
export function RecipeView({ bundle, onSelectStep, onOpenCompare, onOpenShare }: Props) {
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
        <ol className="rcp-list">{shown.map(chapter => <li key={chapter.number}><ChapterCard bundle={bundle} chapter={chapter} promptOnly={brief} onSelectStep={onSelectStep} onOpenCompare={onOpenCompare} /></li>)}</ol>
        <footer className="rcp-end">
          <p>That is the whole build: {plural(facts.steps, 'step')}{facts.commits ? `, ${plural(facts.commits, 'commit')}` : ''}, by {facts.agents.join(' and ')}. Every step is sealed in a SHA-256 chain you can recompute in your browser.</p>
          <div className="rcp-acts">
            <button type="button" className="btn solid" onClick={() => onSelectStep(0)}>Replay it step by step</button>
            {onOpenShare && <button type="button" className="btn" onClick={onOpenShare}>Share this build</button>}
          </div>
        </footer>
      </div>
    </main>
  );
}
