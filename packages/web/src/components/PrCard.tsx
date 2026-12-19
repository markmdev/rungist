import { Suspense, use, useState } from 'react';
import { buildPrReceipt, formatPrReceipt, parsePullRequestUrl, PR_RECEIPT_WORKFLOW_PATH, prReceiptWorkflow, pullRequestLine, pullRequestName, receiptRows } from '@rungist/core';
import type { PrReceipt, PullRequestMatch, RunGistBundle } from '@rungist/core';
import { plural } from '../lib/format.js';
import { lookupPullRequest } from '../lib/pullrequest.js';
import type { PullRequestLookup } from '../lib/pullrequest.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { Cross } from './icons.js';
import { Mark, petalsOf } from './Rosette.js';

const SHOWN = 8;
interface Props { bundle: RunGistBundle; id: string | undefined; github: { verified: number; total: number } | undefined; onCopy: (text: string, done: string) => void; onClose: () => void }
function ReceiptView({ pending, raw }: { pending: Promise<PrReceipt>; raw: boolean }) {
  const receipt = use(pending);
  if (raw) return <pre className="rcpt md">{formatPrReceipt(receipt)}</pre>;
  return (
    <div className={`rcpt ${receipt.seal.ok ? '' : 'void'}`}>
      <h4><Mark size={18} petals={petalsOf(receipt.seal.rootHash)} />RunGist receipt · {receipt.seal.ok ? 'Unaltered' : 'VOID'}</h4>
      <p><b>{receipt.title}</b> · {plural(receipt.facts.steps, 'step')} · {receipt.agents.join(', ')}</p>
      <dl>{receiptRows(receipt).map(row => <div key={row.check}><dt>{row.check}</dt><dd>{row.result}{row.code && <code>{row.code}</code>}</dd></div>)}</dl>
      {receipt.url ? <a href={receipt.url}>Replay Agent Run</a> : <small>Publish this run to add its replay link.</small>}
    </div>
  );
}

export function PrCard({ bundle, id, github, onCopy, onClose }: Props) {
  const build = (pullRequest?: PullRequestMatch) => buildPrReceipt(bundle, { ...(id ? { url: `${location.origin}/t/${id}` } : {}), ...(github ? { github } : {}), ...(pullRequest ? { pullRequest } : {}) });
  const [link, setLink] = useState(''), [lookup, setLookup] = useState<PullRequestLookup | 'running'>(), [pending, setPending] = useState(() => build()), [raw, setRaw] = useState(false);
  const match: PullRequestMatch | undefined = lookup && lookup !== 'running' && lookup.status === 'matched' ? lookup.match : undefined;
  const pr = parsePullRequestUrl(link);
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') onClose(); });
  const edit = (value: string) => {
    setLink(value);
    setLookup(undefined);
    if (match) setPending(build());
  };
  const verify = async () => {
    if (!pr) return;
    setLookup('running');
    const found = await lookupPullRequest(bundle, pr);
    setLookup(found);
    setPending(build(found.status === 'matched' ? found.match : undefined));
  };
  const failure = !lookup || lookup === 'running' || lookup.status === 'matched' ? undefined
    : lookup.status === 'missing' ? 'GitHub has no public pull request at that address.'
    : lookup.status === 'rate-limited' ? `GitHub’s anonymous limit (60 lookups an hour per network) ran out${lookup.resetAt ? ` and resets at ${new Date(lookup.resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}. Nothing was checked.`
    : 'GitHub could not be reached. Nothing was checked.';
  return (
    <div className="scrim" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pr-title">
        <div className="modal-h"><h3 id="pr-title">PR Card</h3><button className="x" aria-label="Close" onClick={onClose}><Cross /></button></div>
        <div className="modal-b">
          <p>A receipt a reviewer can check. Paste it into a pull request, or let the workflow post it for you.</p>
          <label className="field"><span>Pull request · optional</span>
            <span className="inline"><input value={link} placeholder="https://github.com/owner/repo/pull/12" spellCheck={false} onChange={e => edit(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void verify(); }} />
              <button className="btn" disabled={!pr || lookup === 'running'} onClick={() => void verify()}>{lookup === 'running' ? 'Asking GitHub…' : 'Verify on GitHub'}</button></span>
          </label>
          {link.trim() && !pr && <p className="fine">Use the pull request’s full address on github.com.</p>}
          {failure && <p className="alert" role="alert">{failure}</p>}
          {match && (
            <div className={`prcheck ${match.commits.length && match.matched === match.commits.length ? 'ok' : ''}`} role="status">
              <b>{pullRequestLine(match)}</b>
              <small>Asked api.github.com from this browser. Our server was not involved.</small>
              <ul>
                {match.commits.slice(0, SHOWN).map(commit => <li key={commit.sha} className={commit.step === undefined ? 'off' : 'on'}><code>{commit.sha.slice(0, 7)}</code><span>{commit.subject || '—'}</span><em>{commit.step === undefined ? 'Not in this run' : `Step ${commit.step + 1}`}</em></li>)}
                {match.commits.length > SHOWN && <li className="rest">{plural(match.commits.length - SHOWN, 'more commit')} in the receipt</li>}
              </ul>
            </div>
          )}
          <div className="rcpt-h"><span>Receipt{match ? ` for ${pullRequestName(match.pr)}` : ''}</span><button onClick={() => setRaw(!raw)}>{raw ? 'Show preview' : 'Show Markdown'}</button></div>
          <Suspense fallback={<div className="rcpt">Sealing…</div>}><ReceiptView pending={pending} raw={raw} /></Suspense>
          <div className="modal-f">
            <button className="btn" onClick={() => onCopy(prReceiptWorkflow(location.origin), `Workflow copied. Save it as ${PR_RECEIPT_WORKFLOW_PATH}`)}>Copy GitHub Action YAML</button>
            <button className="btn solid" onClick={() => void pending.then(receipt => onCopy(formatPrReceipt(receipt), 'PR Markdown copied'))}>Copy PR Markdown</button>
          </div>
        </div>
      </div>
    </div>
  );
}
