import type { RunStep } from './schema.js';

export function githubCommitUrl(repoUrl: string, sha: string): string | undefined {
  let repo: URL;
  try { repo = new URL(repoUrl); } catch (error) { if (error instanceof TypeError) return; throw error; }
  const path = repo.pathname.replace(/\.git\/?$/, '').replace(/\/$/, '');
  if (repo.hostname !== 'github.com' || repo.port || !/^\/[\w.-]+\/[\w.-]+$/.test(path) || path.split('/').some(p => p === '.' || p === '..')) return;
  return `https://api.github.com/repos${path}/commits/${sha}`;
}
export function githubCommitMatches(json: unknown, commit: NonNullable<RunStep['commit']>): boolean {
  const found = json as { sha?: unknown; commit?: { committer?: { date?: unknown } } } | null;
  const date = found?.commit?.committer?.date;
  return found?.sha === commit.sha && typeof date === 'string' && Date.parse(date) === Date.parse(commit.committedAt);
}
