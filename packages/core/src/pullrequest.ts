import type { RunGistBundle } from './schema.js';

export interface PullRequestRef { owner: string; repo: string; number: number }
export const PULL_REQUEST_PAGE = 100;
export function parsePullRequestUrl(value: string): PullRequestRef | undefined {
  const found = value.trim().match(/^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([\w.-]{1,100})\/pull\/([1-9]\d{0,9})(?:[/?#].*)?$/);
  if (!found || found[2] === '.' || found[2] === '..') return;
  return { owner: found[1], repo: found[2], number: Number(found[3]) };
}
export const pullRequestApiUrl = (pr: PullRequestRef): string => `https://api.github.com/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
export const pullRequestCommitsApiUrl = (pr: PullRequestRef): string => `${pullRequestApiUrl(pr)}/commits?per_page=${PULL_REQUEST_PAGE}`;
export const pullRequestName = (pr: PullRequestRef): string => `${pr.owner}/${pr.repo}#${pr.number}`;

export interface PullRequestCommit { sha: string; subject: string; step?: number }
export interface PullRequestMatch { pr: PullRequestRef; commits: PullRequestCommit[]; matched: number; traceOnly: number; truncated: boolean }
export function matchPullRequest(bundle: Pick<RunGistBundle, 'steps'>, pr: PullRequestRef, listed: unknown): PullRequestMatch | undefined {
  if (!Array.isArray(listed)) return;
  const recorded = new Map<string, number>();
  for (const step of bundle.steps) if (step.commit && !recorded.has(step.commit.sha)) recorded.set(step.commit.sha, step.index);
  const commits: PullRequestCommit[] = [];
  for (const row of listed as { sha?: unknown; commit?: { message?: unknown } }[]) {
    if (typeof row?.sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.sha)) return;
    const message = row.commit?.message, step = recorded.get(row.sha);
    commits.push({ sha: row.sha, subject: typeof message === 'string' ? message.split(/\r?\n/, 1)[0].slice(0, 200) : '', ...(step === undefined ? {} : { step }) });
  }
  const inPr = new Set(commits.map(c => c.sha));
  return { pr, commits, matched: commits.filter(c => c.step !== undefined).length, traceOnly: [...recorded.keys()].filter(sha => !inPr.has(sha)).length, truncated: commits.length >= PULL_REQUEST_PAGE };
}
