import { agentName, cacheReadShare, redactionRuleLabel, traceFacts } from './facts.js';
import type { TraceFacts } from './facts.js';
import { cell } from './markdown.js';
import { canonicalJson, makeTraceId, parseTraceUrl, sha256, verifyBundleProvenance } from './provenance.js';
import { pullRequestName } from './pullrequest.js';
import type { PullRequestMatch } from './pullrequest.js';
import type { FileChange, RuleCount, RunGistBundle } from './schema.js';

export const RECEIPT_MARKER = '<!-- rungist-receipt -->';
const LISTED = 30;
export interface ReceiptOptions { url?: string; github?: { verified: number; total: number }; pullRequest?: PullRequestMatch }
export interface PrReceipt {
  title: string; summary: string; url?: string;
  seal: { ok: boolean; rootHash: string; links: number; linkMatches?: boolean };
  facts: TraceFacts; agents: string[];
  commits: { sha: string; subject: string; step: number }[];
  files: Pick<FileChange, 'path' | 'status' | 'additions' | 'deletions'>[];
  replaced: RuleCount[]; dropped: RuleCount[];
  github?: { verified: number; total: number }; pullRequest?: PullRequestMatch;
}
export async function buildPrReceipt(bundle: RunGistBundle, options: ReceiptOptions = {}): Promise<PrReceipt> {
  const rootHash = await sha256(canonicalJson(bundle)), link = options.url === undefined ? undefined : parseTraceUrl(options.url);
  const linkMatches = options.url === undefined ? undefined : link !== undefined && makeTraceId(bundle.title, rootHash) === link.id;
  const commits = new Map<string, PrReceipt['commits'][number]>(), files = new Map<string, PrReceipt['files'][number]>();
  for (const step of bundle.steps) {
    if (step.commit && !commits.has(step.commit.sha)) commits.set(step.commit.sha, { sha: step.commit.sha, subject: step.commit.message.split(/\r?\n/, 1)[0], step: step.index });
    for (const file of step.changes?.files ?? []) {
      const seen = files.get(file.path);
      files.set(file.path, { path: file.path, status: !seen ? file.status : file.status === 'deleted' ? 'deleted' : seen.status === 'deleted' ? 'modified' : seen.status, additions: (seen?.additions ?? 0) + file.additions, deletions: (seen?.deletions ?? 0) + file.deletions });
    }
  }
  return {
    title: bundle.title, summary: bundle.summary, ...(link && linkMatches ? { url: `${link.origin}/t/${link.id}` } : {}),
    seal: { ok: await verifyBundleProvenance(bundle) && linkMatches !== false, rootHash, links: bundle.steps.length, ...(linkMatches === undefined ? {} : { linkMatches }) },
    facts: traceFacts(bundle), agents: [...new Set(bundle.sessions.map(s => `${agentName(s.agent)} on ${s.requestedModel}`))],
    commits: [...commits.values()], files: [...files.values()].sort((a, b) => b.additions + b.deletions - a.additions - a.deletions || (a.path < b.path ? -1 : 1)),
    replaced: bundle.redaction.replaced, dropped: bundle.redaction.dropped,
    ...(options.github ? { github: options.github } : {}), ...(options.pullRequest ? { pullRequest: options.pullRequest } : {}),
  };
}

const num = (n: number): string => n.toLocaleString('en-US');
const count = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
const text = (s: string): string => cell(s).replace(/@/g, '&#64;');
const mark = { added: '+', modified: '~', deleted: '−' } as const;
export function sealLine(seal: PrReceipt['seal']): string {
  if (seal.linkMatches === false) return 'VOID. The record does not hash to the ID in its link.';
  if (!seal.ok) return 'VOID. The step hashes do not recompute, so the record was edited after it was sealed.';
  return `Unaltered. ${num(seal.links)} of ${num(seal.links)} step hashes recompute${seal.linkMatches ? ' and the root matches the link' : ''}.`;
}
export function scrubLine({ scrub }: TraceFacts): string {
  const parts = [
    scrub.secrets ? count(scrub.secrets, 'secret') : '', scrub.identities ? count(scrub.identities, 'email or publisher value', 'emails and publisher values') : '',
    scrub.paths ? `${count(scrub.paths, 'path')} rewritten` : '', scrub.withheldOutputs ? `${count(scrub.withheldOutputs, 'outside-workspace output')} withheld` : '',
    scrub.dropped ? `${count(scrub.dropped, 'private record')} dropped` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing matched a scrubbing rule';
}
export function pullRequestLine(match: PullRequestMatch): string {
  const name = pullRequestName(match.pr), total = match.commits.length;
  if (!total) return `${name} lists no commits`;
  return `${num(match.matched)} of ${num(total)}${match.truncated ? '+' : ''} commits in ${name} are recorded in this run${match.traceOnly ? ` · ${count(match.traceOnly, 'run commit')} not in the pull request` : ''}`;
}
const tokenLine = (u: TraceFacts['usage'], unreported: TraceFacts['unreported']): string => ([['cacheReadTokens', 'cache read'], ['freshInputTokens', 'fresh input'], ['outputTokens', 'output']] as const)
  .map(([key, label]) => `${unreported.includes(key) ? 'not recorded' : num(u[key])} ${label}`).join(' · ');
export interface ReceiptRow { check: string; result: string; code?: string; autolinks?: true }
export function receiptRows(r: PrReceipt): ReceiptRow[] {
  const { facts } = r, rows: ReceiptRow[] = [{ check: 'Hash chain', result: sealLine(r.seal), code: `sha256:${r.seal.rootHash}` }];
  if (r.pullRequest) rows.push({ check: 'Pull request', result: pullRequestLine(r.pullRequest), autolinks: true });
  rows.push({ check: 'Commits', result: !facts.commits ? 'None recorded in this run' : `${num(facts.commits)} recorded${r.github ? ` · ${num(r.github.verified)} of ${num(r.github.total)} found on GitHub with the same committer time` : ''}` });
  rows.push({ check: 'Scrubbed before publish', result: scrubLine(facts) });
  if (facts.nexus) {
    const u = facts.nexus.usage, share = cacheReadShare(u);
    rows.push({ check: 'Fireworks Nexus', result: `${share ? `${share} of input tokens were cache reads · ` : ''}${tokenLine(u, facts.nexus.unreported)} · requested ${facts.nexus.models.join(', ')}` });
  } else rows.push({ check: 'Tokens', result: tokenLine(facts.usage, facts.unreported) });
  if (facts.files) rows.push({ check: 'Files touched', result: `${count(facts.files, 'file')} · +${num(facts.additions)} −${num(facts.deletions)}` });
  return rows;
}
export function formatPrReceipt(r: PrReceipt): string {
  const { facts } = r, rows = receiptRows(r);
  const title = `**${text(r.title)}**`;
  const lines = [RECEIPT_MARKER, `### HowICooked receipt · ${r.seal.ok ? 'Unaltered' : 'VOID'}`, '',
    `${r.url ? `[${title}](${r.url})` : title} · ${count(facts.steps, 'step')} · ${count(facts.sessions, 'session')} · ${r.agents.map(text).join(', ')}`, '',
    '| Check | Result |', '| --- | --- |', ...rows.map(row => `| ${row.check} | ${row.autolinks ? row.result : text(row.result)}${row.code ? ` \`${row.code}\`` : ''} |`)];
  const fold = (summary: string, body: string[]) => lines.push('', `<details><summary>${summary}</summary>`, '', ...body, '', '</details>');
  if (r.pullRequest?.commits.length) fold(`Pull request commits (${num(r.pullRequest.commits.length)})`, ['| Commit | Subject | In this run |', '| --- | --- | --- |',
    ...r.pullRequest.commits.slice(0, LISTED).map(c => `| \`${c.sha.slice(0, 7)}\` | ${text(c.subject) || '—'} | ${c.step === undefined ? 'No' : `Yes, step ${c.step + 1}`} |`),
    ...(r.pullRequest.commits.length > LISTED ? [`| | ${num(r.pullRequest.commits.length - LISTED)} more | |`] : [])]);
  if (r.commits.length) fold(`Commits recorded in the run (${num(r.commits.length)})`, ['| Step | Commit | Subject |', '| ---: | --- | --- |',
    ...r.commits.slice(0, LISTED).map(c => `| ${c.step + 1} | \`${c.sha.slice(0, 7)}\` | ${text(c.subject) || '—'} |`),
    ...(r.commits.length > LISTED ? [`| | | ${num(r.commits.length - LISTED)} more |`] : [])]);
  if (r.files.length) fold(`Files touched (${num(r.files.length)})`, ['| | File | Lines |', '| --- | --- | ---: |',
    ...r.files.slice(0, LISTED).map(f => `| ${mark[f.status]} | ${text(f.path)} | +${num(f.additions)} −${num(f.deletions)} |`),
    ...(r.files.length > LISTED ? [`| | ${num(r.files.length - LISTED)} more | |`] : [])]);
  if (r.replaced.length || r.dropped.length || facts.scrub.withheldOutputs) fold('What was scrubbed', ['| Rule | Count |', '| --- | ---: |',
    ...(facts.scrub.withheldOutputs ? [`| Tool outputs withheld (named a path outside the workspace) | ${num(facts.scrub.withheldOutputs)} |`] : []),
    ...[...r.replaced, ...r.dropped].map(row => `| ${text(redactionRuleLabel(row.rule))} | ${num(row.count)} |`)]);
  fold('Not attested', ['- Which model answered each call. Providers do not sign output, so the model names are what the log says was requested.',
    '- Work done outside the captured sessions.', '- That the session produced these commits. Only commit existence and GitHub’s committer time can be checked.']);
  if (r.url) lines.push('', `**[Replay Agent Run](${r.url})** · [JSON](${r.url}.json) · [Agent playbook](${r.url}.md)`, '',
    `<sub>Check it yourself: <code>rungist verify ${r.url} --github</code>. The chain is tamper-evident against the hash in the link. It is not a signature.</sub>`);
  return lines.join('\n') + '\n';
}
export async function renderPrComment(bundle: RunGistBundle, options: ReceiptOptions = {}): Promise<string> {
  return formatPrReceipt(await buildPrReceipt(bundle, options));
}
