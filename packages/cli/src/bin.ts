#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { canonicalJson, computeRootHash, githubCommitStatus, githubCommitUrl, isTraceId, makeTraceId, MAX_ASSET_BYTES, MAX_BUNDLE_BYTES, newStep, redactBundle, validateBundle } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { assetFrom, storage, storeAsset } from './assets.js';
import type { Checkpoint } from './assets.js';
import { attachGit, CliError, commitInfo, git, maybeGit, repoRoot } from './git.js';
import { makeBundle, publisherLiterals, readBundle, seal, writeBundle } from './publish.js';

const str = { type: 'string' } as const;
const bool = { type: 'boolean' } as const;
const usage = `Usage: rungist <checkpoint|publish|backfill|verify|delete>
  checkpoint <caption...> [--image path] [--tests pass|fail] [--test-summary text] [--repo dir]
  publish [session.jsonl ...] [--repo dir] [--title text] [--summary text] [--playbook file]
          [--endpoint url] [--dry-run] [--out file] [--redact-literal value]... [--public-prompt text] [--write-trailer]
  backfill --repo dir --bundle file [--screenshots sha:path,...] [--out file]
  verify <url-or-file> [--github]
  delete <url-or-id> --token manageToken [--endpoint url]`;
function traceParts(value: URL): { id: string; json: URL } {
  const id = value.pathname.match(/^\/t\/([^/]+?)(?:\.(?:json|md))?\/?$/)?.[1];
  if (!id || !isTraceId(id)) throw new CliError('Invalid trace URL.');
  return { id, json: new URL(`/t/${id}.json`, value.origin) };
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
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_ASSET_BYTES) {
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
      if (bytes > MAX_ASSET_BYTES) { await reader.cancel(); return; }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}
async function verifyGithub(bundle: RunGistBundle): Promise<void> {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const found = new Map<string, unknown>();
  for (const s of bundle.steps) {
    if (!s.commit) continue;
    const repoUrl = bundle.sessions[s.session].repo?.url;
    if (!repoUrl) throw new CliError(`Step ${s.index + 1} has no recorded GitHub repository.`);
    const api = githubCommitUrl(repoUrl, s.commit.sha);
    if (!api) throw new CliError('GitHub verification requires a github.com repository.');
    if (!found.has(api)) {
      const response = await request(new URL(api), { headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
      found.set(api, JSON.parse(await limitedText(response)));
    }
    const status = githubCommitStatus(found.get(api), s, bundle);
    if (status === 'outside-session') throw new CliError(`GitHub commit at step ${s.index + 1} is outside the claiming session (outside-session).`);
    if (status === 'mismatch') throw new CliError(`GitHub commit or committer timestamp mismatch at step ${s.index + 1}.`);
  }
  if (!found.size) console.log('No recorded commits to check on GitHub.');
}
const needOne = (a: string[], hint: string): string => { if (a.length !== 1) throw new CliError(hint); return a[0]; };

async function main(command: string | undefined, args: string[]): Promise<void> {
  if (!command || command === 'help' || command === '--help' || args.includes('--help')) { console.log(usage); return; }
  if (command === 'checkpoint') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { repo: str, image: str, tests: str, 'test-summary': str } });
    const caption = positionals.join(' ').trim();
    if (!caption || (values.tests && values.tests !== 'pass' && values.tests !== 'fail') || (values['test-summary'] !== undefined && !values.tests)) throw new CliError('Provide a caption and use --tests pass|fail with --test-summary.');
    const repo = repoRoot(values.repo ?? process.cwd()), head = commitInfo(repo, maybeGit(repo, 'rev-parse', 'HEAD') ?? '');
    if (!head) throw new CliError('Checkpoint requires an existing Git HEAD.');
    const dir = await storage(repo, true);
    const point: Checkpoint = { sha: head.sha, timestamp: new Date().toISOString(), caption };
    if (values.image) { const asset = await assetFrom(values.image); await storeAsset(dir, asset); point.asset = asset.descriptor; }
    if (values.tests === 'pass' || values.tests === 'fail') point.tests = { status: values.tests, summary: values['test-summary'] ?? '' };
    const name = `${randomUUID()}.json`;
    await writeFile(join(dir, name), canonicalJson(point), { flag: 'wx', mode: 0o600 });
    console.log(`Saved checkpoint ${name} at ${head.sha.slice(0, 12)}${point.asset ? ' with image' : ''}.`);
    return;
  }
  if (command === 'publish') {
    const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: { repo: str, title: str, summary: str, playbook: str, endpoint: str, 'dry-run': bool, out: str, 'redact-literal': { type: 'string', multiple: true }, 'public-prompt': str, 'write-trailer': bool } });
    const repo = repoRoot(o.repo ?? process.cwd()), destination = o['dry-run'] ? undefined : endpoint(o.endpoint);
    const { bundle, assets } = await makeBundle({ paths: positionals, repo, ...(o.title !== undefined ? { title: o.title } : {}), ...(o.summary !== undefined ? { summary: o.summary } : {}), ...(o.playbook ? { playbook: o.playbook } : {}), ...(o['public-prompt'] !== undefined ? { publicPrompt: o['public-prompt'] } : {}), literals: o['redact-literal'] ?? [] });
    const rootHash = await computeRootHash(bundle), id = makeTraceId(bundle.title, rootHash);
    const total = (items: typeof bundle.redaction.dropped) => items.reduce((n, item) => n + item.count, 0);
    console.log(`${bundle.sessions.length} sessions · ${bundle.steps.length} steps · ${assets.size} assets`);
    console.log(`Redaction: ${total(bundle.redaction.dropped)} dropped, ${total(bundle.redaction.replaced)} replaced, ${bundle.redaction.withheldOutputs} outputs withheld.`);
    console.log(`Provenance: ${id}\nrootHash: ${rootHash}`);
    if (o.out) await writeBundle(o.out, bundle, rootHash);
    if (!destination) { console.log('Dry run: nothing uploaded.'); return; }
    for (const [sha, asset] of assets) await request(new URL(`/api/assets/${sha}`, destination), { method: 'PUT', headers: { 'Content-Type': asset.descriptor.mediaType }, body: asset.bytes });
    const res = await request(new URL('/api/traces', destination), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: canonicalJson(bundle) });
    const result = JSON.parse(await limitedText(res));
    if (result?.rootHash !== rootHash || result.id !== id || typeof result.manageToken !== 'string' || !/^[\w.-]{16,256}$/.test(result.manageToken)) throw new CliError('The server returned invalid publication metadata.');
    const url = new URL(`/t/${id}`, destination).href;
    console.log(`${url}\nJSON: ${url}.json\nMarkdown: ${url}.md\nmanageToken (shown once): ${result.manageToken}`);
    if (o['write-trailer']) git(repo, 'notes', '--ref=rungist', 'append', '-m', `RunGist: ${url}`, 'HEAD');
    return;
  }
  if (command === 'backfill') {
    const { values: o } = parseArgs({ args, options: { repo: str, bundle: str, screenshots: str, out: str } });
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
      const oldAsset = step.checkpoint?.asset;
      step.checkpoint = { ...step.checkpoint, capturedBy: 'backfill', asset: asset.descriptor.sha256 };
      if (oldAsset && !bundle.steps.some(s => s.checkpoint?.asset === oldAsset)) bundle.assets = bundle.assets.filter(a => a.sha256 !== oldAsset);
    }
    bundle.steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).forEach((s, i) => { s.index = i; });
    attachGit(repo, bundle.steps, new Map(bundle.sessions.flatMap((s, i) => s.repo ? [[i, s.repo.startCommit]] : [])));
    const clean = redactBundle(bundle, { repoRoot: repo, literalValues: await publisherLiterals(repo, []) });
    for (const session of clean.sessions) if (session.repo?.url.includes('[REDACTED]')) delete session.repo;
    const hash = await seal(clean), path = o.out ?? o.bundle;
    await writeBundle(path, clean, hash);
    console.log(`Backfilled ${basename(path)}\nrootHash: ${hash}`);
    return;
  }
  if (command === 'verify') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { github: bool } });
    const source = needOne(positionals, 'Provide a trace URL or bundle file.');
    let bundle: RunGistBundle;
    let id: string | undefined;
    if (/^https?:\/\//i.test(source)) {
      const parts = traceParts(urlOf(source)); id = parts.id;
      const body = await limitedText(await request(parts.json));
      const result = await validateBundle(JSON.parse(body), { getAsset: hash => remoteAsset(new URL(`/a/${hash}`, parts.json)) });
      if (!result.ok) throw new CliError(`Remote bundle verification failed: ${result.error}.`);
      if (canonicalJson(result.bundle) !== body) throw new CliError('Remote bundle failed canonical/provenance verification.');
      bundle = result.bundle;
    } else {
      bundle = await readBundle(source);
      const candidate = basename(source).replace(/\.json$/, '');
      if (isTraceId(candidate)) id = candidate;
    }
    const hash = await computeRootHash(bundle);
    if (id && makeTraceId(bundle.title, hash) !== id) throw new CliError('Trace ID does not match the computed root hash.');
    if (values.github) await verifyGithub(bundle);
    console.log(`Verified ${bundle.provenance.stepHashes.length} steps\nrootHash: ${hash}`);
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
