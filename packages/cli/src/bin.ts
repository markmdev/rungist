#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { canonicalJson, computeRootHash, githubCommitStatus, githubCommitUrl, isTraceId, makeTraceId, matchPullRequest, MAX_BUNDLE_BYTES, MAX_VIDEO_BYTES, mediaPath, newStep, parsePullRequestUrl, parseTraceUrl, pullRequestCommitsApiUrl, redactBundle, renderPrComment, validateBundle } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { assetFrom, storage, storeAsset } from './assets.js';
import type { Checkpoint } from './assets.js';
import { attachGit, CliError, commitInfo, git, maybeGit, repoRoot } from './git.js';
import { makeBundle, publisherLiterals, readBundle, seal, writeBundle } from './publish.js';

const str = { type: 'string' } as const;
const bool = { type: 'boolean' } as const;
const usage = `Usage: howicooked <checkpoint|publish|backfill|verify|pr-comment|delete>   (rungist is the same command)
  checkpoint <caption...> [--image path] [--video clip.mp4] [--tests pass|fail] [--test-summary text] [--repo dir]
  publish [session ...] [--repo dir] [--title text] [--summary text] [--playbook file]
          [--endpoint url] [--dry-run] [--out file] [--redact-literal value]... [--keep-literal value]... [--public-prompt text]... [--write-trailer]
          [--board slug] [--board-key key]   (the key also reads from RUNGIST_BOARD_KEY)
          Sessions: Codex, Claude Code, Gemini CLI and OpenAI-style .jsonl or .json, or an Aider .md history.
  backfill --repo dir --bundle file [--screenshots sha:path,...] [--videos sha:clip.mp4,...] [--redact-literal value]... [--keep-literal value]... [--out file]
          A video needs a poster image on the same commit. Repeat --public-prompt to replace prompts in order.
          --keep-literal leaves one automatically hidden value (such as an account name that is also an ordinary word) in place.
  verify <url-or-file> [--github]
  pr-comment <url-or-file> [--url public-trace-url] [--pr github-pull-request-url] [--github] [--out file]
  delete <url-or-id> --token manageToken [--endpoint url]`;
function traceParts(value: URL): { id: string; json: URL } {
  const parts = parseTraceUrl(value.href);
  if (!parts) throw new CliError('Invalid trace URL.');
  return { id: parts.id, json: new URL(`/t/${parts.id}.json`, parts.origin) };
}
function urlOf(value: string): URL {
  const u = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.username || u.password || (u.protocol !== 'https:' && !(local && u.protocol === 'http:'))) throw new CliError('Use an HTTPS URL (HTTP is allowed only for loopback).');
  return u;
}
function endpoint(value?: string): URL {
  const raw = value ?? process.env.RUNGIST_ENDPOINT;
  if (!raw) throw new CliError('Set RUNGIST_ENDPOINT or pass --endpoint.');
  const u = urlOf(raw);
  if (u.pathname !== '/' || u.search || u.hash) throw new CliError('The endpoint must be a bare origin.');
  return u;
}
async function request(url: URL, options?: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new CliError(`Request failed (HTTP ${res.status}).`);
  return res;
}
async function limitedText(res: Response): Promise<string> {
  if (Number(res.headers.get('content-length')) > MAX_BUNDLE_BYTES || !res.body) throw new CliError('Invalid or oversized response.');
  const reader = res.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, result = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > MAX_BUNDLE_BYTES) { await reader.cancel(); throw new CliError('Oversized response.'); }
      result += decoder.decode(next.value, { stream: true });
    }
    return result + decoder.decode();
  } finally { reader.releaseLock(); }
}
async function remoteAsset(url: URL): Promise<Uint8Array | undefined> {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_VIDEO_BYTES) {
    await res.body?.cancel();
    return;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > MAX_VIDEO_BYTES) { await reader.cancel(); return; }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}
const githubHeaders = (): Record<string, string> => {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  return { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
};
async function verifyGithub(bundle: RunGistBundle): Promise<number> {
  const found = new Map<string, unknown>();
  for (const s of bundle.steps) {
    if (!s.commit) continue;
    const repoUrl = bundle.sessions[s.session].repo?.url;
    if (!repoUrl) throw new CliError(`Step ${s.index + 1} has no recorded GitHub repository.`);
    const api = githubCommitUrl(repoUrl, s.commit.sha);
    if (!api) throw new CliError('GitHub verification requires a github.com repository.');
    if (!found.has(api)) {
      const response = await request(new URL(api), { headers: githubHeaders() });
      found.set(api, JSON.parse(await limitedText(response)));
    }
    const status = githubCommitStatus(found.get(api), s, bundle);
    if (status === 'outside-session') throw new CliError(`GitHub commit at step ${s.index + 1} is outside the claiming session (outside-session).`);
    if (status === 'mismatch') throw new CliError(`GitHub commit or committer timestamp mismatch at step ${s.index + 1}.`);
  }
  return found.size;
}
async function loadTrace(source: string): Promise<{ bundle: RunGistBundle; id: string | undefined; url: string | undefined }> {
  if (/^https?:\/\//i.test(source)) {
    const parts = traceParts(urlOf(source));
    const body = await limitedText(await request(parts.json));
    const result = await validateBundle(JSON.parse(body), { getAsset: (_, asset) => remoteAsset(new URL(mediaPath(parts.id, asset), parts.json)) });
    if (!result.ok) throw new CliError(`Remote bundle verification failed: ${result.error}.`);
    if (canonicalJson(result.bundle) !== body) throw new CliError('Remote bundle failed canonical/provenance verification.');
    return { bundle: result.bundle, id: parts.id, url: new URL(`/t/${parts.id}`, parts.json).href };
  }
  const candidate = basename(source).replace(/\.json$/, '');
  return { bundle: await readBundle(source), id: isTraceId(candidate) ? candidate : undefined, url: undefined };
}
const needOne = (a: string[], hint: string): string => { if (a.length !== 1) throw new CliError(hint); return a[0]; };

async function main(command: string | undefined, args: string[]): Promise<void> {
  if (!command || command === 'help' || command === '--help' || args.includes('--help')) { console.log(usage); return; }
  if (command === 'checkpoint') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { repo: str, image: str, video: str, tests: str, 'test-summary': str } });
    const caption = positionals.join(' ').trim();
    if (!caption || (values.tests && values.tests !== 'pass' && values.tests !== 'fail') || (values['test-summary'] !== undefined && !values.tests)) throw new CliError('Provide a caption and use --tests pass|fail with --test-summary.');
    const repo = repoRoot(values.repo ?? process.cwd()), head = commitInfo(repo, maybeGit(repo, 'rev-parse', 'HEAD') ?? '');
    if (!head) throw new CliError('Checkpoint requires an existing Git HEAD.');
    const dir = await storage(repo, true);
    const point: Checkpoint = { sha: head.sha, timestamp: new Date().toISOString(), caption };
    if (values.video && !values.image) throw new CliError('A video checkpoint needs --image for its poster frame.');
    if (values.image) { const asset = await assetFrom(values.image); await storeAsset(dir, asset); point.asset = asset.descriptor; }
    if (values.video) { const clip = await assetFrom(values.video, 'video'); await storeAsset(dir, clip); point.video = clip.descriptor; }
    if (values.tests === 'pass' || values.tests === 'fail') point.tests = { status: values.tests, summary: values['test-summary'] ?? '' };
    const name = `${randomUUID()}.json`;
    await writeFile(join(dir, name), canonicalJson(point), { flag: 'wx', mode: 0o600 });
    console.log(`Saved checkpoint ${name} at ${head.sha.slice(0, 12)}${point.video ? ' with image and video' : point.asset ? ' with image' : ''}.`);
    return;
  }
  if (command === 'publish') {
    const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: { repo: str, title: str, summary: str, playbook: str, endpoint: str, 'dry-run': bool, out: str, 'redact-literal': { type: 'string', multiple: true }, 'keep-literal': { type: 'string', multiple: true }, 'public-prompt': { type: 'string', multiple: true }, 'write-trailer': bool, board: str, 'board-key': str } });
    const repo = repoRoot(o.repo ?? process.cwd()), destination = o['dry-run'] ? undefined : endpoint(o.endpoint);
    const boardKey = o['board-key'] ?? (o.board ? process.env.RUNGIST_BOARD_KEY : undefined);
    if (o.board ? !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(o.board) || !boardKey || !/^rgb_[a-f0-9]{64}$/.test(boardKey) : boardKey) throw new CliError('Publishing to a board needs --board <slug> and its key (--board-key or RUNGIST_BOARD_KEY).');
    const { bundle, assets } = await makeBundle({ paths: positionals, repo, ...(o.title !== undefined ? { title: o.title } : {}), ...(o.summary !== undefined ? { summary: o.summary } : {}), ...(o.playbook ? { playbook: o.playbook } : {}), ...(o['public-prompt']?.length ? { publicPrompts: o['public-prompt'] } : {}), literals: o['redact-literal'] ?? [], ...(o['keep-literal']?.length ? { keep: o['keep-literal'] } : {}) });
    const rootHash = await computeRootHash(bundle), id = makeTraceId(bundle.title, rootHash);
    const total = (items: typeof bundle.redaction.dropped) => items.reduce((n, item) => n + item.count, 0);
    console.log(`${bundle.sessions.length} sessions · ${bundle.steps.length} steps · ${assets.size} assets`);
    console.log(`Redaction: ${total(bundle.redaction.dropped)} dropped, ${total(bundle.redaction.replaced)} replaced, ${bundle.redaction.withheldOutputs} outputs withheld.`);
    console.log(`Provenance: ${id}\nrootHash: ${rootHash}`);
    if (o.out) await writeBundle(o.out, bundle, rootHash);
    if (!destination) { console.log('Dry run: nothing uploaded.'); return; }
    for (const [sha, asset] of assets) await request(new URL(`/api/assets/${sha}`, destination), { method: 'PUT', headers: { 'Content-Type': asset.descriptor.mediaType }, body: asset.bytes });
    const res = await request(new URL('/api/traces', destination), { method: 'POST', headers: { 'Content-Type': 'application/json', ...(o.board && boardKey ? { 'X-Board-Slug': o.board, 'X-Board-Token': boardKey } : {}) }, body: canonicalJson(bundle) });
    const result = JSON.parse(await limitedText(res));
    if (result?.rootHash !== rootHash || result.id !== id || typeof result.manageToken !== 'string' || !/^[\w.-]{16,256}$/.test(result.manageToken)) throw new CliError('The server returned invalid publication metadata.');
    const url = new URL(`/t/${id}`, destination).href;
    console.log(`${url}\nJSON: ${url}.json\nMarkdown: ${url}.md\nmanageToken (shown once): ${result.manageToken}`);
    if (o.board && result.board?.slug !== o.board) throw new CliError('The run was published, but the server did not add it to the board.');
    if (o.board) console.log(`Board: ${new URL(`/b/${o.board}`, destination).href}`);
    if (o['write-trailer']) git(repo, 'notes', '--ref=rungist', 'append', '-m', `RunGist: ${url}`, 'HEAD');
    return;
  }
  if (command === 'backfill') {
    const { values: o } = parseArgs({ args, options: { repo: str, bundle: str, screenshots: str, videos: str, out: str, 'redact-literal': { type: 'string', multiple: true }, 'keep-literal': { type: 'string', multiple: true } } });
    if (!o.repo || !o.bundle) throw new CliError('Backfill requires --repo and --bundle.');
    const repo = repoRoot(o.repo), bundle = await readBundle(o.bundle);
    for (const entry of o.screenshots?.split(',') ?? []) {
      const colon = entry.indexOf(':'), commit = colon > 0 ? commitInfo(repo, entry.slice(0, colon)) : undefined;
      if (!commit || !entry.slice(colon + 1)) throw new CliError('Each screenshot must use a known commit SHA and path.');
      let step = bundle.steps.find(s => s.commit?.sha === commit.sha);
      if (!step) {
        step = newStep(commit.committedAt, 'checkpoint', 'Backfilled screenshot');
        step.commit = commit;
        step.session = bundle.sessions.findLastIndex(s => s.startedAt <= commit.committedAt);
        if (step.session < 0) step.session = 0;
        bundle.steps.push(step);
      }
      const asset = await assetFrom(entry.slice(colon + 1));
      await storeAsset(await storage(repo, true), asset);
      if (!bundle.assets.some(a => a.sha256 === asset.descriptor.sha256)) bundle.assets.push(asset.descriptor);
      step.checkpoint = { ...step.checkpoint, capturedBy: 'backfill', asset: asset.descriptor.sha256 };
    }
    for (const entry of o.videos?.split(',') ?? []) {
      const colon = entry.indexOf(':'), commit = colon > 0 ? commitInfo(repo, entry.slice(0, colon)) : undefined;
      const step = commit && bundle.steps.find(s => s.commit?.sha === commit.sha && s.checkpoint?.asset);
      if (!step?.checkpoint || !entry.slice(colon + 1)) throw new CliError('Each video must use a commit SHA that already has a screenshot, and a path.');
      const clip = await assetFrom(entry.slice(colon + 1), 'video');
      await storeAsset(await storage(repo, true), clip);
      if (!bundle.assets.some(a => a.sha256 === clip.descriptor.sha256)) bundle.assets.push(clip.descriptor);
      step.checkpoint.video = clip.descriptor.sha256;
    }
    // WHY: a file that no checkpoint shows any more is not part of the run, and publishing would upload it anyway.
    const shown = new Set(bundle.steps.flatMap(s => [s.checkpoint?.asset, s.checkpoint?.video]));
    bundle.assets = bundle.assets.filter(a => shown.has(a.sha256));
    bundle.assets.sort((a, b) => a.sha256.localeCompare(b.sha256));
    bundle.steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).forEach((s, i) => { s.index = i; });
    attachGit(repo, bundle.steps, new Map(bundle.sessions.flatMap((s, i) => s.repo ? [[i, s.repo.startCommit]] : [])));
    const privacy = { repoRoot: repo, literalValues: await publisherLiterals(repo, o['redact-literal'] ?? [], o['keep-literal']) };
    const clean = redactBundle(bundle, privacy);
    for (const session of clean.sessions) if (session.repo?.url.includes('[REDACTED]')) delete session.repo;
    const hash = await seal(clean, privacy), path = o.out ?? o.bundle;
    await writeBundle(path, clean, hash);
    console.log(`Backfilled ${basename(path)}\nrootHash: ${hash}`);
    return;
  }
  if (command === 'verify') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { github: bool } });
    const { bundle, id } = await loadTrace(needOne(positionals, 'Provide a trace URL or bundle file.'));
    const hash = await computeRootHash(bundle);
    if (id && makeTraceId(bundle.title, hash) !== id) throw new CliError('Trace ID does not match the computed root hash.');
    if (values.github && !await verifyGithub(bundle)) console.log('No recorded commits to check on GitHub.');
    console.log(`Verified ${bundle.provenance.stepHashes.length} steps\nrootHash: ${hash}`);
    return;
  }
  if (command === 'pr-comment') {
    const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: { url: str, pr: str, github: bool, out: str } });
    const loaded = await loadTrace(needOne(positionals, 'Provide a trace URL or bundle file.')), { bundle } = loaded;
    const id = makeTraceId(bundle.title, await computeRootHash(bundle));
    if (loaded.id && loaded.id !== id) throw new CliError('Trace ID does not match the computed root hash.');
    const url = o.url ?? loaded.url;
    if (o.url && parseTraceUrl(urlOf(o.url).href)?.id !== id) throw new CliError('The --url does not link to this run.');
    const pr = o.pr === undefined ? undefined : parsePullRequestUrl(o.pr);
    if (o.pr !== undefined && !pr) throw new CliError('Use a pull request URL like https://github.com/owner/repo/pull/123.');
    const checked = o.github ? await verifyGithub(bundle) : undefined;
    const pullRequest = pr && matchPullRequest(bundle, pr, JSON.parse(await limitedText(await request(new URL(pullRequestCommitsApiUrl(pr)), { headers: githubHeaders() }))));
    if (pr && !pullRequest) throw new CliError('GitHub returned an unreadable commit list for that pull request.');
    const markdown = await renderPrComment(bundle, { ...(url ? { url } : {}), ...(checked ? { github: { verified: checked, total: checked } } : {}), ...(pullRequest ? { pullRequest } : {}) });
    if (o.out) { await writeFile(o.out, markdown); console.log(`Wrote the receipt to ${basename(o.out)}.`); }
    else process.stdout.write(markdown);
    return;
  }
  if (command === 'delete') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { token: str, endpoint: str } });
    const target = needOne(positionals, 'Provide a trace URL or ID.');
    const u = /^https?:\/\//i.test(target) ? urlOf(target) : undefined;
    const id = u ? traceParts(u).id : target;
    if (!isTraceId(id) || !values.token || !/^[\w.-]{16,256}$/.test(values.token)) throw new CliError('A valid trace ID and --token are required.');
    if (u && values.endpoint && endpoint(values.endpoint).origin !== u.origin) throw new CliError('The endpoint does not match the trace origin.');
    await request(new URL(`/api/traces/${id}`, u?.origin ?? endpoint(values.endpoint)), { method: 'DELETE', headers: { Authorization: `Bearer ${values.token}` } });
    console.log('Deleted trace.');
    return;
  }
  throw new CliError('Unknown command. Run rungist --help.');
}

try { await main(process.argv[2], process.argv.slice(3)); }
catch (error) {
  console.error(`rungist: ${error instanceof CliError ? error.message : error instanceof SyntaxError ? 'Invalid JSON or JSONL.' : error instanceof TypeError ? 'Invalid arguments, URL, or network response. Run rungist --help.' : 'Operation failed. Check repository, file paths, and network access.'}`);
  process.exitCode = 1;
}
