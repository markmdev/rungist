import { useState, useSyncExternalStore } from 'react';
import { boardErrors, boardKeys, createBoard, deleteBoard, detachTrace, loadTrace, manageTokens } from '../lib/api.js';
import type { BoardDetail, BoardRun, BoardSummary, HeldBoard } from '../lib/api.js';
import { auditCsv, boardAudit, nexusShare, runNexusShare, sealTally, searchRuns } from '../lib/board.js';
import type { BoardCheck, RunSeal } from '../lib/board.js';
import { download } from '../lib/download.js';
import { day, num, plural } from '../lib/format.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { NEXUS_SHARE_LABEL } from '@rungist/core';
import { SiteFooter } from './DocPage.js';
import { Cross, Plus, Search } from './icons.js';
import { Mark } from './Rosette.js';

const facts = (row: Pick<BoardSummary, 'run_count' | 'commit_count' | 'nexus_fresh_input_tokens' | 'nexus_cache_read_tokens'>): string => {
  const cached = nexusShare(row);
  return [plural(row.run_count, 'run'), plural(row.commit_count, 'commit'), ...(cached ? [`${cached} cached`] : [])].join(' · ');
};

export function BoardsPage({ boards, onOpen, onNew }: { boards: BoardSummary[]; onOpen: (slug: string) => void; onNew: () => void }) {
  return (
    <main className="page"><div className="page-in">
      <header className="page-h">
        <div><h1>Boards</h1><p>One page for every agent run a team, cohort or client engagement ships. Anyone with the link can replay each run and re-verify it in their own browser.</p></div>
        <button className="btn solid" onClick={onNew}><Plus />New Board</button>
      </header>
      {boards.length ? (
        <div className="cards">
          {boards.map(board => (
            <a className="bcard" key={board.slug} href={`/b/${board.slug}`} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(board.slug); }}>
              <h3>{board.name}</h3>
              <p>{board.description || 'No description'}</p>
              <span>{facts(board)}</span>
            </a>
          ))}
        </div>
      ) : (
        <div className="hollow"><b>No boards yet</b><p>Create one, then publish runs to it from this browser or the CLI.</p></div>
      )}
      <SiteFooter />
    </div></main>
  );
}

export function NewBoardModal({ onClose, onCreated }: { onClose: () => void; onCreated: (board: HeldBoard) => void }) {
  const [name, setName] = useState(''), [description, setDescription] = useState(''), [ownerLabel, setOwnerLabel] = useState('');
  const [sending, setSending] = useState(false), [failure, setFailure] = useState<string>();
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') onClose(); });
  const create = async () => {
    setSending(true); setFailure(undefined);
    const made = await createBoard({ name, description, ownerLabel }).catch((error: unknown) => { if (error instanceof TypeError) return { ok: false as const, status: 0, code: 'NETWORK' }; throw error; });
    setSending(false);
    if (made.ok) onCreated(made.board);
    else setFailure(boardErrors[made.code] ?? (made.code === 'NETWORK' ? 'The server could not be reached. No board was created.' : `The server refused this board (${made.code}).`));
  };
  return (
    <div className="scrim" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal slim" role="dialog" aria-modal="true" aria-labelledby="board-title">
        <div className="modal-h"><h3 id="board-title">New board</h3><button className="x" aria-label="Close" onClick={onClose}><Cross /></button></div>
        <div className="modal-b">
          <label className="field"><span>Name</span><input value={name} maxLength={80} autoFocus placeholder="Platform team · Q1 agent PRs" onChange={e => setName(e.target.value)} /></label>
          <label className="field"><span>Description</span><textarea className="plain" value={description} maxLength={280} rows={2} placeholder="What these runs have in common" onChange={e => setDescription(e.target.value)} /></label>
          <label className="field"><span>Owner · optional</span><input value={ownerLabel} maxLength={60} placeholder="Team or person shown on the board" onChange={e => setOwnerLabel(e.target.value)} /></label>
          <p className="fine">Anyone with the link can view a board. Publishing to it needs its key, which is shown once and kept in this tab.</p>
          {failure && <p className="alert" role="alert">{failure}</p>}
          <div className="modal-f"><span /><button className="btn solid" disabled={!name.trim() || sending} onClick={() => void create()}>{sending ? 'Creating…' : 'Create Board'}</button></div>
        </div>
      </div>
    </div>
  );
}

const sealLabel: Record<RunSeal, string> = { checking: 'Checking…', unaltered: 'Unaltered', void: 'VOID', unreachable: 'Not reachable' };
function Run({ run, seal, removable, onOpen, onRemove }: { run: BoardRun; seal: RunSeal | undefined; removable: boolean; onOpen: (id: string) => void; onRemove: (run: BoardRun) => void }) {
  const cached = runNexusShare(run);
  return (
    <li className="run">
      <a href={`/t/${run.id}`} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(run.id); }}>
        <b>{run.title}</b>
        <span>{[plural(run.step_count, 'step'), ...(run.commit_count ? [plural(run.commit_count, 'commit')] : []), ...(cached ? [`${cached} cached`] : [])].join(' · ')}</span>
      </a>
      {seal ? <span className={`rseal ${seal}`} role="status"><Mark size={18} digest={run.root_hash} />{sealLabel[seal]}</span> : <span className="rdate">{day(run.added_at)}</span>}
      {removable && <button className="btn sm" onClick={() => onRemove(run)}>Remove</button>}
    </li>
  );
}

interface BoardProps { detail: BoardDetail; check: BoardCheck; notify: (text: string) => void; onCopy: (text: string, done: string) => void; onOpen: (id: string) => void; onPublish: () => void; onChanged: () => void; onDeleted: () => void }
export function BoardPage({ detail, check, notify, onCopy, onOpen, onPublish, onChanged, onDeleted }: BoardProps) {
  const { board, runs } = detail;
  const { seals, running, checkedAt } = useSyncExternalStore(check.subscribe, check.snapshot, check.snapshot);
  const [held, setHeld] = useState(() => boardKeys.get(board.slug)), [confirming, setConfirming] = useState(false), [query, setQuery] = useState('');
  const tally = sealTally(runs, seals), cached = nexusShare(board), found = searchRuns(runs, query);
  const exportAs = (kind: 'json' | 'csv') => {
    const audit = boardAudit(detail, seals, location.origin, new Date().toISOString());
    download(`howicooked-board-${board.slug}.${kind}`, kind === 'json' ? `${JSON.stringify(audit, null, 2)}\n` : auditCsv(audit), kind === 'json' ? 'application/json' : 'text/csv');
    notify(`Audit ${kind.toUpperCase()} downloaded`);
  };
  const remove = async (run: BoardRun) => {
    const manageToken = manageTokens.get(run.id);
    const gone = await detachTrace(board.slug, run.id, { ...(held ? { boardKey: held.key } : {}), ...(manageToken ? { manageToken } : {}) }).catch((error: unknown) => { if (error instanceof TypeError) return false; throw error; });
    notify(gone ? 'Removed from this board. The run’s own link still works.' : 'Remove failed. The run is still on this board.');
    if (gone) onChanged();
  };
  const destroy = async () => {
    if (!held) return;
    const gone = await deleteBoard(held).catch((error: unknown) => { if (error instanceof TypeError) return false; throw error; });
    if (!gone) { notify('Delete failed. The board is still live.'); return; }
    boardKeys.clear(board.slug); setHeld(undefined);
    onDeleted();
  };
  const verdict = running ? `Recomputing ${num(tally.checked)} of ${num(runs.length)} runs in this browser…`
    : checkedAt === undefined ? undefined
    : `${num(tally.unaltered)} of ${num(runs.length)} runs unaltered${tally.void ? ` · ${num(tally.void)} VOID` : ''}${tally.unreachable ? ` · ${num(tally.unreachable)} not reachable` : ''}. Every step hash and root was recomputed in this browser at ${new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  return (
    <main className="page"><div className="page-in">
      <header className="page-h">
        <div><h1>{board.name}</h1>{board.description && <p>{board.description}</p>}<small>{board.owner_label ? `${board.owner_label} · ` : ''}Created {day(board.created_at)}</small></div>
      </header>
      <dl className="stats">
        <div><dt>Runs</dt><dd>{num(board.run_count)}</dd></div>
        <div><dt>Commits recorded</dt><dd>{num(board.commit_count)}</dd></div>
        <div><dt>Secrets &amp; paths scrubbed</dt><dd>{num(board.values_scrubbed)}</dd></div>
        <div><dt>{NEXUS_SHARE_LABEL}</dt><dd>{cached ?? '—'}</dd></div>
      </dl>
      <div className="page-acts">
        <button className="btn solid" disabled={running || !runs.length} onClick={() => void check.verify(runs, loadTrace)}>{running ? 'Verifying…' : 'Verify All in Browser'}</button>
        <button className="btn" onClick={onPublish}>Publish Run to Board</button>
        <span className="grow" />
        <button className="btn" disabled={!runs.length} onClick={() => exportAs('json')}>Export JSON</button>
        <button className="btn" disabled={!runs.length} onClick={() => exportAs('csv')}>Export CSV</button>
      </div>
      {verdict && <p className={`verdict ${!running && (tally.void || tally.unreachable) ? 'bad' : ''}`} role="status">{verdict}</p>}
      {runs.length > 0 && <label className="find"><Search /><span className="sr">Search runs</span><input type="search" value={query} placeholder="Search runs by title, summary, agent or hash" spellCheck={false} autoComplete="off" onChange={e => setQuery(e.target.value)} />{query.trim() && <small role="status">{num(found.length)} of {num(runs.length)}</small>}</label>}
      {runs.length ? found.length ? <ul className="runs">{found.map(run => <Run key={run.id} run={run} seal={seals[run.id]} removable={!!held || !!manageTokens.get(run.id)} onOpen={onOpen} onRemove={r => void remove(r)} />)}</ul>
        : <div className="hollow"><b>No runs match “{query.trim()}”</b><p>Search looks at each run’s title, summary, agent, model, repository and hash.</p></div>
        : <div className="hollow"><b>No runs on this board yet</b><p>{held ? 'Publish one from this browser, or from your repo with the command below.' : 'Its owner publishes runs here with the board’s key.'}</p></div>}
      {held && (
        <section className="keybox" aria-label="Publish key">
          <p><b>You hold this board’s publish key.</b> It is kept in this tab only and is not shown again, so copy it before you close the tab.</p>
          <div className="row">
            <button className="btn sm" onClick={() => onCopy(held.key, 'Publish key copied. Keep it private.')}>Copy key</button>
            <button className="btn sm" onClick={() => onCopy(`RUNGIST_BOARD_KEY=${held.key} rungist publish --endpoint ${location.origin} --board ${board.slug}`, 'CLI command copied. It holds the key.')}>Copy CLI command</button>
            {confirming ? <button className="btn sm danger" onClick={() => void destroy()}>Confirm delete</button> : <button className="btn sm" onClick={() => setConfirming(true)}>Delete board</button>}
          </div>
        </section>
      )}
      <SiteFooter />
    </div></main>
  );
}
