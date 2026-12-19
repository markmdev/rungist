import type { RunGistBundle } from '@rungist/core';
import { num, plural, short } from '../lib/format.js';
import { agentName, nexusFacts, percent } from '../lib/model.js';

type Amount = number | null;
const shown = (value: Amount, format: (n: number) => string = num): string => value === null ? '—' : format(value);
function Split({ cached, fresh }: { cached: Amount; fresh: Amount }) {
  return (
    <span className="nx-bar" aria-hidden="true">
      {!!cached && <i className="ca" style={{ flexGrow: cached }} />}
      {!!fresh && <i className="fr" style={{ flexGrow: fresh }} />}
    </span>
  );
}

export function NexusCard({ bundle }: { bundle: RunGistBundle }) {
  const nexus = nexusFacts(bundle);
  if (!nexus) return null;
  const providers = [...new Set(nexus.perSession.map(s => s.provider))];
  return (
    <section className="nx" aria-labelledby="nx-title">
      <header className="nx-h">
        <h3 id="nx-title"><i className="nx-mark" />Built on Fireworks Nexus</h3>
        <span className="mono" title="Provider and requested model, as the session logs record them">{providers.join(', ')} · {nexus.requestedModels.join(', ') || 'model not recorded'}</span>
      </header>
      <div className="nx-top">
        <p className="nx-pct"><b>{percent(nexus.cacheReadPercent) ?? '—'}</b><span>of input tokens were cache reads</span></p>
        <div className="nx-split">
          <Split cached={nexus.cacheReadTokens} fresh={nexus.freshInputTokens} />
          <p className="mono"><span><i className="ca" />{shown(nexus.cacheReadTokens)} cache read</span><span><i className="fr" />{shown(nexus.freshInputTokens)} fresh input</span></p>
        </div>
      </div>
      <dl className="nx-facts">
        <div><dt>Nexus sessions</dt><dd>{num(nexus.sessionCount)}{nexus.totalSessions > nexus.sessionCount && <small> of {num(nexus.totalSessions)}</small>}</dd></div>
        <div><dt>Model calls</dt><dd>{shown(nexus.calls)}</dd></div>
        <div><dt>Tool calls</dt><dd>{num(nexus.toolCalls)}</dd></div>
        <div><dt>Output tokens</dt><dd>{shown(nexus.outputTokens)}</dd></div>
      </dl>
      <h4>Per session</h4>
      {nexus.perSession.map(s => (
        <div className="nx-s" key={s.index}>
          <i>{s.index + 1}</i>
          <span className="who"><b>{agentName(bundle.sessions[s.index].agent)}</b> · {s.requestedModel}</span>
          <Split cached={s.cacheReadTokens} fresh={s.freshInputTokens} />
          <b className="pct">{percent(s.cacheReadPercent) ?? '—'}</b>
          <span className="mono nums"><span>{s.calls === null ? 'model calls not recorded' : plural(s.calls, 'model call')}</span><span>{plural(s.toolCalls, 'tool call')}</span><span>{shown(s.freshInputTokens, short)} fresh input</span><span>{shown(s.cacheReadTokens, short)} cache read</span><span>{shown(s.outputTokens, short)} output</span></span>
        </div>
      ))}
      {nexus.reportedModels.length > 0 && <p className="note">Model the responses reported: <span className="mono">{nexus.reportedModels.join(', ')}</span>.</p>}
      {nexus.routedModels.length > 0
        ? <p className="note">Backend the log recorded for routed calls: <span className="mono">{nexus.routedModels.join(', ')}</span>. No per-call split or savings figure is shown.</p>
        : <p className="note">These logs do not record which downstream model answered each call, so no routing split or savings figure is shown.</p>}
    </section>
  );
}
