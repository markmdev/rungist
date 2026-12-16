import { useRef, useState, useSyncExternalStore } from 'react';
import type { DragEvent } from 'react';
import { MAX_BROWSER_SESSION_BYTES } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { publishErrors, publishTrace } from '../lib/api.js';
import type { Published } from '../lib/api.js';
import { num, plural } from '../lib/format.js';
import { Drafting, readSession } from '../lib/importer.js';
import type { LocalSession } from '../lib/importer.js';
import { agentName } from '../lib/model.js';
import { sampleClaude, sampleCodex } from '../lib/samples.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { Counts } from './Drawer.js';
import { Cross, Upload } from './icons.js';

const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
const parseErrors: Record<string, string> = {
  BUNDLE_TOO_LARGE: 'After scrubbing, this run is still over the 1.5 MB publish limit. Use the CLI in your repo: it trims tool output per call and can split sessions.',
  SECRET_DETECTED: 'Something shaped like a key survived scrubbing. Add it under “Also remove” below.',
  INVALID_SCHEMA: 'This file parsed, but the result is not a valid RunGist bundle.',
};

export function Drop({ onSession }: { onSession: (local: LocalSession) => void }) {
  const [over, setOver] = useState(false), [error, setError] = useState<React.ReactNode>(), [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = async (name: string, bytes: Uint8Array) => {
    setBusy(true); setError(undefined);
    try { onSession(await readSession(name, bytes)); }
    catch (cause) { if (!(cause instanceof Error)) throw cause; setError(<>That file is not a Codex or Claude Code session this build can read ({cause.message}).</>); }
    finally { setBusy(false); }
  };
  const take = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BROWSER_SESSION_BYTES) { setError(<>{file.name} is {megabytes(file.size)}. The browser import stops at {megabytes(MAX_BROWSER_SESSION_BYTES)}. Run <code>rungist publish {file.name}</code> in your repo instead: the CLI streams large sessions and attaches git diffs.</>); return; }
    void file.arrayBuffer().then(buffer => load(file.name, new Uint8Array(buffer)));
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]); };
  const sample = (name: string, text: string) => void load(name, new TextEncoder().encode(text));
  return <>
    <div className={`drop ${over ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <Upload size={26} />
      <b>Drop a .jsonl session here</b><span>Codex (including Fireworks Nexus Auto) and Claude Code. Up to {megabytes(MAX_BROWSER_SESSION_BYTES)}.</span>
      <div className="row">
        <button className="btn solid" disabled={busy} onClick={() => input.current?.click()}>Choose file</button>
        <button className="btn" disabled={busy} onClick={() => sample('sample-codex-pricing-page.jsonl', sampleCodex())}>Try a Codex sample</button>
        <button className="btn" disabled={busy} onClick={() => sample('sample-claude-retry-fix.jsonl', sampleClaude())}>Try a Claude Code sample</button>
      </div>
      <input ref={input} type="file" accept=".jsonl,.json,.txt" hidden onChange={e => { take(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="netline"><i />Parsed and scrubbed in this tab. 0 network requests until you press Publish.</div>
  </>;
}

interface ReviewProps { local: LocalSession; onReset: () => void; onPreview: (bundle: RunGistBundle) => void; onPublished: (trace: Published) => void }
function Review({ local, onReset, onPreview, onPublished }: ReviewProps) {
  const [drafting] = useState(() => new Drafting(local));
  const { title, summary, literals, prompt, basePrompt, result } = useSyncExternalStore(drafting.subscribe, drafting.snapshot);
  const [sending, setSending] = useState(false), [failure, setFailure] = useState<string>();
  const bundle = result?.ok ? result.bundle : undefined, session = local.parsed.session;
  const shownPrompt = prompt ?? (result?.ok && result.promptStep >= 0 ? result.bundle.steps[result.promptStep].prompt ?? '' : '');
  const edited = prompt !== undefined && prompt !== basePrompt;
  const publish = async () => {
    if (!bundle) return;
    setSending(true); setFailure(undefined);
    const sent = await publishTrace(bundle).catch((error: unknown) => { if (error instanceof TypeError) return { ok: false as const, status: 0, code: 'NETWORK' }; throw error; });
    setSending(false);
    if (sent.ok) onPublished(sent.trace);
    else setFailure(publishErrors[sent.code] ?? (sent.code === 'NETWORK' ? 'The server could not be reached. Nothing was published.' : `The server refused this run (${sent.code}). Nothing was published.`));
  };
  return <>
    <p><span className="mono">{local.name}</span> · {num(local.bytes)} bytes · parsed and scrubbed in this tab.</p>
    <div className="facts">
      <div className="fact"><small>Agent</small><b>{agentName(session.agent)}</b></div>
      <div className="fact"><small>Requested model</small><b title={session.requestedModel}>{session.requestedModel}</b></div>
      <div className="fact"><small>Steps</small><b>{num(local.parsed.steps.length)}</b></div>
      <div className="fact"><small>Tool calls</small><b>{num(local.parsed.steps.reduce((n, s) => n + s.tools.length, 0))}</b></div>
    </div>
    <div className="two">
      <label className="field"><span>Title</span><input value={title} maxLength={120} onChange={e => drafting.edit({ title: e.target.value })} /></label>
      <label className="field"><span>Summary</span><input value={summary} maxLength={240} placeholder="One line on what this run built" onChange={e => drafting.edit({ summary: e.target.value })} /></label>
    </div>
    <label className="field"><span>Prompt preview{edited && <em>edited · will be marked as edited</em>}</span><textarea value={shownPrompt} rows={3} onChange={e => drafting.edit({ prompt: e.target.value })} /></label>
    <label className="field"><span>Also remove (one value per line: names, hostnames, anything private)</span><textarea value={literals} rows={2} placeholder="acme-internal" onChange={e => drafting.edit({ literals: e.target.value })} /></label>
    {bundle ? <Counts report={bundle.redaction} /> : result && !result.ok ? <p className="alert" role="alert">{parseErrors[result.error] ?? `This session cannot be published as it is (${result.error}).`}</p> : <div className="counts"><div className="rc"><span>Scrubbing…</span></div></div>}
    <p className="fine">{local.workspace ? 'Output from any command that named a path outside the session’s working folder is withheld. Your account name from that folder’s path and every email address are removed too.' : 'This log records no working folder, so outputs cannot be checked against a workspace. Only key shapes, home paths, email addresses and your own values are removed.'} A browser import has no repository, so it carries no git diffs or commits.</p>
    <div className="netline"><i />0 network requests so far{bundle ? ` · ${plural(bundle.steps.length, 'step')} sealed with a SHA-256 chain` : ''}</div>
    {failure && <p className="alert" role="alert">{failure}</p>}
    <div className="modal-f">
      <button className="btn" onClick={onReset}>Choose another file</button>
      <span className="row" style={{ margin: 0 }}>
        <button className="btn" disabled={!bundle} onClick={() => bundle && onPreview(bundle)}>Preview in viewer</button>
        <button className="btn solid" disabled={!bundle || sending} onClick={() => void publish()}>{sending ? 'Publishing…' : 'Publish unlisted link'}</button>
      </span>
    </div>
  </>;
}

interface Props { session: LocalSession | undefined; onSession: (local: LocalSession | undefined) => void; onClose: () => void; onPreview: (bundle: RunGistBundle) => void; onPublished: (trace: Published) => void }
export function ImportModal({ session, onSession, onClose, onPreview, onPublished }: Props) {
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') onClose(); });
  return (
    <div className="scrim" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <div className="modal-h"><h3 id="import-title">{session ? 'Review before publishing' : 'Import a session'}</h3><button className="x" aria-label="Close" onClick={onClose}><Cross /></button></div>
        <div className="modal-b">
          {session ? <Review key={session.name + session.parsed.session.rawSha256} local={session} onReset={() => onSession(undefined)} onPreview={onPreview} onPublished={onPublished} />
            : <><p>Drop a Codex <span className="mono">rollout-*.jsonl</span> or a Claude Code session file. You see exactly what would be published before anything leaves this tab.</p><Drop onSession={onSession} /></>}
        </div>
      </div>
    </div>
  );
}
