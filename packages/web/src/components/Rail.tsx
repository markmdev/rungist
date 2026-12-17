import { Fragment } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { clipWords, plural, sLabel } from '../lib/format.js';
import { agentName, assetUrl, failed } from '../lib/model.js';
import type { ReelCall } from '../lib/model.js';
import { scrollIntoBox } from '../lib/scroll.js';
import { AgentCard } from './AgentCard.js';

interface Props { bundle: RunGistBundle; calls: ReelCall[]; step: number; narrow: boolean; onStep: (step: number) => void; onCopy: (text: string, toast: string) => void }
const follow = (chapter: HTMLButtonElement | null): void => { if (chapter) scrollIntoBox(chapter, chapter.parentElement, { top: 40, left: 60 }); };
export function Rail({ bundle, calls, step, narrow, onStep, onCopy }: Props) {
  const prompts = bundle.steps.filter(s => s.prompt !== undefined).length;
  let promptNo = 0;
  return (
    <aside className="rail">
      <div className="rail-h"><b>Evolution</b><span className="mono">{plural(prompts, 'prompt')} · {plural(bundle.steps.length, 'step')}</span></div>
      <div className="chaps">
        {bundle.steps.map((s, i) => {
          const session = bundle.sessions[s.session], newSession = i > 0 && bundle.steps[i - 1].session !== s.session;
          const header = s.prompt !== undefined ? `Prompt ${++promptNo}${newSession || i === 0 && bundle.sessions.length > 1 ? ` · ${agentName(session.agent)}` : ''}` : newSession ? `Session ${s.session + 1} · ${agentName(session.agent)}` : undefined;
          const tests = s.checkpoint?.tests?.status, mine = calls.filter(c => c.step === i).slice(0, 16);
          return (
            <Fragment key={i}>
              {header && <div className="grp">{header}</div>}
              <button className={`chap ${i === step ? 'on' : ''}`} ref={i === step ? follow : undefined} aria-current={i === step ? 'step' : undefined} onClick={() => onStep(i)}>
                <div className="thumb">
                  {s.checkpoint?.asset ? <img src={assetUrl(s.checkpoint.asset)} alt="" /> : <div className="pulse">{mine.map((c, k) => <i key={k} className={failed(c.call) ? 'e' : ''} style={{ height: `${c.height}%` }} />)}</div>}
                  <span className="sn">{sLabel(i)}</span>
                </div>
                <div>
                  <h4 title={s.title}>{clipWords(s.title, narrow ? 48 : 64)}</h4>
                  <div className="meta"><span>{plural(s.tools.length, 'tool')}</span>{tests && <><i className={`dot ${tests}`} /><span>{tests}</span></>}<span className="badge" title={`Requested model for session ${s.session + 1}`}>{session.requestedModel}</span></div>
                </div>
              </button>
            </Fragment>
          );
        })}
      </div>
      <AgentCard startOpen={!narrow} onCopy={onCopy} />
    </aside>
  );
}
