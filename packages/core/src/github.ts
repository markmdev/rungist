import type { RunGistBundle, RunStep, SourceSession } from './schema.js';

export function githubCommitUrl(repoUrl: string, sha: string): string | undefined {
  let repo: URL;
  try { repo = new URL(repoUrl); } catch (error) { if (error instanceof TypeError) return; throw error; }
  const path = repo.pathname.replace(/\.git\/?$/, '').replace(/\/$/, '');
  if (repo.hostname !== 'github.com' || repo.port || !/^\/[\w.-]+\/[\w.-]+$/.test(path) || path.split('/').some(p => p === '.' || p === '..')) return;
  return `https://api.github.com/repos${path}/commits/${sha}`;
}
type Commit = NonNullable<RunStep['commit']>;
export type GitHubCommitStatus = 'verified' | 'mismatch' | 'outside-session';

function matchesMetadata(json: unknown, commit: Commit): boolean {
  const found = json as { sha?: unknown; commit?: { committer?: { date?: unknown } } } | null;
  const date = found?.commit?.committer?.date;
  return found?.sha === commit.sha && typeof date === 'string' && Date.parse(date) === Date.parse(commit.committedAt);
}

function inSession(commit: Commit, session: SourceSession | undefined): boolean {
  if (!session) return false;
  const time = Date.parse(commit.committedAt);
  return time >= Date.parse(session.startedAt) - 120_000 && time <= Date.parse(session.endedAt) + 120_000;
}

export function githubCommitStatus(json: unknown, step: RunStep, bundle: Pick<RunGistBundle, 'sessions'>): GitHubCommitStatus {
  if (!step.commit || !matchesMetadata(json, step.commit)) return 'mismatch';
  return inSession(step.commit, bundle.sessions[step.session]) ? 'verified' : 'outside-session';
}

const anchoredClaims = new WeakMap<Commit, boolean>();

export function registerGithubClaims(bundle: RunGistBundle): void {
  const groups = new Map<string, { commits: Commit[]; inWindow: boolean }>();
  for (const step of bundle.steps) {
    const commit = step.commit;
    if (!commit) continue;
    const session = bundle.sessions[step.session];
    const inWindow = inSession(commit, session);
    const api = session?.repo && githubCommitUrl(session.repo.url, commit.sha);
    if (!api) { anchoredClaims.set(commit, inWindow); continue; }
    const key = `${api}/${commit.committedAt}`;
    const group = groups.get(key) ?? { commits: [], inWindow: true };
    group.commits.push(commit);
    group.inWindow &&= inWindow;
    groups.set(key, group);
  }
  for (const { commits, inWindow } of groups.values()) for (const commit of commits) anchoredClaims.set(commit, inWindow);
}

export function githubCommitMatches(json: unknown, commit: Commit): boolean {
  return anchoredClaims.get(commit) !== false && matchesMetadata(json, commit);
}
