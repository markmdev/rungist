import { useRef, useState, useSyncExternalStore } from 'react';
import type { DragEvent } from 'react';
import { canonicalJson, makeTraceId, MAX_BROWSER_SESSION_BYTES, scrubLine, sha256, traceFacts } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { attachTrace, BOARD_KEY, boardKeys, boardSlug, publishErrors, publishTrace } from '../lib/api.js';
import type { BoardTarget, Published } from '../lib/api.js';
import { num, plural } from '../lib/format.js';
import { Drafting, publishable, readSession, scrubPreview } from '../lib/importer.js';
import type { ScrubSide } from '../lib/importer.js';
import { agentName } from '../lib/model.js';
import { SAMPLE_SUMMARY, sampleClaude, sampleCodex } from '../lib/samples.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { AgentCard } from './AgentCard.js';
import { Counts } from './Drawer.js';
import { Cross, Upload } from './icons.js';

const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
const parseErrors: Record<string, string> = {
  BUNDLE_TOO_LARGE: 'After scrubbing, this run is still over the 1.5 MB publish limit. Use the CLI in your repo: it trims tool output per call and can split sessions.',
  SECRET_DETECTED: 'Something shaped like a key survived scrubbing. Add it under “Also remove” below.',
  INVALID_SCHEMA: 'This file parsed, but the result is not a valid HowICooked bundle.',
  UNSCRUBBED_CONTENT: 'Something private-looking survived scrubbing, so this run cannot be published yet. Add the value under “Also remove” below.',
};

export function Drop({ onSession }: { onSession: (session: Drafting) => void }) {
  const [over, setOver] = useState(false), [error, setError] = useState<React.ReactNode>(), [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = async (name: string, bytes: Uint8Array, summary?: string, modifiedAt?: number) => {
    setBusy(true); setError(undefined);
    try { onSession(new Drafting({ ...await readSession(name, bytes, modifiedAt), ...(summary ? { summary } : {}) })); }
    catch (cause) { if (!(cause instanceof Error)) throw cause; setError(<>That file is not a session this build can read ({cause.message}).</>); }
    finally { setBusy(false); }
  };
  const take = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BROWSER_SESSION_BYTES) { setError(<>{file.name} is {megabytes(file.size)}. The browser import stops at {megabytes(MAX_BROWSER_SESSION_BYTES)}. Run <code>rungist publish {file.name}</code> in your repo instead: the CLI streams large sessions and attaches git diffs.</>); return; }
    void file.arrayBuffer().then(buffer => load(file.name, new Uint8Array(buffer), undefined, file.lastModified));
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]); };
  const sample = (name: string, text: string) => void load(name, new TextEncoder().encode(text), SAMPLE_SUMMARY);
  return <>
    <div className={`drop ${over ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <Upload size={26} />
      <b>Drop a session file here</b><span>Codex and Fireworks Nexus, Claude Code, Gemini CLI, Aider, or OpenAI-style JSONL. Up to {megabytes(MAX_BROWSER_SESSION_BYTES)}.</span>
      <div className="row">
        <button className="btn solid" disabled={busy} onClick={() => input.current?.click()}>Choose file</button>
        <button className="btn" disabled={busy} onClick={() => sample('sample-dirty-codex-nexus.jsonl', sampleCodex(Date.now() - 240_000))}>Load sample dirty Codex/Nexus log</button>
      </div>
      <button className="textlink" disabled={busy} onClick={() => sample('sample-claude-retry-fix.jsonl', sampleClaude())}>or try a Claude Code sample</button>
      <input ref={input} type="file" accept=".jsonl,.json,.md,.txt" hidden onChange={e => { take(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="netline"><i />Parsed and scrubbed in this tab. 0 network requests until you press Publish.</div>
  </>;
}

const Side = ({ side, kind }: { side: ScrubSide; kind: 'del' | 'ins' }) => <span>{side.head}{kind === 'del' ? <del>{side.cut}</del> : <ins>{side.cut}</ins>}{side.tail}</span>;
const OTHER = '\u0000other';
export type BoardSelection = string | BoardTarget;
interface ReviewProps { drafting: Drafting; board: BoardSelection; onReset: () => void; onPreview: (bundle: RunGistBundle, board: BoardSelection) => void; onPublished: (trace: Published, boardRequested: boolean) => void }
function Review({ drafting, board, onReset, onPreview, onPublished }: ReviewProps) {
  const { local } = drafting, [held] = useState(() => boardKeys.list());
  const state = useSyncExternalStore(drafting.subscribe, drafting.snapshot, drafting.snapshot), { title, summary, literals, prompt, basePrompt, result } = state;
  const [sending, setSending] = useState(false), [failure, setFailure] = useState<string>();
  const [selection, setSelection] = useState<BoardSelection>(() => typeof board === 'string' && board && !held.some(b => b.slug === board) ? { slug: board, key: '' } : board);
  const target = typeof selection === 'string' ? selection : OTHER;
  const shown = result?.ok ? result.bundle : undefined, bundle = publishable(state), session = local.parsed.session;
  const shownPrompt = prompt ?? (result?.ok && result.promptStep >= 0 ? result.bundle.steps[result.promptStep].prompt ?? '' : '');
  const edited = prompt !== undefined && prompt !== basePrompt;
  const typed = typeof selection === 'string' ? undefined : boardSlug(selection.slug);
  const onBoard = typeof selection === 'string' ? held.find(b => b.slug === selection)
    : typed && BOARD_KEY.test(selection.key.trim()) ? { slug: typed, key: selection.key.trim() } : undefined;
  const ready = !!bundle && (target === '' || !!onBoard);
  const rows = shown ? scrubPreview(local, shown) : [];
  const publish = async () => {
    const bundle = publishable(drafting.snapshot());
    if (!bundle || !ready) return;
    setSending(true); setFailure(undefined);
    const offline = (error: unknown) => { if (error instanceof TypeError) return { ok: false as const, status: 0, code: 'NETWORK' }; throw error; };
    let sent = await publishTrace(bundle, onBoard).catch(offline);
    if (!sent.ok && sent.code === 'TRACE_EXISTS' && onBoard) {
      const rootHash = await sha256(canonicalJson(bundle)), id = makeTraceId(bundle.title, rootHash), attached = await attachTrace(onBoard, id).catch(offline);
      sent = attached.ok ? { ok: true, trace: { id, rootHash, board: onBoard.slug } } : attached;
    }
    setSending(false);
    if (sent.ok) onPublished(sent.trace, !!onBoard);
    else setFailure(publishErrors[sent.code] ?? (sent.code === 'NETWORK' ? 'The server could not be reached. Nothing was published.' : `The server refused this run (${sent.code}). Nothing was published.`));
  };
  return <>
    <p><span className="mono">{local.name}</span> · {agentName(session.agent)} on {session.requestedModel} · {plural(local.parsed.steps.length, 'step')} · {plural(local.parsed.steps.reduce((n, s) => n + s.tools.length, 0), 'tool call')}</p>
    <div className="two">
      <label className="field"><span>Title</span><input value={title} maxLength={120} onChange={e => drafting.edit({ title: e.target.value })} /></label>
      <label className="field"><span>Summary</span><input value={summary} maxLength={240} placeholder="One line on what this run built" onChange={e => drafting.edit({ summary: e.target.value })} /></label>
    </div>
    {shown ? (
      <section className="scrub" aria-label="Scrubbed in this tab" aria-busy={!bundle}>
        <h4>Scrubbed in this tab<span>{bundle ? scrubLine(traceFacts(bundle)) : 'Scrubbing your edit…'}</span></h4>
        {rows.length > 0 && <ul>{rows.map((row, k) => <li key={k}><em>{row.where}</em><Side side={row.before} kind="del" /><Side side={row.after} kind="ins" /></li>)}</ul>}
        <details><summary>Every rule and count</summary><Counts report={shown.redaction} /></details>
      </section>
    ) : result && !result.ok ? <p className="alert" role="alert">{parseErrors[result.error] ?? `This session cannot be published as it is (${result.error}).`}{result.detail && <small>{result.detail}</small>}</p> : <div className="scrub"><h4>Scrubbing…</h4></div>}
    <details className="edits">
      <summary>Edit the prompt or remove more values{edited && <em>prompt edited</em>}</summary>
      <label className="field"><span>Prompt preview{edited && <em>will be marked as edited</em>}</span><textarea value={shownPrompt} rows={3} onChange={e => drafting.edit({ prompt: e.target.value })} /></label>
      <label className="field"><span>Also remove (one value per line: names, hostnames, anything private)</span><textarea value={literals} rows={2} placeholder="acme-internal" onChange={e => drafting.edit({ literals: e.target.value })} /></label>
    </details>
    <p className="fine">{local.workspace ? 'Output from any command that named a path outside the session’s working folder is withheld. Your account name from that folder’s path and every email address are removed too.' : 'This log records no working folder, so every absolute path counts as outside the workspace: a command that names one is withheld. Key shapes, email addresses and your own values are removed too.'} A browser import has no repository, so it carries no git diffs or commits.</p>
    <label className="field"><span>Publish to</span>
      <select value={target} onChange={e => setSelection(e.target.value === OTHER ? { slug: '', key: '' } : e.target.value)}>
        <option value="">Unlisted link only</option>
        {held.map(b => <option key={b.slug} value={b.slug}>Board · {b.name}</option>)}
        <option value={OTHER}>Another board…</option>
      </select>
    </label>
    {typeof selection !== 'string' && <div className="two">
      <label className="field"><span>Board link or slug</span><input value={selection.slug} spellCheck={false} placeholder="platform-team-q1" onChange={e => setSelection({ ...selection, slug: e.target.value })} /></label>
      <label className="field"><span>Publish key</span><input type="password" value={selection.key} spellCheck={false} autoComplete="off" placeholder="rgb_…" onChange={e => setSelection({ ...selection, key: e.target.value })} /></label>
    </div>}
    <div className="netline"><i />0 network requests so far{bundle ? ` · ${plural(bundle.steps.length, 'step')} sealed with a SHA-256 chain` : ''}</div>
    {failure && <p className="alert" role="alert">{failure}</p>}
    <div className="modal-f">
      <button className="btn" onClick={onReset}>Choose another file</button>
      <span className="row flush">
        <button className="btn" disabled={!bundle} onClick={() => { const current = publishable(drafting.snapshot()); if (current) onPreview(current, selection); }}>Preview in viewer</button>
        <button className="btn solid" disabled={!ready || sending} onClick={() => void publish()}>{sending ? 'Publishing…' : target === '' ? 'Publish unlisted link' : 'Publish to board'}</button>
      </span>
    </div>
  </>;
}

interface Props extends Pick<ReviewProps, 'onPreview' | 'onPublished'> { session: Drafting | undefined; board?: BoardSelection; onSession: (session: Drafting | undefined) => void; onClose: () => void; onCopy: (text: string, done: string) => void }
export function ImportModal({ session, board = '', onSession, onClose, onPreview, onPublished, onCopy }: Props) {
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') onClose(); });
  return (
    <div className="scrim" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <div className="modal-h"><h3 id="import-title">{session ? 'Review before publishing' : 'Import a session'}</h3><button className="x" aria-label="Close" onClick={onClose}><Cross /></button></div>
        <div className="modal-b">
          {session ? <Review drafting={session} board={board} onReset={() => onSession(undefined)} onPreview={onPreview} onPublished={onPublished} />
            : <><p>Drop a Codex <span className="mono">rollout-*.jsonl</span>, a Claude Code or Gemini CLI session, an Aider <span className="mono">.md</span> history or an OpenAI-style <span className="mono">.jsonl</span> log. You see exactly what would be published before anything leaves this tab.</p><Drop onSession={onSession} /><AgentCard startOpen={false} onCopy={onCopy} /></>}
        </div>
      </div>
    </div>
  );
}
