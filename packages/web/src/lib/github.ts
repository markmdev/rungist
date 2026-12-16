import { githubCommitMatches, githubCommitUrl } from '@rungist/core';
import type { RunGistBundle, RunStep } from '@rungist/core';

export type CommitStatus = 'verified' | 'mismatch' | 'missing' | 'rate-limited' | 'unreachable';
export interface Claim { step: number; commit: NonNullable<RunStep['commit']>; api: string | undefined }
export interface CommitCheck extends Claim { status: CommitStatus }
export interface GithubReport { checks: CommitCheck[]; verified: number; total: number; resetAt: number | undefined }

export function claimedCommits(bundle: RunGistBundle): Claim[] {
  const seen = new Set<string>(), claims: Claim[] = [];
  for (const [step, s] of bundle.steps.entries()) {
    if (!s.commit) continue;
    const repo = bundle.sessions[s.session]?.repo?.url;
    const api = repo ? githubCommitUrl(repo, s.commit.sha) : undefined;
    const key = `${api ?? step}/${s.commit.sha}/${s.commit.committedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push({ step, commit: s.commit, api });
  }
  return claims;
}
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export async function verifyCommits(bundle: RunGistBundle, fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<GithubReport> {
  const checks: CommitCheck[] = [];
  let limited = false, resetAt: number | undefined;
  for (const claim of claimedCommits(bundle).filter(c => c.api)) {
    if (limited) { checks.push({ ...claim, status: 'rate-limited' }); continue; }
    let status: CommitStatus;
    try {
      const res = await fetcher(claim.api!, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
        limited = true; status = 'rate-limited';
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        if (Number.isSafeInteger(reset) && reset > 0) resetAt = reset * 1000;
      } else if (res.status === 404 || res.status === 422) status = 'missing';
      else if (!res.ok) status = 'unreachable';
      else status = githubCommitMatches(await res.json(), claim.commit) ? 'verified' : 'mismatch';
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
      status = 'unreachable';
    }
    checks.push({ ...claim, status });
  }
  return { checks, verified: checks.filter(c => c.status === 'verified').length, total: checks.length, resetAt };
}
