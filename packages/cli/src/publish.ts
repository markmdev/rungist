import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { canonicalJson, computeStepHashes, describeLeaks, MAX_BUNDLE_BYTES, isOutsideWorkspace, isSafeRepoUrl, newReport, newStep, parseSessionText, redactBundle, scanTraceForLeaks, SessionParseError, sessionCwds, sha256, validateBundle } from '@rungist/core';
import type { ParsedSession, RedactOptions, RunGistBundle, RunStep, ToolCall } from '@rungist/core';
import { inside, readCheckpoints } from './assets.js';
import type { Assets, Checkpoint } from './assets.js';
import { attachGit, CliError, commitInfo, isErrno, maybeGit } from './git.js';

const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const secretName = /KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|DATABASE_URL|CREDENTIAL|PASSWD|(?:^|_)(?:AUTH|PASS|DSN|(?:DB|POSTGRES|REDIS|MONGO(?:DB)?)_URL)(?:_|$)/i;
// WHY: an account name can also be an ordinary word or a function name; the publisher may keep such a value after reviewing it.
export async function publisherLiterals(repo: string, custom: string[], keep: readonly string[] = []): Promise<string[]> {
  const values = [userInfo().username, hostname(), maybeGit(repo, 'config', '--get', 'user.email') ?? '', ...custom];
  for (const [key, value] of Object.entries(process.env)) if (value && secretName.test(key)) values.push(value);
  const entries = await readdir(repo, { withFileTypes: true });
  for (const entry of entries) if (entry.isFile() && (entry.name === '.env' || entry.name.startsWith('.env.'))) {
    const path = join(repo, entry.name);
    if ((await stat(path)).size > 1024 * 1024) throw new CliError('An environment file exceeds 1 MiB; review it before publishing.');
    values.push(...Object.values(parseEnv(await readFile(path, 'utf8'))).filter((s): s is string => !!s));
  }
  return values.filter(value => value && (custom.includes(value) || !keep.includes(value)));
}
async function optionalRead(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (isErrno(error, 'ENOENT')) return; throw error; }
}
async function parseSession(path: string, repo: string): Promise<ParsedSession> {
  const info = await stat(path);
  if (!info.isFile() || info.size > MAX_SESSION_BYTES) throw new CliError('Session must be a regular file no larger than 64 MiB.');
  const bytes = await readFile(path), raw = bytes.toString('utf8');
  let parsed: ParsedSession;
  try { parsed = await parseSessionText(raw, { filename: basename(path), timestamp: info.mtime.toISOString() }); }
  catch (error) {
    if (!(error instanceof SessionParseError)) throw error;
    throw new CliError(`${basename(path)} is not a session this build can read: ${error.message}`);
  }
  parsed.session.rawSha256 = await sha256(bytes);
  // WHY: a session started in another folder records that folder's repository, which is not the one being published.
  const [cwd] = sessionCwds(raw);
  if (parsed.session.repo && cwd && isAbsolute(cwd) && !inside(repo, await realpath(cwd).catch((error: unknown) => { if (isErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES')) return cwd; throw error; }))) delete parsed.session.repo;
  return parsed;
}
async function discover(repo: string): Promise<string> {
  const homes = [join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'), join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')];
  const candidates: { path: string; at: number }[] = [];
  for (const home of homes) {
    try {
      for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl') || entry.parentPath.split(/[\\/]/).includes('subagents')) continue;
        const path = join(entry.parentPath, entry.name), info = await stat(path);
        if (info.size <= MAX_SESSION_BYTES) candidates.push({ path, at: info.mtimeMs });
      }
    } catch (error) { if (!isErrno(error, 'ENOENT')) throw error; }
  }
  for (const candidate of candidates.sort((a, b) => b.at - a.at)) {
    const raw = await optionalRead(candidate.path);
    if (!raw) continue;
    for (const cwd of sessionCwds(raw)) {
      if (!isAbsolute(cwd)) continue;
      let physical: string;
      try { physical = await realpath(cwd); } catch (error) { if (isErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES')) continue; throw error; }
      if (inside(repo, physical)) return candidate.path;
      break;
    }
  }
  throw new CliError('No local session matching this repository was found. Pass a JSONL path explicitly.');
}
async function hasOutsideLink(repo: string, tool: ToolCall, cwd: string | undefined): Promise<boolean> {
  const actualCwd = resolve(repo, cwd ?? '.');
  const samples = `${tool.input}\n${tool.output ?? ''}`;
  const paths = new Set([actualCwd]);
  for (const [, token] of samples.matchAll(/(?:^|[\s"'`=(:,;|>])((?:\\ |[^\s"'`=(:,;|<>\\])+)/gm)) {
    if (/^https?:/.test(token)) continue;
    paths.add(resolve(actualCwd, token.replaceAll('\\ ', ' ')));
  }
  for (const path of paths) {
    if (!inside(repo, path)) continue;
    try {
      const actual = await realpath(path);
      if (!inside(repo, actual)) return true;
    } catch (error) { if (!isErrno(error, 'ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EACCES', 'EINVAL')) throw error; }
  }
  return false;
}
function checkpointSteps(repo: string, parsed: ParsedSession[], checkpoints: Checkpoint[]): void {
  const used = new Set<RunStep>();
  for (const point of checkpoints) {
    const containing = parsed.findLast(p => p.session.startedAt <= point.timestamp && p.session.endedAt >= point.timestamp);
    const nearest = containing ?? parsed.findLast(p => p.session.startedAt <= point.timestamp) ?? parsed[0];
    const fromAgent = nearest.steps.find(s => s.kind === 'checkpoint' && !used.has(s) && s.startedAt <= point.timestamp && point.timestamp <= s.endedAt);
    const step = fromAgent ?? newStep(point.timestamp, 'checkpoint', 'Checkpoint');
    if (!fromAgent) nearest.steps.push(step);
    used.add(step);
    step.title = point.caption;
    step.checkpoint = { caption: point.caption, capturedBy: 'rungist-checkpoint', ...(point.asset ? { asset: point.asset.sha256 } : {}), ...(point.asset && point.video ? { video: point.video.sha256 } : {}), ...(point.tests ? { tests: point.tests } : {}) };
    const commit = commitInfo(repo, point.sha);
    if (commit) step.commit = commit;
  }
}
export interface PublishInput { paths: string[]; repo: string; title?: string; summary?: string; playbook?: string; publicPrompts?: string[]; literals: string[]; keep?: string[] }
function normalizeGitRemote(remote: string | undefined): string | undefined {
  if (!remote) return;
  const ssh = remote.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  const url = ssh ? `https://${ssh[1]}/${ssh[2]}` : remote.replace(/\.git$/, '');
  return isSafeRepoUrl(url) ? url : undefined;
}
export async function makeBundle(input: PublishInput): Promise<{ bundle: RunGistBundle; assets: Assets }> {
  const { repo } = input;
  const repoRemoteUrl = normalizeGitRemote(maybeGit(repo, 'remote', 'get-url', 'origin'));
  const repoBranch = maybeGit(repo, 'rev-parse', '--abbrev-ref', 'HEAD') ?? 'main';
  const paths = input.paths.length ? input.paths : [await discover(repo)];
  const parsed = (await Promise.all(paths.map(path => parseSession(path, repo)))).sort((a, b) => a.session.startedAt.localeCompare(b.session.startedAt));
  const assets: Assets = new Map();
  const checkpoints = await readCheckpoints(repo, assets);
  for (const p of parsed) {
    if (!p.session.repo && repoRemoteUrl) {
      const firstCommit = maybeGit(repo, 'rev-list', '--max-parents=0', 'HEAD')?.split('\n')[0];
      if (firstCommit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(firstCommit)) {
        p.session.repo = { url: repoRemoteUrl, branch: repoBranch, startCommit: firstCommit };
      }
    }
    for (const [step, hint] of p.commitHints) {
      const commit = commitInfo(repo, hint);
      if (commit) step.commit = commit;
    }
  }
  checkpointSteps(repo, parsed, checkpoints);
  const redaction = newReport(), drop = new Map<string, number>();
  const cwds = new WeakMap<ToolCall, string>(), outside = new WeakSet<ToolCall>();
  const startBySession = new Map<number, string>();
  const steps: RunStep[] = [];
  for (const [session, p] of parsed.entries()) {
    const reference = p.session.repo;
    if (reference && commitInfo(repo, reference.startCommit)) startBySession.set(session, reference.startCommit);
    for (const { rule, count } of p.dropped) drop.set(rule, (drop.get(rule) ?? 0) + count);
    for (const step of p.steps) {
      step.session = session; steps.push(step);
      for (const tool of step.tools) {
        const cwd = p.toolCwds.get(tool), evidence = p.unsafeToolEvidence.get(tool);
        if (cwd) cwds.set(tool, cwd);
        if (isOutsideWorkspace(repo, tool.input, [tool.output, evidence].filter(Boolean).join('\n'), cwd) || await hasOutsideLink(repo, tool, cwd)) {
          outside.add(tool);
          if (step.changes?.source === 'tool') delete step.changes;
        }
      }
    }
  }
  redaction.dropped = [...drop].sort(([a], [b]) => a.localeCompare(b)).map(([rule, count]) => ({ rule, count }));
  steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.session - b.session).forEach((s, i) => { s.index = i; });
  attachGit(repo, steps, startBySession);
  if (input.publicPrompts?.length) {
    const prompts = steps.filter(s => s.prompt !== undefined);
    if (prompts.length < input.publicPrompts.length) throw new CliError(prompts.length ? `Only ${prompts.length} prompts are present to replace.` : 'No prompt is present to replace.');
    for (const [i, s] of prompts.entries()) {
      if (i < input.publicPrompts.length) { s.prompt = input.publicPrompts[i]; s.promptEdited = true; }
      else { delete s.prompt; redaction.dropped.push({ rule: 'publisher-prompt-override', count: 1 }); }
    }
  }
  const bundle: RunGistBundle = { schemaVersion: 'rungist.v1', title: input.title ?? 'Coding-agent run', summary: input.summary ?? '', sessions: parsed.map(p => p.session), steps, assets: [...assets.values()].map(a => a.descriptor).sort((a, b) => a.sha256.localeCompare(b.sha256)), redaction, provenance: { algorithm: 'sha256-chain-v1', stepHashes: [] } };
  if (input.playbook) bundle.playbook = { writtenBy: 'publisher', markdown: await readFile(input.playbook, 'utf8') };
  const privacy = { repoRoot: repo, literalValues: await publisherLiterals(repo, input.literals, input.keep) };
  const clean = redactBundle(bundle, privacy, cwds, outside);
  for (const p of clean.sessions) if (p.repo && (!isSafeRepoUrl(p.repo.url) || p.repo.url.includes('[REDACTED]'))) delete p.repo;
  await seal(clean, privacy);
  return { bundle: clean, assets };
}
export async function seal(bundle: RunGistBundle, privacy: RedactOptions): Promise<string> {
  const leaks = scanTraceForLeaks(bundle, privacy);
  if (leaks.length) throw new CliError(`Bundle rejected before sealing. ${describeLeaks(leaks)}. Nothing was written or uploaded.`);
  bundle.provenance.stepHashes = await computeStepHashes(bundle.steps);
  const validation = await validateBundle(bundle);
  if (!validation.ok) throw new CliError(`Bundle rejected: ${validation.error}.`);
  return sha256(canonicalJson(bundle));
}
export async function writeBundle(path: string, bundle: RunGistBundle, hash: string): Promise<void> {
  await writeFile(path, canonicalJson(bundle), { mode: 0o600 });
  await writeFile(`${path}.sha256`, `${hash}\n`, { mode: 0o600 });
}
export async function readBundle(path: string): Promise<RunGistBundle> {
  if ((await stat(path)).size > MAX_BUNDLE_BYTES) throw new CliError('Bundle exceeds the size limit.');
  const expectedRootHash = (await optionalRead(`${path}.sha256`))?.trim();
  if (expectedRootHash !== undefined && !/^[a-f0-9]{64}$/.test(expectedRootHash)) throw new CliError('Invalid expected hash in bundle sidecar.');
  const v = await validateBundle(JSON.parse(await readFile(path, 'utf8')), expectedRootHash ? { expectedRootHash } : {});
  if (!v.ok) throw new CliError(`Verification failed: ${v.error}.`);
  return v.bundle;
}
