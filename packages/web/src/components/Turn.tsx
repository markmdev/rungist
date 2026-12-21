import { useState } from 'react';
import type { ReactNode } from 'react';
import type { RunGistBundle } from '@rungist/core';
import type { Compaction } from '../lib/compaction.js';
import { clipWords } from '../lib/format.js';
import { agentName } from '../lib/model.js';
import { Inline, Prose } from './Code.js';
import { CompactionRail } from './Compaction.js';

export const NOTHING_RECORDED = 'No reply or tool calls recorded in this turn';

export function agentBadge(bundle: RunGistBundle, session: number): string {
  const from = bundle.sessions[session];
  if (!from) return '';
  return from.requestedModel && from.requestedModel !== 'unknown' ? `${agentName(from.agent)} · ${from.requestedModel}` : agentName(from.agent);
}
export function promptPreview(text: string, max: number, lines: number): string {
  const head = text.split('\n').slice(0, lines).join('\n').trimEnd(), clipped = clipWords(head, max);
  return clipped === text ? text : clipped.endsWith('…') ? clipped : `${clipped}…`;
}
export const promptLabel = (nth: number, total: number): string => total > 1 ? `Prompt ${nth} of ${total}` : 'Prompt';

export const Who = ({ label, edited = false }: { label: string; edited?: boolean }) => <span className="who"><b>Human</b><span>{label}</span>{edited && <em>edited by the publisher</em>}</span>;

interface HumanProps { label: string; text: string; edited?: boolean; max: number; lines: number; children?: ReactNode }
export function HumanTurn({ label, text, edited = false, max, lines, children }: HumanProps) {
  const [open, setOpen] = useState(false), short = promptPreview(text, max, lines), long = short !== text;
  return (
    <div className="turn turn-you">
      <section className={`bubble ${open ? 'open' : ''}`} aria-label="Human prompt">
        <Who label={label} edited={edited} />
        <div className="bubble-text"><Prose text={open ? text : short} /></div>
        {(long || children) && <div className="bubble-acts">
          {long && <button type="button" className="bubble-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show full prompt'}</button>}
          {children}
        </div>}
      </section>
    </div>
  );
}
export function HumanGap({ note }: { note: string }) {
  return <div className="turn turn-you"><section className="bubble gap" aria-label="Human prompt"><Who label="Prompt" /><p className="bubble-text">{note}</p></section></div>;
}

export const Leds = () => <span className="leds" aria-hidden="true"><i /><i /><i /></span>;

interface AgentProps { badge: string; tag?: ReactNode; work: Compaction; variant: 'stage' | 'recipe'; titleId?: string; details?: ReactNode; children?: ReactNode }
export function AgentTurn({ badge, tag, work, variant, titleId, details, children }: AgentProps) {
  return (
    <div className="turn turn-agent">
      <section className={`agent-card ${work.empty ? 'quiet' : ''}`} aria-label="Agent reply">
        <p className="who"><Leds /><b>Agent</b>{badge && <span>{badge}</span>}{tag}</p>
        {work.empty ? <p className="agent-none">{NOTHING_RECORDED}</p> : <CompactionRail work={work} variant={variant}>{details}</CompactionRail>}
        {work.lead && <p className="agent-lead" id={titleId}><Inline text={work.lead} /></p>}
        {children}
      </section>
    </div>
  );
}
