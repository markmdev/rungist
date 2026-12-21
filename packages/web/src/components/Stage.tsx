import { useCallback, useMemo, useState } from 'react';
import type { RunGistBundle, RunStep } from '@rungist/core';
import { dur, num, plural, sLabel, share, short } from '../lib/format.js';
import { agentName, assetUrl, clipUrl, commandOf, comparePair, failed, inputTokens, promptForStep, measuredUsage, unpublishedPromptNote, recovered, resultOf, runMs, safeRepoUrl, shotSteps, stepMs, unreportedUsage } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import type { Player, Snapshot } from '../lib/player.js';
import { scrollIntoBox } from '../lib/scroll.js';
import { compaction } from '../lib/compaction.js';
import { chapters } from '../lib/recipe.js';
import { Clip } from './Clip.js';
import { Compare } from './Compare.js';
import { Split } from './icons.js';
import { NexusCard } from './Nexus.js';
import { Transport } from './Reel.js';
import { AgentTurn, HumanGap, HumanTurn, Leds, NOTHING_RECORDED, Who, agentBadge, promptLabel, promptPreview } from './Turn.js';

const glyph: Record<string, string> = { shell: '›', file: '✎', search: '⌕', web: '↗', image: '◩', mcp: '◇', other: '·' };
const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'rungist checkpoint', backfill: 'rendered later from the commit' } as const;

const captionOf = (step: RunStep): string => step.checkpoint?.caption?.trim() || step.title;
const promptCount = (bundle: RunGistBundle, upTo = bundle.steps.length - 1): number => bundle.steps.slice(0, upTo + 1).filter(s => s.prompt?.trim()).length;

function Human({ bundle, step, roomy }: { bundle: RunGistBundle; step: number; roomy: boolean }) {
  const found = promptForStep(bundle.steps, step);
  if (found.kind !== 'own') {
    const atStart = found.step === step;
    return <HumanGap note={found.kind === 'unpublished' ? unpublishedPromptNote(found.newSession, atStart)
      : found.newSession ? `${atStart ? 'A new session starts here. ' : ''}No prompt was recorded for this session.` : 'No prompt is recorded before this step.'} />;
  }
  const source = bundle.steps[found.step];
  return <HumanTurn key={found.step} label={promptLabel(promptCount(bundle, found.step), promptCount(bundle))} text={source.prompt ?? ''} edited={source.promptEdited === true} max={roomy ? 420 : 170} lines={roomy ? 6 : 2} />;
}

function Visual({ bundle, id, index, compare }: { bundle: RunGistBundle; id: string | undefined; index: number; compare: boolean }) {
  const step = bundle.steps[index], shot = step.checkpoint?.asset, video = step.checkpoint?.video;
  if (!shot) return null;
  const meta = bundle.assets.find(a => a.sha256 === shot), ratio = Math.min(2.4, Math.max(1.25, meta ? meta.width / meta.height : 1.6));
  const pair = compare ? comparePair(bundle.steps, index) : undefined, caption = captionOf(step), clip = video && bundle.assets.find(a => a.sha256 === video);
  return (
    <div className="shot" style={{ '--ar': ratio }}>
      <div className="bezel">
        {pair
          ? <Compare key={index} ratio={ratio} start={pair} shots={shotSteps(bundle.steps).map(at => ({ step: at, src: assetUrl(bundle.steps[at].checkpoint!.asset!), caption: captionOf(bundle.steps[at]) }))} />
          : <div className="frame">{clip && id
            ? <Clip key={clip.sha256} src={clipUrl(id, clip.sha256)} poster={assetUrl(shot)} label={caption} durationMs={clip.durationMs} auto />
            : <img key={shot} src={assetUrl(shot)} alt={caption} />}</div>}
        <div className="bezel-chin" aria-hidden="true"><span className="leds"><i /><i /><i /></span><span>{sLabel(index)} · {clip ? 'clip' : 'checkpoint'}</span></div>
      </div>
    </div>
  );
}

interface ReplyProps { bundle: RunGistBundle; index: number; compare: boolean; onCompare: (on: boolean) => void; nexus: string | undefined; onInspect: () => void; onTelemetry: () => void }
function Reply({ bundle, index, compare, onCompare, nexus, onInspect, onTelemetry }: ReplyProps) {
  const step = bundle.steps[index], session = bundle.sessions[step.session], repo = safeRepoUrl(session?.repo?.url), sha = step.commit?.sha.slice(0, 7);
  const pair = comparePair(bundle.steps, index), work = compaction([step], !session?.timeSource);
  const notes: React.ReactNode[] = [];
  if (sha && repo) notes.push(<a href={`${repo.replace(/\.git$/, '')}/commit/${step.commit!.sha}`} target="_blank" rel="noopener noreferrer">Open commit {sha}</a>);
  if (step.checkpoint?.asset && step.checkpoint.capturedBy !== 'agent') notes.push(step.checkpoint.video && step.checkpoint.capturedBy === 'backfill' ? 'clip encoded later from the commit' : `${step.checkpoint.video ? 'clip' : 'screenshot'} ${capturedBy[step.checkpoint.capturedBy]}`);
  if (nexus) notes.push(<button className="nx-chip" title="Open telemetry for this run’s Fireworks Nexus sessions" onClick={onTelemetry}>{nexus}</button>);
  return (
    <AgentTurn key={index} badge={agentBadge(bundle, step.session)} tag={<em>{sLabel(index)}</em>} work={work} variant="stage">
      {notes.length > 0 && <p className="agent-notes">{notes.map((note, k) => <span key={k}>{note}</span>)}</p>}
      {!work.empty && <div className="agent-acts">
        {pair && <button className="btn" aria-pressed={compare} onClick={() => onCompare(!compare)}><Split />{compare ? 'Hide compare' : `Compare with ${sLabel(pair.before === index ? pair.after : pair.before)}`}</button>}
        <button className="btn" onClick={onInspect}>Inspect Diff &amp; Tools</button>
      </div>}
    </AgentTurn>
  );
}

function Thread({ bundle, index, onStep, children }: { bundle: RunGistBundle; index: number; onStep: (step: number) => void; children: React.ReactNode }) {
  const told = useMemo(() => chapters(bundle).map(chapter => ({ chapter, work: compaction(chapter.steps.map(i => bundle.steps[i]), !bundle.sessions[chapter.session]?.timeSource) })), [bundle]);
  const current = told.findIndex(({ chapter }) => chapter.steps.includes(index)), owner = promptForStep(bundle.steps, index), total = promptCount(bundle);
  // WHY: a chat reads from its newest turn, so each step opens with the thread scrolled to its end.
  const stick = useCallback((el: HTMLDivElement | null) => { if (el) el.scrollTop = el.scrollHeight; }, [index]);
  const mine = owner.kind === 'own' && told[current]?.chapter.steps.includes(owner.step);
  return (
    <div className="thread sheet" ref={stick}>
      <div className="thread-in">
        {told.slice(0, current).map(({ chapter, work }) => {
          const { prompt } = chapter, live = owner.kind === 'own' && prompt?.step === owner.step;
          return (
            <button type="button" className="earlier" key={chapter.number} onClick={() => onStep(chapter.steps[0])} title={`Go to ${sLabel(chapter.steps[0])}`}>
              {prompt && <span className={`turn turn-you ${live ? 'live' : 'past'}`}><span className="bubble">
                <Who label={promptLabel(promptCount(bundle, prompt.step), total)} edited={prompt.edited} />
                <span className="bubble-text">{promptPreview(prompt.text, live ? 420 : 150, live ? 6 : 2)}</span>
              </span></span>}
              <span className="turn turn-agent past"><span className={`agent-card ${work.empty ? 'quiet' : ''}`}>
                <span className="who"><Leds /><b>Agent</b><em>{chapter.steps.length > 1 ? `Steps ${chapter.steps[0] + 1}–${chapter.steps.at(-1)! + 1}` : sLabel(chapter.steps[0])}</em></span>
                {work.empty ? <span className="agent-none">{NOTHING_RECORDED}</span> : <span className="cx-parts">{work.parts.map((part, k) => <span key={k}>{part}</span>)}</span>}
                {work.lead && <span className="agent-lead">{work.lead}</span>}
              </span></span>
            </button>
          );
        })}
        {(mine || owner.kind !== 'own') && <Human bundle={bundle} step={index} roomy />}
        {children}
      </div>
    </div>
  );
}

const followCall = (row: HTMLButtonElement | null): void => { if (row) scrollIntoBox(row, row.parentElement?.parentElement, { top: 80, left: 0 }, 30); };
export function Waterfall({ step, index, call }: { step: RunStep; index: number; call: number }) {
  const [opened, setOpened] = useState<{ step: number; call: number }>();
  const open = opened?.step === index ? opened.call : undefined, setOpen = (k: number | undefined) => setOpened(k === undefined ? undefined : { step: index, call: k });
  const span = Math.max(1, step.tools.reduce((ms, t) => ms + (t.durationMs ?? 0), 0)), timed = step.tools.some(t => t.durationMs !== undefined);
  let offset = 0;
  return (
    <div className="wf">
      <div className="wf-h"><span className="r">#</span><span /><span>Tool call</span><span className="tr">{dur(stepMs(step))} · {timed ? 'recorded tool time' : 'tool time not recorded'}</span><span className="r">Took</span></div>
      {!step.tools.length && <p className="none">{sLabel(index)} has no tool calls. It is a prompt, a message or a checkpoint marker.</p>}
      {step.tools.map((t, k) => {
        const left = offset / span * 100, width = (t.durationMs ?? 0) / span * 100;
        offset += t.durationMs ?? 0;
        return <div key={k} role="presentation">
          <button className={`wr ${failed(t) ? 'err' : ''} ${k === call ? 'now' : k > call ? 'later' : ''}`} ref={k === call && open === undefined ? followCall : undefined} aria-expanded={open === k} onClick={() => setOpen(open === k ? undefined : k)}>
            <span className="i">{k + 1}</span><span>{glyph[t.category]}</span><span className="s" title={commandOf(t)}>{commandOf(t)}</span>
            <span className="tr">{t.durationMs !== undefined && <b style={{ left: `${Math.min(left, 99)}%`, width: `${Math.max(.6, width)}%` }} />}</span>
            <span className="d">{failed(t) ? `exit ${t.exitCode}` : t.durationMs !== undefined ? dur(t.durationMs) : '—'}</span>
          </button>
          {open === k && <div className="io">
            <h6>{t.name} · input{t.truncated ? ' · cut at 4 KB' : ''}</h6><pre>{t.input}</pre>
            <h6>output{t.exitCode !== undefined ? ` · exit ${t.exitCode}` : ''}</h6>
            {t.withheld ? <p className="held">{t.withheld === 'outside-workspace' ? 'Withheld. This call touched a path outside the workspace, so its output never left the publisher’s machine.' : 'Withheld by the publisher.'}</p> : <pre>{t.output?.trim() ? t.output : 'No output recorded.'}</pre>}
          </div>}
        </div>;
      })}
    </div>
  );
}

export function Telemetry({ bundle, index, onStep }: { bundle: RunGistBundle; index: number; onStep: (step: number) => void }) {
  const run = measuredUsage(bundle.sessions), missing = unreportedUsage(bundle.sessions), here = bundle.steps[index].usage, fails = recovered(bundle), unknown = bundle.sessions[bundle.steps[index].session]?.unreportedUsage ?? [];
  const total = (key: keyof typeof run, format: (n: number) => string = short): string => missing.includes(key) ? '—' : format(run[key]);
  // WHY: a log can record its cache reads without the input total, so the count is known while the share is not.
  const cacheKnown = !bundle.sessions.some(s => s.unreportedUsage?.includes('cacheReadTokens')), timed = !bundle.sessions.some(s => s.timeSource);
  const max = Math.max(1, ...bundle.steps.map(s => inputTokens(s.usage) + s.usage.outputTokens)), h = (n: number) => `${n / max * 100}%`;
  // WHY: a zero from a log that left this count out of some records is not a measurement, so the tooltip says it is unknown.
  const lost = bundle.sessions.map(s => unreportedUsage([s]));
  const said = (s: RunStep, key: 'freshInputTokens' | 'cacheReadTokens' | 'outputTokens') => s.usage[key] === 0 && lost[s.session]?.includes(key) ? '—' : short(s.usage[key]);
  return (
    <div className="tele">
      <NexusCard bundle={bundle} />
      <div className="tiles">
        <div className="tile"><small>Fresh input</small><b>{total('freshInputTokens')}</b><span>{sLabel(index)} · {unknown.includes('freshInputTokens') ? '—' : short(here.freshInputTokens)}</span></div>
        <div className="tile"><small>Cache read</small><b>{cacheKnown ? short(bundle.sessions.reduce((n, s) => n + s.usage.cacheReadTokens, 0)) : '—'}</b><span>{!missing.includes('cacheReadTokens') ? `${share(run.cacheReadTokens, inputTokens(run))} cached` : cacheKnown ? 'share unknown: input total not recorded' : 'not recorded by this log'}</span></div>
        <div className="tile"><small>Output</small><b>{total('outputTokens')}</b><span>{sLabel(index)} · {unknown.includes('outputTokens') ? '—' : short(here.outputTokens)}</span></div>
        <div className="tile"><small>Model calls</small><b>{total('calls', num)}</b><span>{timed ? `${dur(runMs(bundle))} in ` : ''}{plural(bundle.sessions.length, 'session')}</span></div>
      </div>
      <div className={`chart ${bundle.steps.length > 24 ? 'dense' : ''}`}>
        <div className="chart-h"><span><b>Tokens per step</b>{missing.length ? '' : ` · whole run ${short(inputTokens(run) + run.outputTokens)}`}</span><span><span className="key"><i className="fr" />fresh input</span><span className="key"><i className="ca" />cache read</span><span className="key"><i className="ou" />output</span></span></div>
        <div className="cols">{bundle.steps.map((s, k) => <div key={k} className={`col ${k === index ? 'on' : ''}`} title={`${sLabel(k)} · ${said(s, 'freshInputTokens')} fresh · ${said(s, 'cacheReadTokens')} cached · ${said(s, 'outputTokens')} out`}><i className="ou" style={{ height: h(s.usage.outputTokens) }} /><i className="fr" style={{ height: h(s.usage.freshInputTokens) }} /><i className="ca" style={{ height: h(s.usage.cacheReadTokens) }} /></div>)}</div>
        <div className="col-l">{bundle.steps.map((_, k) => <span key={k} className={k === index ? 'on' : ''}>{k + 1}</span>)}</div>
      </div>
      <div className="card">
        <div className="chart-h"><span><b>Sessions</b> · as each log recorded them</span></div>
        {bundle.sessions.map((s, k) => (
          <div className="srow" key={k}>
            <i>{k + 1}</i>
            <span><b>{agentName(s.agent)}</b> · {s.provider}</span>
            <span className="mono wide" title="The model the session asked for">{s.requestedModel}{s.backends !== undefined ? ` · ${plural(s.backends, 'backend')}` : ''}{s.routedModels?.length ? ` · backend ${s.routedModels.join(', ')}` : ''}</span>
            <span className="mono wide">{s.repo ? `from ${s.repo.startCommit.slice(0, 7)}` : 'no repo recorded'}</span>
            <span className="r" title={s.timeSource ? 'This log has no reliable clock, so elapsed time is not recorded' : undefined}>{s.timeSource ? '—' : dur(Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt)))}</span>
          </div>
        ))}
        <p className="note">{bundle.sessions.some(s => s.routedModels?.length)
          ? '“Requested model” is what the log says was asked for. A backend name appears only where the log recorded one.'
          : '“Requested model” is what the log says was asked for. Which model answered each call is not in the log, so it is not shown.'}</p>
      </div>
      <div className="card">
        <div className="chart-h"><span><b>Commands that failed, then the run carried on</b> · {num(fails.length)} with a non-zero exit</span></div>
        {fails.length ? <ul className="fails">{fails.slice(0, 40).map(({ step, call }, k) => <li key={k}><button onClick={() => onStep(step)}><em>{sLabel(step)}</em><span title={commandOf(call)}>{commandOf(call)}</span><b>exit {call.exitCode}</b></button></li>)}</ul> : <p className="note">No command in this run recorded a non-zero exit code.</p>}
      </div>
    </div>
  );
}

interface Props { bundle: RunGistBundle; id?: string | undefined; calls: ReelCall[]; player: Player; now: Snapshot; compare: boolean; onCompare: (on: boolean) => void; nexus: string | undefined; onInspect: () => void; onTelemetry: () => void }
export function Stage({ bundle, id, calls, player, now, compare, onCompare, nexus, onInspect, onTelemetry }: Props) {
  const shown = !!bundle.steps[now.step].checkpoint?.asset;
  const reply = <Reply bundle={bundle} index={now.step} compare={compare} onCompare={onCompare} nexus={nexus} onInspect={onInspect} onTelemetry={onTelemetry} />;
  return (
    <main className="stage">
      {shown ? (
        <div className="focus">
          <Human bundle={bundle} step={now.step} roomy={false} />
          <div className="reply">{reply}<Visual bundle={bundle} id={id} index={now.step} compare={compare} /></div>
        </div>
      ) : (
        <div className="focus chat">
          <Thread bundle={bundle} index={now.step} onStep={step => { player.pause(); player.goto(step); }}>{reply}</Thread>
        </div>
      )}
      <Transport bundle={bundle} calls={calls} player={player} now={now} />
    </main>
  );
}
