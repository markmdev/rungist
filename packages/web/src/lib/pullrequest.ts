import { matchPullRequest, pullRequestCommitsApiUrl } from '@rungist/core';
import type { PullRequestMatch, PullRequestRef, RunGistBundle } from '@rungist/core';

export type PullRequestLookup = { status: 'matched'; match: PullRequestMatch } | { status: 'missing' | 'unreachable' } | { status: 'rate-limited'; resetAt: number | undefined };
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export async function lookupPullRequest(bundle: Pick<RunGistBundle, 'steps'>, pr: PullRequestRef, fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<PullRequestLookup> {
  try {
    const res = await fetcher(pullRequestCommitsApiUrl(pr), { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      return { status: 'rate-limited', resetAt: Number.isSafeInteger(reset) && reset > 0 ? reset * 1000 : undefined };
    }
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) return { status: 'unreachable' };
    const match = matchPullRequest(bundle, pr, await res.json());
    return match ? { status: 'matched', match } : { status: 'unreachable' };
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    return { status: 'unreachable' };
  }
}
