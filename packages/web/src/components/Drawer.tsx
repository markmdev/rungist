import { Suspense, use, useState } from 'react';
import { digestRows, isVideo, redactionRuleLabel, renderMarkdown, UNTRUSTED_HEADER } from '@rungist/core';
import type { RunGistBundle, RuleCount } from '@rungist/core';
import { loadMarkdown } from '../lib/api.js';
import { day, dur, midHash, num, plural, shortHash, sLabel } from '../lib/format.js';
import { claimedCommits } from '../lib/github.js';
import { cumulativeTree, failed, hasAnyChanges, safeRepoUrl, sourceLabel, stepMs } from '../lib/model.js';
import type { Proof } from '../lib/proof.js';
import { Diff, Prose } from './Code.js';
import { Branch, Cross, Ring, Warn } from './icons.js';
import { Mark, Rosette } from './Rosette.js';
import { Telemetry, Waterfall } from './Stage.js';

export type Tab = 'changed' | 'tools' | 'telemetry' | 'agents' | 'proof';
const tabs: [Tab, string][] = [['changed', 'Diff'], ['tools', 'Tools'], ['telemetry', 'Telemetry'], ['agents', 'For Agents'], ['proof', 'Proof & Privacy']];

function Changed({ bundle, index }: { bundle: RunGistBundle; index: number }) {
  const step = bundle.steps[index], files = step.changes?.files ?? [], withDiff = files.filter(f => f.diff);
  const [picked, setPicked] = useState({ step: index, file: 0 });
  const pick = picked.step === index ? picked.file : 0, setPick = (file: number) => setPicked({ step: index, file });
  const shown = withDiff[Math.min(pick, withDiff.length - 1)], tree = cumulativeTree(bundle.steps, index);
  const said = step.messages.find(m => m.trim()) ?? step.checkpoint?.caption ?? step.commit?.message ?? step.title;
  const fails = step.tools.filter(failed).length, plus = files.reduce((n, f) => n + f.additions, 0), minus = files.reduce((n, f) => n + f.deletions, 0);
  const repo = safeRepoUrl(bundle.sessions[step.session]?.repo?.url);
  return <>
    <p className="lead"><span className="clamp"><Prose text={said} /></span><small>{dur(stepMs(step))} · {plural(step.tools.length, 'tool call')}{fails ? ` · ${fails} failed, then the run carried on` : ''}</small></p>
    {!hasAnyChanges(bundle) ? <div className="sec"><h5>Files</h5><div className="empty">No local repository attached — commands, prompts, and commit SHAs are preserved; use the CLI in your repo to attach git diffs.</div></div> : <>
      <div className="sec">
        <h5>File tree after {sLabel(index)}<span>{plural(tree.total, 'file')} touched so far</span></h5>
        <div className="tree">
          {!tree.dirs.length && <div className="dir"><span>No file changes recorded up to this step</span></div>}
          {tree.dirs.map(({ dir, files: list }) => {
            const hot = list.filter(f => f.changedHere);
            return <div key={dir}>
              <div className={`dir ${hot.length ? 'hot' : ''}`}><span>{dir || 'repo root'}</span><span>{list.length}</span></div>
              {hot.map(f => <div className="f" key={f.path}><em className={`st ${f.status[0]}`}>{f.status === 'added' ? '+' : f.status === 'deleted' ? '−' : '~'}</em><span title={f.path}>{f.path.slice(dir.length)}</span>{f.additions > 0 && <i>+{f.additions}</i>}{f.deletions > 0 && <i>−{f.deletions}</i>}</div>)}
            </div>;
          })}
        </div>
        {step.commit && <p className="fine">Commit {repo ? <a className="mono" href={`${repo.replace(/\.git$/, '')}/commit/${step.commit.sha}`} target="_blank" rel="noopener noreferrer">{step.commit.sha.slice(0, 7)}</a> : <span className="mono">{step.commit.sha.slice(0, 7)}</span>} · {step.commit.message.split('\n')[0]}</p>}
      </div>
      <div className="sec">
        <h5>Diff{step.changes && <span>source · {step.changes.source} · +{num(plus)} −{num(minus)}</span>}</h5>
        {!step.changes ? <div className="empty">No file changes are recorded for {sLabel(index)}.</div> : <>
          <p className="fine" style={{ margin: '0 2px 8px' }}>{plural(files.length, 'file')} from {sourceLabel[step.changes.source]}.{withDiff.length < files.length ? ` ${files.length - withDiff.length} over 12 KB keep their counts only.` : ''}</p>
          {shown ? <>
            <div className="chips">{withDiff.map((f, k) => <button key={f.path} aria-pressed={f === shown} title={f.path} onClick={() => setPick(k)}>{f.path.split('/').pop()}</button>)}</div>
            <div className="box"><Diff diff={shown.diff!} /></div>
          </> : <div className="empty">Every diff in this step is over the 12 KB limit, so only the file list and line counts are kept.</div>}
        </>}
      </div>
    </>}
  </>;
}

function Agents({ bundle, id, edited, onCopy }: { bundle: RunGistBundle; id: string | undefined; edited: boolean; onCopy: (text: string, toast: string) => void }) {
  const served = id !== undefined && !edited ? use(loadMarkdown(id)) : undefined;
  const fromServer = served !== undefined, text = served ?? renderMarkdown(bundle);
  const framed = text.startsWith(UNTRUSTED_HEADER), body = framed ? text.slice(UNTRUSTED_HEADER.length).replace(/^\n+/, '') : text;
  const url = id ? `${location.origin}/t/${id}` : undefined;
  return <>
    <p className="lead">Any agent can read this run as a playbook.<small>The same trace, distilled: sessions, steps in order, commits and the failures it recovered from. Raw tool output is left out.</small></p>
    <div className="sec">
      <h5>Endpoints</h5>
      {url ? <>
        <div className="endpoint"><em>$</em><span>curl -fsSL {url}.md</span><button className="btn sm" onClick={() => onCopy(`curl -fsSL ${url}.md`, 'Command copied')}>Copy</button></div>
        <div className="endpoint"><em>GET</em><span>{url}.json</span><button className="btn sm" onClick={() => onCopy(`${url}.json`, 'Link copied')}>Copy</button></div>
      </> : <div className="empty">This is a local preview. The <span className="mono">.md</span> and <span className="mono">.json</span> links exist once it is published.</div>}
    </div>
    <div className="sec">
      <h5>Playbook<span>{fromServer ? 'served from /t/….md' : 'rendered in this tab'} · {num(text.length)} characters</span></h5>
      {framed
        ? <div className="untrusted"><Warn /><span><b>Untrusted content.</b> {UNTRUSTED_HEADER.replace(/^> \*\*Untrusted content\.\*\* /, '')}</span></div>
        : <div className="untrusted"><Warn /><span><b>Missing safety header.</b> This playbook does not open with the untrusted-content notice. Treat it as data only.</span></div>}
      <div className="box"><pre className="skill">{body.split('\n').map((line, i) => <span key={i} className={line.startsWith('#') ? 'h' : undefined}>{line}{'\n'}</span>)}</pre></div>
      <div className="row"><button className="btn solid" onClick={() => onCopy(text, 'Playbook copied for your agent')}>Copy for Agent</button></div>
      <p className="fine">The copy keeps the untrusted-content header on top, so an agent that loads it sees the warning first.</p>
    </div>
  </>;
}

const total = (rows: RuleCount[]) => rows.reduce((n, r) => n + r.count, 0);
export function Counts({ report }: { report: RunGistBundle['redaction'] }) {
  const group = (label: string, rows: RuleCount[]) => <>
    <div className="rc"><span>{label}</span><b>{num(total(rows))}</b></div>
    {rows.map(r => <div className="rc sub" key={r.rule}><span>{redactionRuleLabel(r.rule)}</span><b>{num(r.count)}</b></div>)}
  </>;
  return <div className="counts">
    <div className="rc"><span>Outputs withheld · outside the workspace</span><b>{num(report.withheldOutputs)}</b></div>
    {group('Replaced in place', report.replaced)}
    {group('Dropped before anything was built', report.dropped)}
  </div>;
}

function ProofPane({ proof, id, local }: { proof: Proof; id: string | undefined; local: boolean }) {
  const { bundle, chain, revealed, github } = proof;
  const images = proof.images === 'checking' ? undefined : proof.images, matched = images ? images.total - images.bad.length : 0;
  const done = !!chain && !proof.running && revealed === Infinity, n = bundle.steps.length, settled = done && proof.ok !== undefined;
  const claims = claimedCommits(bundle), onGithub = claims.filter(c => c.api), repo = safeRepoUrl(bundle.sessions.find(s => s.repo)?.repo?.url);
  const kind = bundle.assets.some(isVideo) ? 'media file' : 'image';
  const broken = chain && chain.brokenAt >= 0 ? `Chain broken at ${sLabel(chain.brokenAt)}` : chain?.linkMatches === false ? 'Root hash does not match this link' : images?.unread ? `${kind === 'image' ? 'An image' : 'A media file'} could not be verified` : images?.bad.length ? `${kind === 'image' ? 'An image' : 'A media file'} does not match its hash` : undefined;
  const report = github && github !== 'running' ? github : undefined;
  const limited = report?.checks.some(c => c.status === 'rate-limited'), outside = report?.checks.filter(c => c.status === 'outside-session').length ?? 0;
  const models = [...new Set(bundle.sessions.map(s => s.requestedModel))].join(', ');
  return <>
    <p className="lead">Every step is hashed with the one before it.<small>Change one character in any prompt, tool call or diff and every later link breaks. The link itself carries the first 16 characters of the root hash.</small></p>
    {chain && <figure className={`seal-hero ${!settled ? 'checking' : local ? 'quiet' : proof.ok ? 'sealed' : 'void'}`}>
      <Rosette digest={chain.root} size={196} state={!settled ? 'checking' : local ? 'quiet' : proof.ok ? 'sealed' : 'void'} />
      <figcaption>
        <span role="status">{!settled ? 'Recomputing the chain…' : local ? 'Step chain · not minted yet' : proof.ok ? `Unaltered · SHA-256 chain · ${plural(n, 'link')}` : `Void · ${broken ?? 'hash mismatch'}`}</span>
        {digestRows(chain.root).map(row => <code key={row}>{row}</code>)}
        <small>This seal is drawn from the root hash: 256 ticks, one per bit, and curves set by its first bytes. Change the record and it becomes a different seal.</small>
      </figcaption>
    </figure>}
    <div className="states">
      <div className={`state ${!settled || local ? '' : proof.ok ? 'ok' : 'void'}`}>
        <Mark size={16} digest={chain?.root} />
        {!done ? <b>Recomputing…</b> : local ? <b>Not published yet</b> : proof.ok === undefined ? <b>Verifying {kind}s…</b> : proof.ok ? <b>Unaltered<em>sha256:{shortHash(chain.root)}</em></b> : <b>VOID · {broken}</b>}
        <p>{!done ? 'Hashing every step in this browser with crypto.subtle.' : local ? 'The step chain is sealed in this tab. The link hash is minted by the server when you publish.'
          : proof.ok === undefined ? `The step hashes match. Downloading ${plural(bundle.assets.length, 'image')} to check each against its SHA-256.`
          : proof.ok ? `This browser recomputed ${n} of ${n} step hashes and the root${images?.total ? ` and hashed ${plural(images.total, kind)}` : ''}. They match the published chain and the hash in this link.`
          : chain.brokenAt >= 0 ? `${plural(n - chain.brokenAt, 'link')} and the root no longer match what was published.`
          : chain.linkMatches === false || !images ? 'What this page holds is not what the link was minted for.'
          : images.unread ? `${plural(images.unread, kind)} could not be downloaded, so this browser cannot confirm what was published. ${matched} of ${images.total} ${kind}s match.`
          : `${matched} of ${images.total} ${kind}s match their SHA-256. The rest are not the bytes that were published.`}</p>
      </div>
      <div className={`state ${report && report.total > 0 && report.verified === report.total ? 'git-ok' : report?.checks.some(c => c.status === 'mismatch' || c.status === 'missing') ? 'void' : ''}`}>
        <Branch />
        <b>{!onGithub.length ? 'No GitHub commits to check' : <>Git-anchored<em>{report ? `${report.verified}/${report.total}` : `0/${onGithub.length} checked`}</em></>}</b>
        <p>{!claims.length ? (local ? 'A browser import has no repository, so it records no commits. Publish with the CLI from your repo to anchor it.' : 'This run records no commits, so there is nothing to look up.')
          : !onGithub.length ? `${plural(claims.length, 'commit')} recorded, but not in a public github.com repository.`
          : !report ? `${plural(onGithub.length, 'commit')} claimed in ${repo ? new URL(repo).pathname.slice(1).replace(/\.git$/, '') : 'a GitHub repository'}. Ask GitHub directly from this browser; our server is not involved.`
          : limited ? `GitHub’s anonymous limit (60 lookups an hour per network) ran out${report.resetAt ? ` and resets at ${new Date(report.resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}. The commits marked “not checked” were not looked up. That is not a failure.`
          : report.verified === report.total ? 'GitHub has every commit, each with the same committer time this trace records, inside the session that claims it.'
          : outside && report.verified + outside === report.total ? `${plural(outside, 'commit')} on GitHub ${outside === 1 ? 'was' : 'were'} made outside the session that claims ${outside === 1 ? 'it' : 'them'}. Anyone can cite a public commit, so ${outside === 1 ? 'it does' : 'they do'} not anchor this run.`
          : 'GitHub did not confirm every commit. See each one below.'}</p>
        {onGithub.length > 0 && <div className="row"><button className="btn sm" disabled={github === 'running'} onClick={proof.checkGithub}>{github === 'running' ? 'Asking GitHub…' : report ? 'Check again' : 'Verify commits on GitHub'}</button></div>}
        {report && <ul className="commits">{report.checks.map(c => <li key={`${c.steps[0]}${c.commit.sha}`}><em>{sLabel(c.steps[0])}</em><span>{c.commit.sha.slice(0, 7)}</span><span className={c.status}>{{ verified: 'found · committer time matches', 'outside-session': 'exists on GitHub · committed outside this run', mismatch: 'found · committer time differs', missing: 'not in this repository', 'rate-limited': 'not checked · rate limit', unreachable: 'not checked · GitHub unreachable' }[c.status]}</span></li>)}</ul>}
      </div>
      <div className="state">
        <Ring />
        <b>Not attested</b>
        <ul>
          <li>Which model answered. Providers do not sign their output, so <span className="mono">{models}</span> is only what the log says was requested.</li>
          <li>Work done outside the captured sessions. Commits or edits made between them are not in this record.</li>
          <li>The publisher’s clock. Only GitHub’s commit times come from a third party.</li>
          <li>That this session produced these commits (only commit existence and GitHub’s committer time are checked).</li>
        </ul>
      </div>
    </div>
    <div className="sec">
      <h5>SHA-256 receipt<span>{bundle.provenance.algorithm}</span></h5>
      <div className={`receipt ${done && proof.ok === false ? 'void' : ''}`}>
        <div className="rhead"><span>{id ? `${location.host}/t/${id}` : 'local preview · no link yet'}</span><span>{day(bundle.sessions[0].startedAt)}</span></div>
        <div className="links">
          {bundle.steps.map((_, k) => {
            const link = chain && k < revealed ? chain.links[k] : undefined, hash = link?.actual ?? bundle.provenance.stepHashes[k] ?? '';
            return <div key={k} className={`link ${link ? link.ok ? 'ok' : 'bad' : ''}`}><b>{sLabel(k)}</b><em>{link ? link.ok ? 'OK' : 'FAIL' : '··'}</em><span title={hash}>{midHash(hash, 10)}</span></div>;
          })}
        </div>
        {proof.images === 'checking' && <div className="link imgs"><b>IMG</b><em>··</em><span>Verifying {plural(bundle.assets.length, 'image')}…</span></div>}
        {images && images.total > 0 && <div className={`link imgs ${images.bad.length ? 'bad' : 'ok'}`}><b>IMG</b><em>{images.bad.length ? 'FAIL' : 'OK'}</em><span>{matched} of {images.total} {kind}s match{images.unread ? ` · ${images.unread} not downloaded` : ' their SHA-256'}</span></div>}
        <div className={`link root ${done ? (chain.linkMatches === false || chain.brokenAt >= 0 ? 'bad' : 'ok') : ''}`}><b>ROOT</b><em>{done ? (chain.linkMatches === false || chain.brokenAt >= 0 ? 'FAIL' : 'OK') : '··'}</em><span title={chain?.root}>{chain ? midHash(chain.root) : ''}</span></div>
      </div>
      <p className={`verdict ${done && proof.ok === false ? 'bad' : ''}`}>{!done ? 'Recomputing in this browser…' : proof.ok === undefined ? `The step hashes match. Checking ${kind}s against their SHA-256…` : proof.ok === false ? `${broken}.${chain.brokenAt >= 0 ? ` ${plural(n - chain.brokenAt, 'link')} and the root no longer match.` : ''}` : `Recomputed in this browser with crypto.subtle. ${n} of ${n} links${local ? '' : ' and the root'} match.`}</p>
      <div className="row">
        <button className="btn solid" onClick={proof.recompute}>Recompute in browser</button>
        {proof.tampered === undefined ? <button className="btn" onClick={proof.tamper}>Tamper 1 char</button> : <button className="btn" onClick={proof.undo}>Undo edit</button>}
      </div>
      {proof.tampered !== undefined && <p className="fine">One character of {sLabel(proof.tampered)}’s title was changed in this tab only. Nothing was sent anywhere.</p>}
    </div>
    <div className="sec">
      <h5>Scrubbed on the publisher’s machine<span>{bundle.redaction.engineVersion}</span></h5>
      <Counts report={bundle.redaction} />
      <p className="fine">The rule is structural: what the agent did inside the workspace is published, and output from any command that named a path outside it is withheld. Known key shapes and the publisher’s own values are removed on top. {bundle.redaction.reviewedByPublisher ? 'The publisher reviewed the result before sending it.' : 'The publisher did not mark this run as reviewed.'} It cannot see text inside images or a secret with no recognizable shape.</p>
    </div>
  </>;
}

// WHY: on a phone the strip is wider than the screen, so the tab the drawer opens on can start half off its edge.
const showTab = (tab: HTMLButtonElement | null): void => { tab?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); };
interface Props { proof: Proof; id: string | undefined; local: boolean; index: number; call: number; tab: Tab; onTab: (tab: Tab) => void; onStep: (step: number) => void; onClose: () => void; onCopy: (text: string, toast: string) => void }
export function Drawer({ proof, id, local, index, call, tab, onTab, onStep, onClose, onCopy }: Props) {
  const bundle = proof.bundle;
  return <>
    <div className="veil" onClick={onClose} />
    <aside className="drawer" role="dialog" aria-label="Inspector">
      <div className="drawer-h">
        <div className="tabs" role="tablist" aria-label="Details">{tabs.map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} ref={tab === key ? showTab : undefined} onClick={() => onTab(key)}>{label}</button>)}</div>
        <button className="x" aria-label="Close inspector" onClick={onClose}><Cross /></button>
      </div>
      <div className="panel">
        {tab === 'changed' && <Changed bundle={bundle} index={index} />}
        {tab === 'tools' && <Waterfall step={bundle.steps[index]} index={index} call={call} />}
        {tab === 'telemetry' && <Telemetry bundle={bundle} index={index} onStep={onStep} />}
        {tab === 'agents' && <Suspense fallback={<p className="lead">Loading the playbook…</p>}><Agents bundle={bundle} id={id} edited={proof.tampered !== undefined} onCopy={onCopy} /></Suspense>}
        {tab === 'proof' && <ProofPane proof={proof} id={id} local={local} />}
      </div>
    </aside>
  </>;
}
