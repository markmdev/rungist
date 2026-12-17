import type { RunGistBundle, Usage } from '@rungist/core';
import { num, plural, short } from '../lib/format.js';
import { agentName, cachedShare, nexusFacts } from '../lib/model.js';

function Split({ usage }: { usage: Usage }) {
  return (
    <span className="nx-bar" aria-hidden="true">
      {usage.cacheReadTokens > 0 && <i className="ca" style={{ flexGrow: usage.cacheReadTokens }} />}
      {usage.freshInputTokens > 0 && <i className="fr" style={{ flexGrow: usage.freshInputTokens }} />}
    </span>
  );
}

export function NexusCard({ bundle }: { bundle: RunGistBundle }) {
  const nexus = nexusFacts(bundle);
  if (!nexus) return null;
  const { usage, sessions } = nexus;
  return (
    <section className="nx" aria-labelledby="nx-title">
      <header className="nx-h">
        <h3 id="nx-title"><i className="nx-mark" />Built on Fireworks Nexus</h3>
        <span className="mono" title="Provider and requested model, as the session logs record them">{nexus.providers.join(', ')} · {nexus.models.join(', ')}</span>
      </header>
      <div className="nx-top">
        <p className="nx-pct"><b>{cachedShare(usage) ?? '—'}</b><span>of input tokens were cache reads</span></p>
        <div className="nx-split">
          <Split usage={usage} />
          <p className="mono"><span><i className="ca" />{num(usage.cacheReadTokens)} cache read</span><span><i className="fr" />{num(usage.freshInputTokens)} fresh input</span></p>
        </div>
      </div>
      <dl className="nx-facts">
        <div><dt>Nexus sessions</dt><dd>{num(sessions.length)}{nexus.of > sessions.length && <small> of {num(nexus.of)}</small>}</dd></div>
        <div><dt>Model calls</dt><dd>{num(usage.calls)}</dd></div>
        <div><dt>Tool calls</dt><dd>{num(nexus.tools)}</dd></div>
        <div><dt>Output tokens</dt><dd>{num(usage.outputTokens)}</dd></div>
      </dl>
      <h4>Per session</h4>
      {sessions.map(({ index, session, tools }) => (
        <div className="nx-s" key={index}>
          <i>{index + 1}</i>
          <span className="who"><b>{agentName(session.agent)}</b> · {session.requestedModel}</span>
          <Split usage={session.usage} />
          <b className="pct">{cachedShare(session.usage) ?? '—'}</b>
          <span className="mono nums"><span>{plural(session.usage.calls, 'model call')}</span><span>{plural(tools, 'tool call')}</span><span>{short(session.usage.freshInputTokens)} fresh input</span><span>{short(session.usage.cacheReadTokens)} cache read</span><span>{short(session.usage.outputTokens)} output</span></span>
        </div>
      ))}
      <p className="note">Local Codex logs do not record which downstream model answered each call, so no routing split or savings figure is shown.</p>
    </section>
  );
}
