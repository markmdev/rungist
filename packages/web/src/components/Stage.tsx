import { useState } from 'react';
import type { RunGistBundle, RunStep } from '@rungist/core';
import { clipWords, dur, num, plural, sLabel, share, short } from '../lib/format.js';
import { agentName, assetUrl, commandOf, failed, inputTokens, priorShot, promptOwner, recovered, runMs, safeRepoUrl, sourceLabel, stepMs, sumUsage } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import type { Player, Snapshot } from '../lib/player.js';
import { scrollIntoBox } from '../lib/scroll.js';
import { Diff, Inline, Prose } from './Code.js';
import { Compare } from './Compare.js';
import { Split } from './icons.js';
import { NexusCard } from './Nexus.js';
import { Transport } from './Reel.js';

export type Mode = 'evolution' | 'waterfall' | 'telemetry';
const modes: [Mode, string][] = [['evolution', 'Evolution'], ['waterfall', 'Tool Waterfall'], ['telemetry', 'Telemetry']];
const glyph: Record<string, string> = { shell: '›', file: '✎', search: '⌕', web: '↗', image: '◩', mcp: '◇', other: '·' };
const capturedBy = { agent: 'captured by the agent', 'rungist-checkpoint': 'rungist checkpoint', backfill: 'rendered later from the commit' } as const;

function Prompt({ bundle, step }: { bundle: RunGistBundle; step: number }) {
  const [open, setOpen] = useState(false);
  const owner = promptOwner(bundle.steps, step), total = bundle.steps.filter(s => s.prompt !== undefined).length;
  if (owner < 0) return <div className="prompt"><div className="eyebrow"><span>Prompt</span></div><p className="none">No prompt is recorded before this step.</p></div>;
  const source = bundle.steps[owner], text = source.prompt ?? '', nth = bundle.steps.slice(0, owner + 1).filter(s => s.prompt !== undefined).length;
  const first = text.split('\n').find(line => line.trim()) ?? '';
  return (
    <div className={`prompt ${open ? 'open' : ''}`}>
      <div className="eyebrow">
        <span>Prompt {nth} of {total}{owner === step ? '' : ` · still steering since ${sLabel(owner)}`}</span>
        {source.promptEdited && <span className="edited">edited by the publisher</span>}
        {text.length > first.length + 1 || first.length > 180 ? <button onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${num(text.length)} characters`}</button> : null}
      </div>
      <p>{open ? text : <Inline text={first} />}</p>
    </div>
  );
}

function Chips({ bundle, step }: { bundle: RunGistBundle; step: RunStep }) {
  const repo = safeRepoUrl(bundle.sessions[step.session]?.repo?.url), tests = step.checkpoint?.tests;
  const sha = step.commit?.sha.slice(0, 7);
  return <>
    {sha && (repo ? <a className="chip" href={`${repo.replace(/\.git$/, '')}/commit/${step.commit!.sha}`} target="_blank" rel="noopener noreferrer">commit {sha}</a> : <span className="chip">commit {sha}</span>)}
    {tests && <span className={`chip ${tests.status}`} title={tests.summary}>{tests.summary.trim() ? clipWords(tests.summary.trim(), 48) : `tests ${tests.status}`}</span>}
  </>;
}

function Evolution({ bundle, index, compare, onCompare }: { bundle: RunGistBundle; index: number; compare: boolean; onCompare: (on: boolean) => void }) {
  const step = bundle.steps[index], shot = step.checkpoint?.asset;
  const [picked, setPicked] = useState({ step: index, file: 0 });
  const pick = picked.step === index ? picked.file : 0, setPick = (file: number) => setPicked({ step: index, file });
  if (shot) {
    const meta = bundle.assets.find(a => a.sha256 === shot), ratio = Math.min(2.4, Math.max(1.25, meta ? meta.width / meta.height : 1.6));
    const before = priorShot(bundle.steps, index), caption = step.checkpoint?.caption?.trim() || step.title;
    return <>
      <div className="shot">
        {compare && before >= 0
          ? <Compare ratio={ratio} before={{ step: before, src: assetUrl(bundle.steps[before].checkpoint!.asset!) }} after={{ step: index, src: assetUrl(shot), alt: caption }} />
          : <div className="frame" style={{ '--ar': ratio }}><img key={shot} src={assetUrl(shot)} alt={caption} /></div>}
      </div>
      <div className="cap">
        <span className="txt" title={caption}>{caption}</span>
        <span className="chip">{capturedBy[step.checkpoint!.capturedBy]}</span>
        <Chips bundle={bundle} step={step} />
        {before >= 0 && <button className="hold" aria-pressed={compare} onClick={() => onCompare(!compare)}><Split />{compare ? 'Hide compare' : `Compare with ${sLabel(before)}`}</button>}
      </div>
    </>;
  }
  const files = step.changes?.files ?? [], withDiff = files.filter(f => f.diff), shown = withDiff[Math.min(pick, withDiff.length - 1)];
  if (shown) return <>
    <div className="codeview">
      <div className="cv-side">
        <h5>Changed in {sLabel(index)} · {plural(files.length, 'file')}</h5>
        {files.map(f => {
          const at = withDiff.indexOf(f), mark = <em className={`st ${f.status[0]}`}>{f.status === 'added' ? '+' : f.status === 'deleted' ? '−' : '~'}</em>;
          const body = <>{mark}<span><bdi>{f.path}</bdi></span>{f.additions > 0 && <i>+{f.additions}</i>}</>;
          return at >= 0 ? <button key={f.path} className={`frow ${f === shown ? 'on' : ''}`} title={f.path} onClick={() => setPick(at)}>{body}</button> : <div key={f.path} className="frow" title={`${f.path} · diff not included`}>{body}</div>;
        })}
      </div>
      <Diff diff={shown.diff!} />
    </div>
    <div className="cap"><span className="txt">No screenshot at this step. Showing what changed: <span className="mono">{shown.path}</span></span><span className="chip" title={sourceLabel[step.changes!.source]}>source · {step.changes!.source}</span><Chips bundle={bundle} step={step} /></div>
  </>;
  const said = step.messages.find(m => m.trim()) ?? step.checkpoint?.caption ?? step.commit?.message ?? step.prompt;
  return <>
    <div className="codeview solo"><div className="story">
      {said && <p><Prose text={clipWords(said, 700)} /></p>}
      <ol>{step.tools.slice(0, 12).map((call, k) => <li key={k} className={failed(call) ? 'err' : ''}><i>{k + 1}</i><span>{commandOf(call)}</span></li>)}</ol>
    </div></div>
    <div className="cap"><span className="txt">No screenshot and no recorded diff at this step. {step.tools.length ? 'Showing its tool calls.' : 'Showing what the log holds.'}</span><Chips bundle={bundle} step={step} /></div>
  </>;
}

const followCall = (row: HTMLButtonElement | null): void => { if (row) scrollIntoBox(row, row.parentElement?.parentElement, { top: 80, left: 0 }, 30); };
function Waterfall({ step, index, call }: { step: RunStep; index: number; call: number }) {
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

function Telemetry({ bundle, index, onStep }: { bundle: RunGistBundle; index: number; onStep: (step: number) => void }) {
  const run = sumUsage(bundle.sessions.map(s => s.usage)), here = bundle.steps[index].usage, fails = recovered(bundle);
  const max = Math.max(1, ...bundle.steps.map(s => inputTokens(s.usage) + s.usage.outputTokens)), h = (n: number) => `${n / max * 100}%`;
  return (
    <div className="tele">
      <NexusCard bundle={bundle} />
      <div className="tiles">
        <div className="tile"><small>Fresh input</small><b>{short(run.freshInputTokens)}</b><span>{sLabel(index)} · {short(here.freshInputTokens)}</span></div>
        <div className="tile"><small>Cache read</small><b>{short(run.cacheReadTokens)}</b><span>{share(run.cacheReadTokens, inputTokens(run))} cached</span></div>
        <div className="tile"><small>Output</small><b>{short(run.outputTokens)}</b><span>{sLabel(index)} · {short(here.outputTokens)}</span></div>
        <div className="tile"><small>Model calls</small><b>{num(run.calls)}</b><span>{dur(runMs(bundle))} in {plural(bundle.sessions.length, 'session')}</span></div>
      </div>
      <div className={`chart ${bundle.steps.length > 24 ? 'dense' : ''}`}>
        <div className="chart-h"><span><b>Tokens per step</b> · whole run {short(inputTokens(run) + run.outputTokens)}</span><span><span className="key"><i className="fr" />fresh input</span><span className="key"><i className="ca" />cache read</span><span className="key"><i className="ou" />output</span></span></div>
        <div className="cols">{bundle.steps.map((s, k) => <div key={k} className={`col ${k === index ? 'on' : ''}`} title={`${sLabel(k)} · ${short(s.usage.freshInputTokens)} fresh · ${short(s.usage.cacheReadTokens)} cached · ${short(s.usage.outputTokens)} out`}><i className="ou" style={{ height: h(s.usage.outputTokens) }} /><i className="fr" style={{ height: h(s.usage.freshInputTokens) }} /><i className="ca" style={{ height: h(s.usage.cacheReadTokens) }} /></div>)}</div>
        <div className="col-l">{bundle.steps.map((_, k) => <span key={k} className={k === index ? 'on' : ''}>{sLabel(k)}</span>)}</div>
      </div>
      <div className="card">
        <div className="chart-h"><span><b>Sessions</b> · as each log recorded them</span></div>
        {bundle.sessions.map((s, k) => (
          <div className="srow" key={k}>
            <i>{k + 1}</i>
            <span><b>{agentName(s.agent)}</b> · {s.provider}</span>
            <span className="mono wide" title="The model the session asked for">{s.requestedModel}{s.backends !== undefined ? ` · ${plural(s.backends, 'backend')}` : ''}</span>
            <span className="mono wide">{s.repo ? `from ${s.repo.startCommit.slice(0, 7)}` : 'no repo recorded'}</span>
            <span className="r">{dur(Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt)))}</span>
          </div>
        ))}
        <p className="note">“Requested model” is what the log says was asked for. Which model answered each call is not in the log, so it is not shown.</p>
      </div>
      <div className="card">
        <div className="chart-h"><span><b>Commands that failed, then the run carried on</b> · {num(fails.length)} with a non-zero exit</span></div>
        {fails.length ? <ul className="fails">{fails.slice(0, 40).map(({ step, call }, k) => <li key={k}><button onClick={() => onStep(step)}><em>{sLabel(step)}</em><span title={commandOf(call)}>{commandOf(call)}</span><b>exit {call.exitCode}</b></button></li>)}</ul> : <p className="note">No command in this run recorded a non-zero exit code.</p>}
      </div>
    </div>
  );
}

interface Props { bundle: RunGistBundle; calls: ReelCall[]; metric: 'time' | 'output' | 'none'; player: Player; now: Snapshot; mode: Mode; onMode: (mode: Mode) => void; compare: boolean; onCompare: (on: boolean) => void; banner?: React.ReactNode }
export function Stage({ bundle, calls, metric, player, now, mode, onMode, compare, onCompare, banner }: Props) {
  const step = bundle.steps[now.step];
  return (
    <section className="stage">
      {banner}
      <Prompt bundle={bundle} step={now.step} />
      <div className="view">
        <div className="view-h">
          <h2 title={step.title}><em>{sLabel(now.step)}</em>{clipWords(step.title, 88)}</h2>
          <div className="seg" role="tablist" aria-label="View">{modes.map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} onClick={() => onMode(id)}>{label}</button>)}</div>
        </div>
        <div className="canvas">
          {mode === 'evolution' && <Evolution bundle={bundle} index={now.step} compare={compare} onCompare={onCompare} />}
          {mode === 'waterfall' && <Waterfall step={step} index={now.step} call={now.call} />}
          {mode === 'telemetry' && <Telemetry bundle={bundle} index={now.step} onStep={i => { player.pause(); player.goto(i); }} />}
        </div>
      </div>
      <Transport bundle={bundle} calls={calls} metric={metric} player={player} now={now} />
    </section>
  );
}
