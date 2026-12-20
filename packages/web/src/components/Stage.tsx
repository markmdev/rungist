import { useState } from 'react';
import type { RunGistBundle, RunStep } from '@rungist/core';
import { clipWords, dur, num, plural, sLabel, share, short } from '../lib/format.js';
import { agentName, assetUrl, clipUrl, commandOf, failed, inputTokens, priorShot, promptForStep, measuredUsage, unpublishedPromptNote, recovered, resultOf, runMs, safeRepoUrl, stepMs, unreportedUsage } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import type { Player, Snapshot } from '../lib/player.js';
import { scrollIntoBox } from '../lib/scroll.js';
import { Inline, Prose } from './Code.js';
import { compaction } from '../lib/compaction.js';
import { Clip } from './Clip.js';
import { Compare } from './Compare.js';
import { CompactionRail } from './Compaction.js';
import { Split } from './icons.js';
import { NexusCard } from './Nexus.js';
import { Transport } from './Reel.js';

const glyph: Record<string, string> = { shell: '›', file: '✎', search: '⌕', web: '↗', image: '◩', mcp: '◇', other: '·' };
const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'rungist checkpoint', backfill: 'rendered later from the commit' } as const;

function Prompt({ bundle, step, nexus, onTelemetry }: { bundle: RunGistBundle; step: number; nexus: string | undefined; onTelemetry: () => void }) {
  const [open, setOpen] = useState(false);
  const found = promptForStep(bundle.steps, step), total = bundle.steps.filter(s => s.prompt?.trim()).length;
  const chip = nexus && <button className="nx-chip" title="Open telemetry for this run’s Fireworks Nexus sessions" onClick={onTelemetry}>{nexus}</button>;
  if (found.kind !== 'own') {
    const atStart = found.step === step;
    const note = found.kind === 'unpublished' ? unpublishedPromptNote(found.newSession, atStart)
      : found.newSession ? `${atStart ? 'A new session starts here. ' : ''}No prompt was recorded for this session.` : 'No prompt is recorded before this step.';
    return <div className="prompt"><div className="eyebrow"><span>Prompt</span>{chip}</div><p className="none">{note}</p></div>;
  }
  const owner = found.step, source = bundle.steps[owner], text = source.prompt ?? '', nth = bundle.steps.slice(0, owner + 1).filter(s => s.prompt?.trim()).length;
  const first = text.split('\n').find(line => line.trim()) ?? '';
  return (
    <div className={`prompt ${open ? 'open' : ''}`}>
      <div className="eyebrow">
        <span>Prompt{total > 1 ? ` ${nth} of ${total}` : ''}{source.promptEdited ? ' · edited by the publisher' : ''}</span>
        {text.length > first.length + 1 || first.length > 180 ? <button onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button> : null}
        {chip}
      </div>
      <p>{open ? text : <Inline text={first} />}</p>
    </div>
  );
}

function Visual({ bundle, id, index, compare }: { bundle: RunGistBundle; id: string | undefined; index: number; compare: boolean }) {
  const step = bundle.steps[index], shot = step.checkpoint?.asset, video = step.checkpoint?.video;
  if (shot) {
    const meta = bundle.assets.find(a => a.sha256 === shot), ratio = Math.min(2.4, Math.max(1.25, meta ? meta.width / meta.height : 1.6));
    const before = priorShot(bundle.steps, index), caption = step.checkpoint?.caption?.trim() || step.title, clip = video && bundle.assets.find(a => a.sha256 === video);
    return (
      <div className="shot" style={{ '--ar': ratio }}>
        <div className="bezel">
          {compare && before >= 0
            ? <Compare ratio={ratio} before={{ step: before, src: assetUrl(bundle.steps[before].checkpoint!.asset!) }} after={{ step: index, src: assetUrl(shot), alt: caption }} />
            : <div className="frame">{clip && id
              ? <Clip key={clip.sha256} src={clipUrl(id, clip.sha256)} poster={assetUrl(shot)} label={caption} durationMs={clip.durationMs} auto />
              : <img key={shot} src={assetUrl(shot)} alt={caption} />}</div>}
          <div className="bezel-chin" aria-hidden="true"><span className="leds"><i /><i /><i /></span><span>{sLabel(index)} · {clip ? 'clip' : 'checkpoint'}</span></div>
        </div>
      </div>
    );
  }
  const said = step.messages.find(m => m.trim()) ?? step.checkpoint?.caption ?? step.commit?.message;
  return (
    <div className="storybox"><div className="story">
      {said && <p><Prose text={clipWords(said, 420)} /></p>}
      {!said && <p className="none">{step.tools.length ? 'The agent worked here without leaving a note. Its actions are folded into the line below.' : 'This step is a prompt with no tool calls.'}</p>}
    </div></div>
  );
}

function Summary({ bundle, index, compare, onCompare, onInspect }: { bundle: RunGistBundle; index: number; compare: boolean; onCompare: (on: boolean) => void; onInspect: () => void }) {
  const step = bundle.steps[index], repo = safeRepoUrl(bundle.sessions[step.session]?.repo?.url), sha = step.commit?.sha.slice(0, 7);
  const before = step.checkpoint?.asset ? priorShot(bundle.steps, index) : -1, tests = step.checkpoint?.tests, work = compaction([step], bundle.assets);
  const facts: React.ReactNode[] = [];
  if (!step.changes && !bundle.sessions[step.session]?.timeSource && stepMs(step) >= 1000) facts.push(dur(stepMs(step)));
  if (sha) facts.push(repo ? <a href={`${repo.replace(/\.git$/, '')}/commit/${step.commit!.sha}`} target="_blank" rel="noopener noreferrer">commit {sha}</a> : `commit ${sha}`);
  if (tests) facts.push(<span className={tests.status} title={tests.summary}>tests {tests.status}</span>);
  if (step.checkpoint?.asset && step.checkpoint.capturedBy !== 'agent') facts.push(step.checkpoint.video && step.checkpoint.capturedBy === 'backfill' ? 'clip encoded later from the commit' : `${step.checkpoint.video ? 'clip' : 'screenshot'} ${capturedBy[step.checkpoint.capturedBy]}`);
  return (
    <div className="sum">
      <CompactionRail key={index} work={work} variant="stage" />
      <div className="sum-t">
        <h2 title={step.title}><em>{sLabel(index)}</em>{clipWords(step.title, 88)}</h2>
        {facts.length > 0 && <p>{facts.map((fact, k) => <span key={k}>{fact}</span>)}</p>}
      </div>
      <div className="sum-a">
        {before >= 0 && <button className="btn" aria-pressed={compare} onClick={() => onCompare(!compare)}><Split />{compare ? 'Hide compare' : `Compare with ${sLabel(before)}`}</button>}
        <button className="btn" onClick={onInspect}>Inspect Diff &amp; Tools</button>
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
  return (
    <main className="stage">
      <div className="focus">
        <Prompt bundle={bundle} step={now.step} nexus={nexus} onTelemetry={onTelemetry} />
        <Visual bundle={bundle} id={id} index={now.step} compare={compare} />
        <Summary bundle={bundle} index={now.step} compare={compare} onCompare={onCompare} onInspect={onInspect} />
      </div>
      <Transport bundle={bundle} calls={calls} player={player} now={now} />
    </main>
  );
}
