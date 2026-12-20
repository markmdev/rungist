import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { renderMarkdown, SITE_PAGES } from '@rungist/core';
import { boardKeys, deleteTrace, loadMarkdown, manageTokens } from './lib/api.js';
import type { Featured } from './lib/api.js';
import type { Drafting } from './lib/importer.js';
import { nexusFacts, percent, reel } from './lib/model.js';
import type { Player } from './lib/player.js';
import type { Proof, ProofCheck, Trace } from './lib/proof.js';
import type { Router } from './lib/router.js';
import { useDocumentEvent } from './shared-hooks/useDocumentEvent.js';
import { AgentCard } from './components/AgentCard.js';
import { Ambient } from './components/Ambient.js';
import { copyText } from './components/CopyButton.js';
import { Flagships, Gallery } from './components/Flagships.js';
import { DocPage } from './components/DocPage.js';
import { Drawer } from './components/Drawer.js';
import type { Tab } from './components/Drawer.js';
import { Check } from './components/icons.js';
import { BoardPage, BoardsPage, NewBoardModal } from './components/Boards.js';
import { Drop, ImportModal } from './components/Import.js';
import type { BoardSelection } from './components/Import.js';
import { PrCard } from './components/PrCard.js';
import { RecipeView } from './components/RecipeView.js';
import { ShareKitModal } from './components/ShareKitModal.js';
import { Stage } from './components/Stage.js';
import { TopBar } from './components/TopBar.js';

interface StudioProps { trace: Trace; check: ProofCheck; featured: Featured[]; player: Player; copy: (text: string, done: string) => void; notify: (text: string) => void; onOpen: (id: string) => void; onHome: () => void; onBoards: () => void; onImport: () => void; onDeleted: () => void }
function Studio({ trace, check, featured, player, copy, notify, onOpen, onHome, onBoards, onImport, onDeleted }: StudioProps) {
  const state = useSyncExternalStore(check.subscribe, check.snapshot);
  const proof = useMemo<Proof>(() => ({ ...state, recompute: check.recompute, tamper: check.tamper, undo: check.undo, checkGithub: check.checkGithub }), [state, check]);
  const bundle = proof.bundle, local = trace.id === undefined;
  const now = useSyncExternalStore(player.subscribe, player.snapshot);
  const [tab, setTab] = useState<Tab>(), [compare, setCompare] = useState(false), [card, setCard] = useState(false), [kit, setKit] = useState(false), [view, setView] = useState<'timeline' | 'recipe' | 'gallery'>('timeline');
  const [token] = useState(() => trace.id ? manageTokens.get(trace.id) : undefined), [shown, setShown] = useState(false), [deleting, setDeleting] = useState(false);
  const strip = useMemo(() => reel(bundle), [bundle]);
  const nexus = useMemo(() => {
    const facts = nexusFacts(bundle), cached = facts && percent(facts.cacheReadPercent);
    return facts ? `Fireworks Nexus${cached ? ` · ${cached} cached` : ''}` : undefined;
  }, [bundle]);
  useDocumentEvent('keydown', useCallback((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('.scrim'))) { setTab(undefined); return; }
    // WHY: in the recipe, Space and the arrow keys belong to the page, so they scroll the story.
    if (view !== 'timeline' || (e.target instanceof Element && e.target.closest('input,textarea,select,[role=dialog],[role=slider].divider'))) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); player.pause(); player.nudge(e.key === 'ArrowRight' ? 1 : -1); }
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement)) { e.preventDefault(); player.toggle(); }
  }, [player, view]));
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
      <p>Published. Anyone with the link can open it.<small>Manage token, shown once and kept in this tab only: <code>{shown ? token : `${token.slice(0, 4)}${'•'.repeat(12)}${token.slice(-4)}`}</code></small></p>
      <div className="row">
        <button className="btn sm" onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Reveal'}</button>
        <button className="btn sm" onClick={() => copy(token, 'Manage token copied. Keep it private.')}>Copy token</button>
        <button className="btn sm danger" disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : 'Delete trace'}</button>
      </div>
    </div>
  ) : undefined;
  const github = proof.github && proof.github !== 'running' && proof.github.total > 0 ? { verified: proof.github.verified, total: proof.github.total } : undefined;
  const show = (next: typeof view) => { setView(next); window.scrollTo(0, 0); };
  const timeline = (index: number) => { show('timeline'); player.pause(); player.goto(index); };
  const listed = !!trace.id && featured.length > 1 && featured.some(f => f.id === trace.id);
  return <>
    <TopBar current={{ id: trace.id, title: bundle.title, local }} proof={proof} featured={featured} onOpen={onOpen} onHome={onHome} onBoards={onBoards} onImport={onImport} onShare={() => setKit(true)} onSeal={() => { setTab('proof'); proof.recompute(); }} />
    {banner}
    {listed && view === 'timeline' && <Flagships featured={featured} current={trace.id!} onOpen={onOpen} onImport={onImport} onBoards={onBoards} onGallery={() => show('gallery')} />}
    <div className="views" role="group" aria-label="View">
      <button aria-pressed={view === 'timeline'} onClick={() => show('timeline')}>Time Machine</button>
      <button aria-pressed={view === 'recipe'} onClick={() => show('recipe')}>Read Recipe</button>
      {listed && <button aria-pressed={view === 'gallery'} onClick={() => show('gallery')}>Gallery</button>}
    </div>
    {view === 'gallery' ? <Gallery featured={featured} current={trace.id} onOpen={id => id === trace.id ? show('timeline') : onOpen(id)} />
      : view === 'recipe'
      ? <RecipeView bundle={bundle} id={trace.id} onSelectStep={timeline} onOpenCompare={index => { timeline(index); setCompare(true); }} {...(trace.id ? { onOpenShare: () => setKit(true) } : {})} />
      : <Stage bundle={bundle} id={trace.id} calls={strip.calls} player={player} now={safe} compare={compare} onCompare={setCompare} nexus={nexus} onInspect={() => setTab('changed')} onTelemetry={() => setTab('telemetry')} />}
    {tab && <Drawer proof={proof} id={trace.id} local={local} index={step} call={safe.call} tab={tab} onTab={setTab} onStep={i => { player.pause(); player.goto(i); }} onClose={() => setTab(undefined)} onCopy={copy} />}
    {kit && <ShareKitModal trace={bundle} traceUrl={trace.id ? `${location.origin}/t/${trace.id}` : undefined} step={step} onCopyAgent={copyAgent} onPrCard={() => { setKit(false); setCard(true); }} onClose={() => setKit(false)} />}
    {card && <PrCard bundle={bundle} id={trace.id} github={github} onCopy={copy} onClose={() => setCard(false)} />}
  </>;
}

export function App({ router }: { router: Router }) {
  const { view, featured } = useSyncExternalStore(router.subscribe, router.snapshot);
  const [importing, setImporting] = useState<{ open: boolean; board?: BoardSelection }>({ open: false }), [creating, setCreating] = useState(false), [session, setSession] = useState<Drafting>(), [toast, setToast] = useState<{ text: string; n: number }>();
  const fade = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback((text: string) => {
    setToast(t => ({ text, n: (t?.n ?? 0) + 1 }));
    clearTimeout(fade.current);
    fade.current = setTimeout(() => setToast(undefined), 2200);
  }, []);
  const go = (path: string) => router.go(path);
  const openImport = () => setImporting(now => ({ ...now, open: true }));
  const copy = useCallback((text: string, done: string) => { void copyText(text).then(ok => notify(ok ? done : 'Copy was blocked by the browser')); }, [notify]);
  const bar = (crumbs: string[] = [], at?: 'boards') => <TopBar crumbs={crumbs} {...(at ? { at } : {})} onHome={() => go('/')} onBoards={() => go('/boards')} onImport={openImport} />;

  return <>
    <Ambient />
    {view.kind === 'trace' && <Studio key={view.key} trace={view.trace} check={view.check} featured={featured} player={router.player} copy={copy} notify={notify} onOpen={id => go(`/t/${id}`)} onHome={() => go('/')} onBoards={() => go('/boards')} onImport={openImport}
      onDeleted={() => { notify('Trace deleted. The link no longer works.'); void router.home(); }} />}
    {view.kind === 'boards' && <>{bar(['Boards'], 'boards')}<BoardsPage boards={view.boards} onOpen={slug => go(`/b/${slug}`)} onNew={() => setCreating(true)} /></>}
    {view.kind === 'board' && <>{bar(['Boards', view.detail.board.name], 'boards')}<BoardPage key={view.detail.board.slug} detail={view.detail} check={view.check} notify={notify} onCopy={copy} onOpen={id => go(`/t/${id}`)}
      onPublish={() => setImporting({ open: true, board: view.detail.board.slug })} onChanged={() => void router.refresh()} onDeleted={() => { notify('Board deleted. Its runs keep their own links.'); go('/boards'); }} /></>}
    {view.kind === 'doc' && <>{bar([SITE_PAGES[view.page].title])}<DocPage id={view.page} /></>}
    {view.kind === 'loading' && <>{bar()}<div className="skel" role="status">Loading…</div></>}
    {view.kind === 'empty' && <>{bar()}<div className="blank"><div className="blank-in">
      <h1>No featured runs here yet</h1>
      <p>HowICooked turns a coding-agent session into a replayable, redacted, tamper-evident build receipt. Drop a session to see yours, or hand the prompt below to your agent.</p>
      <Drop onSession={local => { setSession(local); setImporting({ open: true }); }} />
      <AgentCard startOpen onCopy={copy} />
    </div></div></>}
    {(view.kind === 'missing' || view.kind === 'error' || view.kind === 'board-missing') && <>{bar()}<div className="blank"><div className="blank-in">
      <h1>{view.kind === 'missing' ? 'This trace is gone' : view.kind === 'board-missing' ? 'This board is gone' : 'This page could not be opened'}</h1>
      <p>{view.kind === 'missing' ? 'No run is published at this link. Its publisher may have deleted it, or the link was cut short when it was copied.' : view.kind === 'board-missing' ? 'No board lives at this link. Its owner may have deleted it. Runs that were on it keep their own links.' : view.detail}</p>
      <div className="row"><button className="btn solid" onClick={() => go('/')}>Open the featured run</button><button className="btn" onClick={() => go('/boards')}>Browse boards</button></div>
    </div></div></>}
    {creating && <NewBoardModal onClose={() => setCreating(false)} onCreated={board => { boardKeys.set(board); setCreating(false); notify('Board created. You hold its publish key.'); go(`/b/${board.slug}`); }} />}
    {importing.open && <ImportModal session={session} {...(importing.board ? { board: importing.board } : {})} onSession={setSession} onClose={() => setImporting({ open: false })} onCopy={copy}
      onPreview={(bundle, board) => { setImporting({ open: false, board }); router.preview(bundle); }}
      onPublished={(trace, boardRequested) => {
        if (trace.manageToken) manageTokens.set(trace.id, trace.manageToken);
        setImporting({ open: false }); setSession(undefined);
        notify(trace.board ? 'Published to the board.' : boardRequested ? 'Link published. Run not added to the board.' : 'Published. The link is live.');
        if (trace.board && location.pathname === `/b/${trace.board}`) void router.refresh(); else go(trace.board ? `/b/${trace.board}` : `/t/${trace.id}`);
      }} />}
    {toast && <div className="toast" role="status" key={toast.n}><Check /><span>{toast.text}</span></div>}
  </>;
}
