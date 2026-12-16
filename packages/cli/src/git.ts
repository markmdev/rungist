import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { MAX_DIFF_BYTES, byteLength, isSafeRepoUrl } from '@rungist/core';
import type { RunStep } from '@rungist/core';

export class CliError extends Error {}
export const isErrno = (error: unknown, ...codes: string[]): boolean => error instanceof Error && codes.includes(String((error as NodeJS.ErrnoException).code));
const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const isCommit = (s: unknown): s is string => typeof s === 'string' && shaPattern.test(s);
export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', repo, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 24 * 1024 * 1024,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_TERMINAL_PROMPT: '0' },
  });
}
export function maybeGit(repo: string, ...args: string[]): string | undefined {
  try { return git(repo, ...args).trim(); }
  catch (error) { if (error instanceof Error && typeof (error as { status?: unknown }).status === 'number') return; throw error; }
}
export function repoRoot(repo: string): string {
  const root = maybeGit(repo, 'rev-parse', '--show-toplevel');
  if (!root) throw new CliError('A Git working tree is required.');
  return realpathSync(root);
}
export function repoUrl(remote: string | undefined): string | undefined {
  if (!remote) return;
  const ssh = remote.match(/^(?:git@|ssh:\/\/git@)([a-z0-9.-]+)[:/]([\w./-]+)$/i);
  const url = ssh ? `https://${ssh[1]}/${ssh[2]}` : remote;
  if (!isSafeRepoUrl(url)) return;
  return url.replace(/\.git\/?$/, '').replace(/\/$/, '');
}
export function commitInfo(repo: string, hinted: string): NonNullable<RunStep['commit']> | undefined {
  if (!/^[0-9a-f]{7,64}$/.test(hinted)) return;
  const fresh = maybeGit(repo, 'show', '-s', '--no-notes', '--no-show-signature', '--format=%H%x00%cI%x00%s', `${hinted}^{commit}`, '--');
  if (!fresh) return;
  const [sha, date, message] = fresh.split('\0');
  if (isCommit(sha) && Number.isFinite(Date.parse(date))) return { sha, message: message ?? '', committedAt: new Date(date).toISOString() };
}
export function gitChanges(repo: string, current: string, previous?: string): RunStep['changes'] {
  if (!isCommit(current) || (previous !== undefined && !isCommit(previous))) throw new CliError('Invalid Git revision.');
  const base = previous ?? maybeGit(repo, 'rev-parse', '--verify', `${current}^`);
  if (base === current) return;
  const flags = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
  const args = base ? ['diff', ...flags] : ['diff-tree', '--root', '-r', '--no-commit-id', ...flags];
  const rev = base ? [`${base}..${current}`] : [current];
  const statuses = git(repo, ...args, '--name-status', '-z', ...rev, '--').split('\0');
  const names = new Map<string, string>();
  for (let i = 0; i + 1 < statuses.length; i += 2) names.set(statuses[i + 1], statuses[i]);
  const files: NonNullable<RunStep['changes']>['files'] = [];
  for (const entry of git(repo, ...args, '--numstat', '-z', ...rev, '--').split('\0')) {
    const row = entry.match(/^(\d+)\t(\d+)\t([^\x00-\x1f]+)$/);
    if (!row) continue;
    const [, a, d, path] = row;
    if (/^(?:[\\/]|~[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) continue;
    const diff = git(repo, ...args, '--patch', ...rev, '--', path);
    const status = names.get(path);
    files.push({ path, status: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified', additions: Number(a), deletions: Number(d), ...(diff && byteLength(diff) <= MAX_DIFF_BYTES ? { diff } : {}) });
  }
  if (files.length) return { source: 'git', files };
}
export function attachGit(repo: string, steps: RunStep[], startBySession: Map<number, string>): void {
  const previous = new Map(startBySession);
  for (const s of steps) {
    if (!s.commit) continue;
    const next = commitInfo(repo, s.commit.sha);
    if (!next || next.sha !== s.commit.sha) throw new CliError('A recorded commit is not available in the local repository.');
    let base = previous.get(s.session);
    if (base && !commitInfo(repo, base)) base = undefined;
    const changes = gitChanges(repo, next.sha, base);
    if (changes) s.changes = changes;
    previous.set(s.session, next.sha);
  }
}
