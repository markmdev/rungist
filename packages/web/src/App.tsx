import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { renderMarkdown } from '@rungist/core';
import { deleteTrace, loadMarkdown, manageTokens } from './lib/api.js';
import type { Featured } from './lib/api.js';
import type { LocalSession } from './lib/importer.js';
import { cachedShare, nexusFacts, reel, repoOwner } from './lib/model.js';
import type { Player } from './lib/player.js';
import type { Proof, ProofCheck, Trace } from './lib/proof.js';
import type { Router } from './lib/router.js';
import { useDocumentEvent } from './shared-hooks/useDocumentEvent.js';
import { AgentCard } from './components/AgentCard.js';
import { Drawer } from './components/Drawer.js';
import type { Tab } from './components/Drawer.js';
import { Check } from './components/icons.js';
import { Drop, ImportModal } from './components/Import.js';
import { Rail } from './components/Rail.js';
import { Stage } from './components/Stage.js';
import type { Mode } from './components/Stage.js';
import { TopBar } from './components/TopBar.js';

const narrow = (): boolean => window.matchMedia('(max-width: 1100px)').matches;

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (error) { if (!(error instanceof DOMException || error instanceof TypeError)) throw error; }
  const area = document.createElement('textarea');
  area.value = text; area.setAttribute('readonly', ''); area.className = 'sr';
  document.body.append(area); area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}

function Studio({ trace, check, featured, player, notify, onOpen, onHome, onImport, onDeleted }: { trace: Trace; check: ProofCheck; featured: Featured[]; player: Player; notify: (text: string) => void; onOpen: (id: string) => void; onHome: () => void; onImport: () => void; onDeleted: () => void }) {
  const state = useSyncExternalStore(check.subscribe, check.snapshot);
  const proof = useMemo<Proof>(() => ({ ...state, recompute: check.recompute, tamper: check.tamper, undo: check.undo, checkGithub: check.checkGithub }), [state, check]);
  const bundle = proof.bundle, local = trace.id === undefined;
  const now = useSyncExternalStore(player.subscribe, player.snapshot);
  const [mode, setMode] = useState<Mode>('evolution'), [tab, setTab] = useState<Tab>('changed'), [compare, setCompare] = useState(false);
  const [token] = useState(() => trace.id ? manageTokens.get(trace.id) : undefined), [shown, setShown] = useState(false), [deleting, setDeleting] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const strip = useMemo(() => reel(bundle), [bundle]);
  const nexus = useMemo(() => {
    const facts = nexusFacts(bundle), cached = facts && cachedShare(facts.usage);
    return facts ? `Fireworks Nexus${cached ? ` · ${cached} cached` : ''}` : undefined;
  }, [bundle]);
  useDocumentEvent('keydown', useCallback((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof Element && e.target.closest('input,textarea,[role=dialog],[role=slider].divider'))) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); player.pause(); player.nudge(e.key === 'ArrowRight' ? 1 : -1); }
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement)) { e.preventDefault(); player.toggle(); }
  }, [player]));
  const copy = useCallback((text: string, done: string) => { void copyText(text).then(ok => notify(ok ? done : 'Copy was blocked by the browser')); }, [notify]);
  const step = Math.min(now.step, bundle.steps.length - 1), safe = { ...now, step };
  const copyAgent = () => { void (trace.id && proof.tampered === undefined ? loadMarkdown(trace.id) : Promise.resolve(undefined)).then(text => copy(text ?? renderMarkdown(bundle), 'Playbook copied for your agent')); };
  const remove = async () => {
    if (!trace.id || !token) return;
    setDeleting(true);
    let gone = false;
    try { gone = await deleteTrace(trace.id, token); }
    catch (error) { if (!(error instanceof TypeError)) throw error; }
    finally { setDeleting(false); }
    if (!gone) { notify('Delete failed. The trace is still published.'); return; }
    manageTokens.clear(trace.id);
    onDeleted();
  };
  const banner = local ? (
    <div className="banner"><p>Local preview. This run exists only in this tab.<small>Nothing has been uploaded. Publishing mints the link and the receipt.</small></p><div className="row"><button className="btn sm solid" onClick={onImport}>Back to publish</button></div></div>
  ) : token ? (
    <div className="banner">
      <p>Published as an unlisted link. Anyone with the URL can open it.<small>Manage token, shown once and kept in this tab only: <code>{shown ? token : `${token.slice(0, 4)}${'•'.repeat(12)}${token.slice(-4)}`}</code></small></p>
      <div className="row">
        <button className="btn sm" onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Reveal'}</button>
        <button className="btn sm" onClick={() => copy(token, 'Manage token copied. Keep it private.')}>Copy token</button>
        <button className="btn sm danger" disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : 'Delete trace'}</button>
      </div>
    </div>
  ) : undefined;
  return <>
    <TopBar current={{ id: trace.id, title: bundle.title, owner: repoOwner(bundle), step, steps: bundle.steps.length, local, nexus }} proof={proof} featured={featured} onOpen={onOpen} onHome={onHome} onImport={onImport} onCopyAgent={copyAgent}
      onCopyLink={() => copy(`${location.origin}/t/${trace.id}#s${step + 1}`, 'Link to this step copied')}
      onSeal={() => { setTab('proof'); proof.recompute(); if (narrow()) drawer.current?.scrollIntoView({ behavior: 'smooth' }); }} onNexus={() => setMode('telemetry')} />
    <main className="shell">
      <Rail bundle={bundle} calls={strip.calls} step={step} narrow={narrow()} onStep={i => { player.pause(); player.goto(i); }} onCopy={copy} />
      <Stage bundle={bundle} calls={strip.calls} metric={strip.metric} player={player} now={safe} mode={mode} onMode={setMode} compare={compare} onCompare={setCompare} {...(banner ? { banner } : {})} />
      <Drawer ref={drawer} proof={proof} id={trace.id} local={local} index={step} tab={tab} onTab={setTab} onCopy={copy} />
    </main>
  </>;
}

export function App({ router }: { router: Router }) {
  const { view, featured } = useSyncExternalStore(router.subscribe, router.snapshot);
  const [importing, setImporting] = useState(false), [session, setSession] = useState<LocalSession>(), [toast, setToast] = useState<{ text: string; n: number }>();
  const fade = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback((text: string) => {
    setToast(t => ({ text, n: (t?.n ?? 0) + 1 }));
    clearTimeout(fade.current);
    fade.current = setTimeout(() => setToast(undefined), 2200);
  }, []);
  const go = (path: string) => router.go(path);
  const openImport = () => setImporting(true);
  const blankBar = <TopBar featured={featured} onOpen={id => go(`/t/${id}`)} onHome={() => go('/')} onImport={openImport} onCopyAgent={() => {}} onCopyLink={() => {}} onSeal={() => {}} onNexus={() => {}} />;
  const copyPrompt = (text: string, done: string) => { void copyText(text).then(ok => notify(ok ? done : 'Copy was blocked by the browser')); };

  return <>
    {view.kind === 'trace' && <Studio key={view.key} trace={view.trace} check={view.check} featured={featured} player={router.player} notify={notify} onOpen={id => go(`/t/${id}`)} onHome={() => go('/')} onImport={openImport}
      onDeleted={() => { notify('Trace deleted. The link no longer works.'); void router.home(); }} />}
    {view.kind === 'loading' && <>{blankBar}<div className="skel" role="status">Loading the run…</div></>}
    {view.kind === 'empty' && <>{blankBar}<div className="blank"><div className="blank-in">
      <h1>No featured runs here yet</h1>
      <p>RunGist turns a Codex or Claude Code session into a visual, verifiable build timeline. Drop a session to see yours, or hand the prompt below to your agent.</p>
      <Drop onSession={local => { setSession(local); setImporting(true); }} />
      <AgentCard startOpen onCopy={copyPrompt} />
    </div></div></>}
    {(view.kind === 'missing' || view.kind === 'error') && <>{blankBar}<div className="blank"><div className="blank-in">
      <h1>{view.kind === 'missing' ? 'This trace is gone' : 'This trace could not be opened'}</h1>
      <p>{view.kind === 'missing' ? 'No run is published at this link. Its publisher may have deleted it, or the link was cut short when it was copied.' : view.detail}</p>
      <div className="row"><button className="btn solid" onClick={() => go('/')}>Open the featured run</button><button className="btn" onClick={openImport}>Import .jsonl</button></div>
    </div></div></>}
    {importing && <ImportModal session={session} onSession={setSession} onClose={() => setImporting(false)}
      onPreview={bundle => { setImporting(false); router.preview(bundle); }}
      onPublished={trace => { manageTokens.set(trace.id, trace.manageToken); setImporting(false); setSession(undefined); notify('Published. The link is live.'); go(`/t/${trace.id}`); }} />}
    {toast && <div className="toast" role="status" key={toast.n}><Check /><span>{toast.text}</span></div>}
  </>;
}
