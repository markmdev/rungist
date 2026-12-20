import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canonicalJson, describeLeaks, detectImageMeta, makeTraceId, scanTraceForLeaks, sha256, traceFacts, validateBundle } from '@rungist/core';
import { BoardPage, BoardsPage } from '../dist/components/Boards.js';
import { ImportModal } from '../dist/components/Import.js';
import { NexusCard } from '../dist/components/Nexus.js';
import { Stage, Telemetry } from '../dist/components/Stage.js';
import { TopBar } from '../dist/components/TopBar.js';
import { attachTrace, boardKeys, boardSlug, createBoard, publishErrors, publishTrace } from '../dist/lib/api.js';
import { BoardCheck, auditCsv, boardAudit, nexusShare, runNexusShare, sealOf, sealTally, searchRuns } from '../dist/lib/board.js';
import { clipWords, fitWords } from '../dist/lib/format.js';
import { claimedCommits, verifyCommits } from '../dist/lib/github.js';
import { diffLines, tokenize } from '../dist/lib/highlight.js';
import { Drafting, defaultTitle, draft, publishable, readSession, scrubPreview } from '../dist/lib/importer.js';
import { REEL_LABEL_GAP, cumulativeTree, nexusFacts, openingStep, recovered, reel, reelLabels, resultOf, units } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';
import { recipeFacts, sharePost } from '../dist/lib/recipe.js';
import { stepFromUrl } from '../dist/lib/router.js';
import { ProofCheck } from '../dist/lib/proof.js';
import { lookupPullRequest } from '../dist/lib/pullrequest.js';
import { SAMPLE_SUMMARY, sampleClaude, sampleCodex } from '../dist/lib/samples.js';
import { tamperStep, tamperTarget, verifyAssets, verifyChain } from '../dist/lib/verify.js';

globalThis.cancelAnimationFrame ??= () => {};
const kept = new Map();
globalThis.sessionStorage ??= new Proxy({ getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, String(value)), removeItem: key => void kept.delete(key) }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (_, key) => kept.has(key) ? { enumerable: true, configurable: true, value: kept.get(key) } : undefined });
const bytes = text => new TextEncoder().encode(text);
const local = async (name, text) => {
  const result = await draft(await readSession(name, bytes(text)), { title: 'Sample run', summary: '', literals: [] });
  assert.equal(result.ok, true);
  return result.bundle;
};

await test('the Codex sample is scrubbed in the browser path and stays publishable', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const text = canonicalJson(bundle);
  assert.equal((await validateBundle(bundle)).ok, true);
  assert.doesNotMatch(text, /\/Users\/|fw_3x|Internal: renewal/);
  assert.ok(bundle.redaction.withheldOutputs >= 1);
  assert.ok(bundle.redaction.replaced.some(r => r.rule === 'workspace-path'));
  assert.equal(bundle.redaction.reviewedByPublisher, true);
  assert.equal(recovered(bundle).length, 1);
  assert.equal(bundle.sessions[0].usage.cacheReadTokens > bundle.sessions[0].usage.freshInputTokens, true);
  assert.equal(bundle.steps.some(s => s.commit || s.changes), false);
});

await test('the Claude sample keeps its tool patch and withholds the read outside the workspace', async () => {
  const bundle = await local('claude.jsonl', sampleClaude());
  const change = bundle.steps.flatMap(s => s.changes?.files ?? [])[0];
  assert.equal(bundle.steps.find(s => s.changes)?.changes.source, 'tool');
  assert.equal(change.path, 'src/retry.ts');
  assert.match(change.diff, /^\+  for \(let attempt = 1; ; attempt\+\+\) \{$/m);
  const outside = bundle.steps.flatMap(s => s.tools).find(t => t.name === 'Read');
  assert.equal(outside.withheld, 'outside-workspace');
  assert.equal(outside.output, undefined);
  assert.doesNotMatch(canonicalJson(bundle), /acme-prod/);
});

await test('publisher literals and an edited prompt reach the sealed bundle', async () => {
  const session = await readSession('codex.jsonl', bytes(sampleCodex()));
  const result = await draft(session, { title: 'Pricing page', summary: 'Starter tier', literals: ['Starter'], prompt: 'Add a pricing page.' });
  assert.equal(result.ok, true);
  const prompt = result.bundle.steps[result.promptStep];
  assert.equal(prompt.prompt, 'Add a pricing page.');
  assert.equal(prompt.promptEdited, true);
  assert.equal(result.bundle.summary, '[REDACTED] tier');
  assert.ok(result.bundle.redaction.replaced.find(r => r.rule === 'literal').count >= 2);
});

await test('one changed character voids the chain from that step and breaks the link hash', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const served = canonicalJson(bundle), id = makeTraceId(bundle.title, await sha256(served));
  const clean = await verifyChain(bundle, id, served);
  assert.deepEqual([clean.ok, clean.brokenAt, clean.linkMatches], [true, -1, true]);
  const at = Math.min(2, bundle.steps.length - 1), edited = tamperStep(bundle, at);
  assert.equal([...edited.steps[at].title].filter((c, i) => c !== bundle.steps[at].title[i]).length, 1);
  const broken = await verifyChain(edited, id);
  assert.deepEqual([broken.ok, broken.brokenAt, broken.linkMatches], [false, at, false]);
  assert.ok(broken.links.slice(0, at).every(l => l.ok) && broken.links.slice(at).every(l => !l.ok));
  assert.equal((await verifyChain(bundle, 'another-run-0000000000000000', served)).ok, false);
  assert.equal((await verifyChain(bundle)).linkMatches, undefined);
});

await test('GitHub checks report verified, mismatched, missing and rate-limited commits separately', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  bundle.sessions[0].repo = { url: 'https://github.com/example/landing', branch: 'main', startCommit: 'a'.repeat(40) };
  const commits = ['b', 'c', 'd', 'e'].map((c, i) => ({ sha: c.repeat(40), message: 'Change', committedAt: `2026-12-17T09:0${i}:00.000Z` }));
  commits.forEach((commit, i) => { bundle.steps[i % bundle.steps.length] = { ...bundle.steps[i % bundle.steps.length], commit }; });
  const claims = claimedCommits(bundle);
  assert.ok(claims.every(c => c.api?.startsWith('https://api.github.com/repos/example/landing/commits/')));
  const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  const asked = [];
  const report = await verifyCommits(bundle, async (url, init) => {
    asked.push(url);
    assert.equal(init.credentials, 'omit');
    const sha = url.split('/').at(-1), commit = commits.find(c => c.sha === sha);
    if (sha[0] === 'b') return reply(200, { sha, commit: { committer: { date: commit.committedAt } } });
    if (sha[0] === 'c') return reply(200, { sha, commit: { committer: { date: '2026-12-18T00:00:00Z' } } });
    if (sha[0] === 'd') return reply(404, { message: 'Not Found' });
    return reply(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797500000' });
  });
  const byStatus = Object.fromEntries(report.checks.map(c => [c.commit.sha[0], c.status]));
  assert.deepEqual(byStatus, { b: 'verified', c: 'mismatch', d: 'missing', e: 'rate-limited' });
  assert.deepEqual([report.verified, report.total, report.resetAt], [1, 4, 1797500000000]);
  bundle.sessions[0].repo.url = 'https://gitlab.com/example/landing';
  assert.equal((await verifyCommits(bundle, async () => { throw new Error('must not be called'); })).total, 0);
});

await test('a rate limit stops further lookups instead of marking them failed', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  bundle.sessions[0].repo = { url: 'https://github.com/example/landing', branch: 'main', startCommit: 'a'.repeat(40) };
  bundle.steps[0] = { ...bundle.steps[0], commit: { sha: 'b'.repeat(40), message: '', committedAt: '2026-12-17T09:00:00.000Z' } };
  bundle.steps[1] = { ...bundle.steps[1], commit: { sha: 'c'.repeat(40), message: '', committedAt: '2026-12-17T09:01:00.000Z' } };
  let calls = 0;
  const report = await verifyCommits(bundle, async () => { calls++; return new Response('{}', { status: 429 }); });
  assert.equal(calls, 1);
  assert.deepEqual(report.checks.map(c => c.status), ['rate-limited', 'rate-limited']);
});

await test('diff lines and tokens carry text only, never markup', () => {
  const lines = diffLines('diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-const a = "<img src=x onerror=1>";\n+const a = 2; // done\n unchanged\n');
  assert.deepEqual(lines.map(l => l.kind), ['meta', 'meta', 'meta', 'hunk', 'del', 'add', 'ctx']);
  assert.equal(lines[4].text, 'const a = "<img src=x onerror=1>";');
  const tokens = tokenize(lines[5].text);
  assert.equal(tokens.map(t => t.text).join(''), lines[5].text);
  assert.deepEqual(tokens.filter(t => t.kind).map(t => [t.kind, t.text]), [['k', 'const'], ['n', '2'], ['c', '// done']]);
});

await test('the file tree is cumulative and the reel flags commits and test runs', async () => {
  const bundle = await local('claude.jsonl', sampleClaude());
  const at = bundle.steps.findIndex(s => s.changes), tree = cumulativeTree(bundle.steps, bundle.steps.length - 1);
  assert.deepEqual(tree.dirs.map(d => [d.dir, d.files.map(f => f.path)]), [['src/', ['src/retry.ts']]]);
  assert.equal(cumulativeTree(bundle.steps, at).dirs[0].files[0].changedHere, true);
  assert.equal(cumulativeTree(bundle.steps, Math.max(0, at - 1)).total, at === 0 ? 1 : 0);
  const codex = reel(await local('codex.jsonl', sampleCodex()));
  assert.equal(codex.metric, 'time');
  assert.deepEqual([codex.calls.filter(c => c.flag === 'commit').length, codex.calls.filter(c => c.flag === 'test').length], [1, 3]);
  assert.equal(openingStep(bundle.steps), bundle.steps.length - 1);
});

await test('the player maps a scrub position to the right step and call', () => {
  const player = new Player();
  player.load([2, 4, 2], 2);
  assert.deepEqual([player.snapshot().step, player.x()], [2, 1]);
  player.seek(0.5);
  assert.deepEqual([player.snapshot().step, player.snapshot().call], [1, 1]);
  player.seek(0);
  assert.deepEqual([player.snapshot().step, player.snapshot().call], [0, 0]);
  player.nudge(1);
  assert.equal(player.snapshot().step, 1);
  player.goto(99);
  assert.equal(player.snapshot().step, 2);
});

const until = (store, ready) => new Promise(resolve => {
  const look = () => { const state = store.snapshot(); if (ready(state)) { stop(); resolve(state); } };
  const stop = store.subscribe(look);
  look();
});

await test('the proof check verifies on load, voids after a one-character edit and recovers on undo', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const check = new ProofCheck({ id: undefined, bundle, served: undefined });
  const settled = state => !state.running && state.revealed === Infinity;
  assert.equal((await until(check, settled)).ok, true);
  check.tamper();
  const broken = await until(check, state => settled(state) && state.tampered !== undefined);
  assert.equal(broken.ok, false);
  assert.equal(broken.chain.brokenAt, tamperTarget(bundle));
  assert.notEqual(broken.bundle.steps[broken.tampered].title, bundle.steps[broken.tampered].title);
  check.undo();
  const restored = await until(check, state => settled(state) && state.tampered === undefined);
  assert.equal(restored.ok, true);
  assert.equal(restored.bundle, bundle);
});

await test('reopening review shows the same edited draft that was previewed', async () => {
  const session = new Drafting(await readSession('codex.jsonl', bytes(sampleCodex())));
  const review = () => renderToStaticMarkup(createElement(ImportModal, { session }));
  await until(session, publishable);
  session.edit({ title: 'Edited title', summary: 'Edited summary', prompt: 'Build CedarBridge', literals: 'CedarBridge' });
  const preview = publishable(await until(session, publishable));
  assert.equal(preview.steps.find(s => s.promptEdited).prompt, 'Build [REDACTED]');
  for (const html of [review(), review()]) {
    assert.match(html, /value="Edited title"/);
    assert.match(html, /value="Edited summary"/);
    assert.match(html, />Build CedarBridge<\/textarea>/);
    assert.match(html, />CedarBridge<\/textarea>/);
    assert.equal(publishable(session.snapshot()), preview);
  }
});

await test('the import draft reseals after each edit and marks a rewritten prompt as edited', async () => {
  const drafting = new Drafting(await readSession('codex.jsonl', bytes(sampleCodex())));
  const first = await until(drafting, state => state.result !== undefined);
  assert.equal(first.result.ok, true);
  assert.equal(first.basePrompt, first.result.bundle.steps[first.result.promptStep].prompt);
  assert.equal(first.result.bundle.redaction.replaced.some(r => r.rule === 'literal'), false);
  drafting.edit({ literals: 'Starter' });
  const scrubbed = await until(drafting, state => state.result?.ok && state.result.bundle.redaction.replaced.some(r => r.rule === 'literal'));
  assert.doesNotMatch(canonicalJson(scrubbed.result.bundle), /Starter/);
  drafting.edit({ prompt: 'Build a pricing page.' });
  const edited = await until(drafting, state => state.result?.ok && state.result.bundle.steps[state.result.promptStep].promptEdited === true);
  assert.equal(edited.result.bundle.steps[edited.result.promptStep].prompt, 'Build a pricing page.');
  assert.equal((await validateBundle(edited.result.bundle)).ok, true);
});

await test('the home preview image the Worker names is a real 1200 by 630 PNG shipped with the page', async () => {
  const image = await readFile(new URL('../public/og-home.png', import.meta.url));
  const { mediaType, width, height } = detectImageMeta(image);
  assert.deepEqual([mediaType, width, height], ['image/png', 1200, 630]);
});

await test('the page shell keeps the Worker injection points and has nothing inline for the CSP to block', async () => {
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /<title>[^<]*<\/title>/);
  assert.ok(page.includes('<!-- RUNGIST_METADATA -->') && page.includes('<div id="root"><!-- RUNGIST_STATIC_CONTENT --></div>'));
  assert.match(page, /<link rel="alternate" type="text\/markdown" href="\/llms\.txt">/);
  assert.doesNotMatch(page, /<noscript/);
  assert.doesNotMatch(page, /<script(?![^>]*\ssrc=)|<style|\sstyle=|\son[a-z]+=|https?:\/\//i);
});

await test('a commit GitHub has, but made outside the claiming session, is not counted as anchored', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  bundle.sessions[0].repo = { url: 'https://github.com/octocat/Hello-World', branch: 'master', startCommit: 'a'.repeat(40) };
  const inside = { sha: 'b'.repeat(40), message: 'Made in this run', committedAt: bundle.steps[0].endedAt };
  const borrowed = { sha: 'c'.repeat(40), message: 'Built by my agent today', committedAt: '2012-03-06T23:06:50.000Z' };
  bundle.steps[0] = { ...bundle.steps[0], commit: inside };
  bundle.steps[1] = { ...bundle.steps[1], commit: borrowed };
  const report = await verifyCommits(bundle, async url => {
    const commit = [inside, borrowed].find(c => url.endsWith(c.sha));
    return new Response(JSON.stringify({ sha: commit.sha, commit: { committer: { date: commit.committedAt } } }), { status: 200 });
  });
  assert.deepEqual(report.checks.map(c => [c.steps, c.status]), [[[0], 'verified'], [[1], 'outside-session']]);
  assert.deepEqual([report.verified, report.total], [1, 2]);
  bundle.steps[2] = { ...bundle.steps[2], commit: inside };
  bundle.steps[3] = { ...bundle.steps[3], session: 1, commit: inside };
  bundle.sessions[1] = { ...bundle.sessions[0], startedAt: '2026-12-18T09:00:00.000Z', endedAt: '2026-12-18T09:05:00.000Z' };
  const shared = await verifyCommits(bundle, async url => new Response(JSON.stringify({ sha: url.split('/').at(-1), commit: { committer: { date: url.endsWith(inside.sha) ? inside.committedAt : borrowed.committedAt } } }), { status: 200 }));
  assert.deepEqual(shared.checks.map(c => [c.steps, c.status]), [[[0, 2, 3], 'outside-session'], [[1], 'outside-session']]);
  assert.equal(shared.verified, 0);
});

const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
const withImage = async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  bundle.assets = [{ sha256: await sha256(pixel), bytes: pixel.length, ...detectImageMeta(pixel) }];
  const served = canonicalJson(bundle);
  return { id: makeTraceId(bundle.title, await sha256(served)), bundle, served };
};
const serveImages = async (trace, respond) => {
  const real = globalThis.fetch, seen = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async url => { await gate; return respond(url); };
  try {
    const check = new ProofCheck(trace);
    check.subscribe(() => seen.push(check.snapshot()));
    const waiting = await until(check, state => !state.running && state.chain !== undefined);
    release();
    const settled = await until(check, state => state.images !== 'checking' && state.ok !== undefined);
    return { waiting, settled, seen };
  } finally { globalThis.fetch = real; }
};

await test('an image that fails to download voids the seal, and nothing reads as unaltered before images are checked', async () => {
  const trace = await withImage(), [asset] = trace.bundle.assets;
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await verifyAssets(trace.bundle, offline), { total: 1, bad: [asset.sha256], unread: 1 });
  assert.deepEqual(await verifyAssets(trace.bundle, async () => undefined), { total: 1, bad: [asset.sha256], unread: 1 });
  assert.deepEqual(await verifyAssets(trace.bundle, async () => pixel.map((byte, i) => i === 50 ? byte ^ 1 : byte)), { total: 1, bad: [asset.sha256], unread: 0 });
  await assert.rejects(verifyAssets(trace.bundle, async () => { throw new RangeError('unexpected'); }), RangeError);

  const failed = await serveImages(trace, offline);
  assert.deepEqual([failed.waiting.chain.ok, failed.waiting.images, failed.waiting.ok], [true, 'checking', undefined]);
  assert.deepEqual([failed.settled.ok, failed.settled.images], [false, { total: 1, bad: [asset.sha256], unread: 1 }]);
  assert.equal(failed.seen.some(state => state.ok === true), false);

  const missing = await serveImages(trace, async () => new Response('{"error":"NOT_FOUND"}', { status: 404 }));
  assert.deepEqual([missing.settled.ok, missing.settled.images.unread], [false, 1]);

  const intact = await serveImages(trace, async url => { assert.equal(url, `/a/${asset.sha256}`); return new Response(pixel); });
  assert.equal(intact.waiting.ok, undefined);
  assert.deepEqual([intact.settled.ok, intact.settled.images], [true, { total: 1, bad: [], unread: 0 }]);
  assert.equal(intact.seen.some(state => state.ok === true && state.images === 'checking'), false);
});

const session = (cwd, commands, prompt = 'Tidy the landing page repo.') => {
  const rows = [];
  let clock = 0;
  const push = (type, payload) => rows.push(JSON.stringify({ timestamp: new Date(Date.UTC(2026, 11, 17, 9, 0, clock += 7)).toISOString(), type, payload }));
  push('session_meta', { cwd, cli_version: '0.177.1', model_provider: 'fireworks-ai' });
  push('turn_context', { model: 'nexus/auto', cwd });
  push('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] });
  for (const [i, [cmd, output]] of commands.entries()) {
    push('response_item', { type: 'function_call', name: 'exec_command', call_id: `call_${i}`, arguments: JSON.stringify({ cmd }) });
    push('event_msg', { type: 'item_completed', item: { id: `call_${i}`, aggregated_output: output, exit_code: 0, duration: { secs: 0, nanos: 4e8 }, cwd } });
    push('response_item', { type: 'function_call_output', call_id: `call_${i}`, output: `Process exited with code 0\n${output}` });
    push('token_usage_record', { usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50 } });
  }
  return rows.join('\n') + '\n';
};

await test('the browser import removes the account name itself and leaves every email address, GitHub noreply ones included, to the core redactor', async () => {
  const commands = [
    ['whoami', 'ada'],
    ['git log -1 --format=%an%n%ae', 'Ada Lovelace\nada.lovelace@private.example'],
    ['git log -2 --format=%ae', 'grace@navy.example\n4821+octo@users.noreply.github.com'],
    ['git remote -v', 'origin\tgit@github.com:example/landing.git (fetch)'],
    ['ls -l README.md', '-rw-r--r--  1 ada  staff  120 Dec 17 09:00 README.md\nadapter.ts'],
  ];
  const homes = { ada: ['', 'Users', 'ada', 'code', 'landing'].join('/'), linus: ['', 'home', 'linus', 'landing'].join('/'), hopper: ['C:', 'Users', 'hopper', 'landing'].join('\\') };
  const read = await readSession('mac.jsonl', bytes(session(homes.ada, commands)));
  assert.deepEqual(read.identity, ['ada']);
  const result = await draft(read, { title: 'Tidy', summary: '', literals: [] });
  assert.equal(result.ok, true);
  const outputs = result.bundle.steps.flatMap(s => s.tools).map(t => t.output);
  assert.deepEqual(outputs.slice(0, 3), ['[REDACTED]', 'Ada Lovelace\n[REDACTED]', '[REDACTED]\n[REDACTED]']);
  assert.match(outputs[3], /git@github\.com:example\/landing\.git/);
  assert.match(outputs[4], /1 \[REDACTED\]  staff[^]*\nadapter\.ts$/);
  assert.doesNotMatch(canonicalJson(result.bundle), /private\.example|navy\.example|\bada\b/);
  const replaced = Object.fromEntries(result.bundle.redaction.replaced.map(r => [r.rule, r.count]));
  assert.deepEqual([replaced.literal, replaced['email-address']], [2, 3]);
  assert.equal((await validateBundle(result.bundle)).ok, true);

  for (const [user, cwd] of [['linus', homes.linus], ['hopper', homes.hopper]]) {
    const other = await readSession(`${user}.jsonl`, bytes(session(cwd, [['whoami', user], ['npm test', '14 passed']])));
    assert.deepEqual(other.identity, [user]);
    const sealed = await draft(other, { title: 'Tidy', summary: '', literals: [] });
    assert.equal(sealed.ok, true);
    assert.equal(sealed.bundle.steps.flatMap(s => s.tools)[0].output, '[REDACTED]');
    assert.doesNotMatch(canonicalJson(sealed.bundle), new RegExp(user));
  }
  const contact = await readSession('contact.jsonl', bytes(session(homes.ada, [['git config user.email', 'jane.doetest@example.com']], 'Add a retry helper. My contact is jane.doetest@example.com')));
  assert.deepEqual(contact.identity, ['ada']);
  const shared = await draft(contact, { title: defaultTitle(contact), summary: 'Ask jane.doetest@example.com', literals: [] });
  assert.equal(shared.ok, true);
  assert.equal(shared.bundle.title, 'Add a retry helper. My contact is [REDACTED]');
  assert.equal(shared.bundle.steps[shared.promptStep].prompt, 'Add a retry helper. My contact is [REDACTED]');
  assert.equal(shared.bundle.redaction.replaced.find(r => r.rule === 'email-address').count, 4);
  assert.doesNotMatch(canonicalJson(shared.bundle), /doetest|example\.com/);
  const sharedFolder = await readSession('shared.jsonl', bytes(session(['', 'Users', 'Shared', 'landing'].join('/'), [['npm test', '14 passed']])));
  assert.deepEqual(sharedFolder.identity, []);
});

await test('reel labels keep a minimum gap at phone width whichever step is current', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const steps = Array.from({ length: 27 }, (_, i) => bundle.steps[i % bundle.steps.length]);
  const total = steps.reduce((n, s) => n + units(s), 0);
  let at = 0;
  const starts = steps.map(s => { const x = at / total; at += units(s); return x; });
  for (const width of [286, 660]) for (const current of starts.keys()) {
    const labels = reelLabels(starts, current, width), shown = labels.filter(l => l.shown).sort((a, b) => a.left - b.left);
    assert.equal(labels[current].shown, true);
    assert.ok(shown.length >= 3);
    assert.ok(shown.every(l => l.left >= 0 && l.right <= width));
    for (const [i, label] of shown.entries()) if (i) assert.ok(label.left - shown[i - 1].right >= REEL_LABEL_GAP, `width ${width}, current S${current + 1}`);
  }
});

const bar = (props = {}) => renderToStaticMarkup(createElement(TopBar, { onHome() {}, onBoards() {}, onImport() {}, onInstall() {}, onExamples() {}, ...props }));
const plain = markup => markup.replace(/<[^>]+>/g, '');

await test('the top bar is the brand mark, a wordmark that reads How I Cooked, site links and one clear way in; a run adds its title, Share and one seal', () => {
  const blank = bar({ at: 'home' });
  assert.doesNotMatch(blank, /class="pitch"|nx-chip|class="seal|sharebtn|class="mark"|rs-/);
  assert.match(blank, /^<header class="bar"><a class="brand" href="\/" aria-label="HowICooked home"><svg class="bmark" width="36" height="36" viewBox="0 0 64 64" aria-hidden="true">.*class="bm-egg".*<\/svg><b class="wordmark">How<span>I<\/span>Cooked<\/b><\/a><nav class="sitenav wide" aria-label="Site">/);
  assert.deepEqual([...blank.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m => [m[1], m[2]]), [['/#examples', 'Examples'], ['/boards', 'Proof Boards'], ['/SKILL.md', 'Agent docs']]);
  assert.match(blank, /<button class="btn wide">(?:<svg.*?<\/svg>)?Drop a log<\/button><a class="btn ink" href="\/#install">Install<\/a>/);
  assert.equal(blank.split('<header').length, 2);
  assert.ok(blank.endsWith('</header>'));
  assert.doesNotMatch(blank, /style=/);
  const trace = bar({ current: { id: undefined, title: 'Sample run', local: true }, proof: { running: false, revealed: Infinity }, onShare() {}, onSeal() {} });
  assert.equal(trace.split('class="seal').length, 2);
  assert.deepEqual([...trace.matchAll(/<button class="btn wide[^"]*"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)</g)].map(m => m[1]), ['Publish yours', 'Share']);
  assert.doesNotMatch(trace, /sha256:|Step \d+ of|Copy for Agent|Read Recipe|>Install<|>Examples</);
  assert.match(trace, /<button class="btn wide sharebtn" aria-haspopup="dialog">/);
  assert.match(bar({ crumbs: ['Boards', 'Platform team'], at: 'boards' }), /<span class="last">Platform team<\/span>.*aria-current="page">Proof Boards</);
});

await test('the first screen of a run is the prompt, one visual, one summary line and the timeline', async () => {
  const bundle = await local('codex.jsonl', sampleCodex()), strip = reel(bundle);
  const now = { step: 1, call: 0, playing: false, speed: 1 };
  const stage = renderToStaticMarkup(createElement(Stage, { bundle, calls: strip.calls, player: new Player(bundle.steps.map(units)), now, compare: false, onCompare() {}, nexus: 'Fireworks Nexus · 91.3% cached', onInspect() {}, onTelemetry() {} }));
  assert.doesNotMatch(stage, /class="(?:tree|code|chips|tabs|counts|tiles|rail|agent)[ "]/);
  assert.equal(stage.split('Inspect Diff &amp; Tools').length, 2);
  assert.match(stage, /<footer class="transport"/);
  assert.match(stage, /Step 2 of 5/);
  assert.match(stage, /<button aria-label="Previous step">.*<button aria-label="Next step">/);
  assert.match(stage, /<button class="nx-chip"[^>]*>.*Fireworks Nexus · 91\.3% cached<\/button>/);
  assert.match(plain(stage), /npm test.*exit 1/);
  const bare = renderToStaticMarkup(createElement(Stage, { bundle, calls: strip.calls, player: new Player(bundle.steps.map(units)), now, compare: false, onCompare() {}, nexus: undefined, onInspect() {}, onTelemetry() {} }));
  assert.doesNotMatch(bare, /nx-chip|Fireworks/);
});

await test('the dirty sample shows what was scrubbed, before and after, and nothing private survives', async () => {
  const session = await readSession('sample.jsonl', bytes(sampleCodex(Date.UTC(2027, 0, 5))));
  const result = await draft(session, { title: 'Sample run', summary: SAMPLE_SUMMARY, literals: [] });
  assert.equal(result.ok, true);
  assert.deepEqual(traceFacts(result.bundle).scrub, { secrets: 3, identities: 3, paths: 6, withheldOutputs: 1, dropped: 0 });
  assert.doesNotMatch(canonicalJson(result.bundle), /sk-proj|fw_3x|@example\.test|alex|private\/customers/);
  assert.equal(result.bundle.steps[0].startedAt.slice(0, 10), '2027-01-05');
  assert.notEqual(result.bundle.provenance.stepHashes[0], (await local('codex.jsonl', sampleCodex())).provenance.stepHashes[0]);
  const rows = scrubPreview(session, result.bundle);
  assert.equal(rows.length, 6);
  const text = side => side.head + side.cut + side.tail;
  assert.deepEqual(rows.map(r => r.where), ['Step 1 · prompt', 'Step 1 · command', 'Step 1 · command', 'Step 1 · command', 'Step 1 · output', 'Step 1 · output']);
  assert.match(rows[0].before.cut, /^alex\.dev@example\.test$/); assert.equal(rows[0].after.cut, '[REDACTED]');
  assert.equal(text(rows[1].after), 'ls ./src'); assert.match(text(rows[1].before), /^ls \/Users\/alex\/code\/landing\/src$/);
  assert.match(text(rows[2].after), /^\[command withheld/);
  assert.match(rows[4].before.cut, /^FIREWORKS_API_KEY=fw_3x/); assert.equal(text(rows[4].after), '[REDACTED]');
  assert.match(rows[5].before.cut, /^OPENAI_API_KEY=sk-proj-/);
  assert.deepEqual(scrubPreview(session, result.bundle, 2).length, 2);
});

const boardRun = async (bundle, patch = {}) => {
  const served = canonicalJson(bundle), root = await sha256(served);
  return { run: { id: makeTraceId(bundle.title, root), root_hash: root, title: bundle.title, summary: '', step_count: bundle.steps.length, commit_count: 0, fresh_input_tokens: 0, cache_read_tokens: 0, output_tokens: 0,
    secrets_scrubbed: 3, values_scrubbed: 12, outputs_withheld: 1, nexus_fresh_input_tokens: 29_700, nexus_cache_read_tokens: 311_300, received_at: '2026-12-19T10:00:00.000Z', added_at: '2026-12-19T10:00:01.000Z', ...patch }, served };
};
const boardRow = { slug: 'platform-team', name: 'Platform team', description: 'Agent PRs', owner_label: null, created_at: '2026-12-19T09:00:00.000Z', active_at: '2026-12-19T10:00:01.000Z', run_count: 3, step_count: 15, commit_count: 0,
  secrets_scrubbed: 9, values_scrubbed: 36, outputs_withheld: 3, nexus_fresh_input_tokens: 59_400, nexus_cache_read_tokens: 622_600, nexus_run_count: 2 };

await test('a tool result on the first screen is one short line, so a long output cannot widen a phone', () => {
  const call = (patch) => ({ name: 'exec_command', category: 'shell', input: 'npm test', ...patch });
  assert.equal(resultOf(call({ output: 'building\n\n14 passed\n' })), '14 passed');
  assert.equal(resultOf(call({ output: 'x'.repeat(80) })), `${'x'.repeat(43)}…`);
  assert.equal(resultOf(call({ output: 'FAIL', exitCode: 1 })), 'exit 1');
  assert.equal(resultOf(call({ withheld: 'outside-workspace' })), 'output withheld');
  assert.equal(resultOf(call({})), '');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /^\.story li b\{[^}]*min-width:0;max-width:45%;overflow:hidden;text-overflow:ellipsis/m);
  assert.equal(css.split('.quiet{').length, 2);
});

await test('a board re-verifies every run in the browser and tells unaltered, edited and unreachable apart', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const good = await boardRun(bundle), edited = await boardRun({ ...bundle, title: 'Second run' }), gone = await boardRun({ ...bundle, title: 'Third run' }), swapped = await boardRun({ ...bundle, title: 'Fourth run' }, { root_hash: 'f'.repeat(64) });
  const tampered = JSON.parse(edited.served); tampered.steps[1].title = 'Rewritten after publish';
  const records = new Map([[good.run.id, good.served], [edited.run.id, canonicalJson(tampered)], [swapped.run.id, swapped.served]]);
  const load = async id => { if (id === gone.run.id) throw new Error('HTTP 503'); return records.get(id); };
  assert.equal(await sealOf(good.run, load), 'unaltered');
  assert.equal(await sealOf(edited.run, load), 'void');
  assert.equal(await sealOf(swapped.run, load), 'void');
  assert.equal(await sealOf(gone.run, load), 'unreachable');
  assert.equal(await sealOf(good.run, async () => undefined), 'unreachable');
  assert.equal(await sealOf(good.run, async () => '{not json'), 'void');
  const check = new BoardCheck(), runs = [good.run, edited.run, gone.run, swapped.run], seen = [];
  const stop = check.subscribe(() => seen.push(check.snapshot()));
  await check.verify(runs, load, () => 1234);
  stop();
  assert.deepEqual(seen[0].seals, Object.fromEntries(runs.map(r => [r.id, 'checking'])));
  assert.equal(seen[0].running, true);
  const done = check.snapshot();
  assert.deepEqual([done.running, done.checkedAt], [false, 1234]);
  assert.deepEqual(sealTally(runs, done.seals), { unaltered: 1, void: 2, unreachable: 1, checked: 4 });
  assert.deepEqual(sealTally(runs, {}), { unaltered: 0, void: 0, unreachable: 0, checked: 0 });
});

await test('the board audit exports every run with its check, and the CSV cannot run a formula', async () => {
  const bundle = await local('codex.jsonl', sampleCodex());
  const first = await boardRun(bundle), risky = await boardRun({ ...bundle, title: '=HYPERLINK("https://evil.example","x"), then' }, { nexus_fresh_input_tokens: null, nexus_cache_read_tokens: null });
  const detail = { board: boardRow, runs: [first.run, risky.run] };
  const audit = boardAudit(detail, { [first.run.id]: 'unaltered', [risky.run.id]: 'checking' }, 'https://rungist.example.test', '2026-12-19T11:00:00.000Z');
  assert.deepEqual([audit.schema, audit.exportedAt, audit.board.url, audit.board.nexusCacheReadShare], ['rungist.board-audit.v1', '2026-12-19T11:00:00.000Z', 'https://rungist.example.test/b/platform-team', '91.3%']);
  assert.deepEqual(audit.runs.map(r => [r.url, r.rootHash, r.browserCheck]), [[`https://rungist.example.test/t/${first.run.id}`, first.run.root_hash, 'unaltered'], [`https://rungist.example.test/t/${risky.run.id}`, risky.run.root_hash, 'not-run']]);
  const lines = auditCsv(audit).split('\r\n');
  assert.equal(lines.length, 4); assert.equal(lines[3], '');
  assert.equal(lines[0], 'id,url,title,rootHash,steps,commits,secretsScrubbed,valuesScrubbed,outputsWithheld,nexusCacheReadTokens,nexusFreshInputTokens,addedAt,browserCheck');
  assert.ok(lines[1].endsWith(',5,0,3,12,1,311300,29700,2026-12-19T10:00:01.000Z,unaltered'));
  assert.ok(lines[2].includes(`,"'=HYPERLINK(""https://evil.example"",""x""), then",`));
  assert.ok(lines[2].endsWith(',5,0,3,12,1,,,2026-12-19T10:00:01.000Z,not-run'));
  assert.equal(nexusShare(boardRow), '91.3%'); assert.equal(runNexusShare(risky.run), undefined);
});

await test('boards render three facts a card, four totals a page, and never print the publish key', async () => {
  const bundle = await local('codex.jsonl', sampleCodex()), { run } = await boardRun(bundle), key = `rgb_${'a'.repeat(64)}`;
  const list = renderToStaticMarkup(createElement(BoardsPage, { boards: [boardRow, { ...boardRow, slug: 'empty-one', name: 'Empty one', description: '', run_count: 0, nexus_fresh_input_tokens: 0, nexus_cache_read_tokens: 0 }], onOpen() {}, onNew() {} }));
  assert.match(list, /<a class="bcard" href="\/b\/platform-team"><h3>Platform team<\/h3><p>Agent PRs<\/p><span>3 runs · 0 commits · 91\.3% cached<\/span><\/a>/);
  assert.match(list, /<span>0 runs · 0 commits<\/span>/);
  assert.match(renderToStaticMarkup(createElement(BoardsPage, { boards: [], onOpen() {}, onNew() {} })), /No boards yet/);
  const props = { detail: { board: boardRow, runs: [run] }, check: new BoardCheck(), notify() {}, onCopy() {}, onOpen() {}, onPublish() {}, onChanged() {}, onDeleted() {} };
  const open = renderToStaticMarkup(createElement(BoardPage, props));
  assert.equal(open.split('<dt>').length, 5);
  assert.deepEqual([...plain(open.slice(open.indexOf('<dl'), open.indexOf('</dl>'))).matchAll(/[\d.,%]+/g)].map(m => m[0]), ['3', '0', '36', '91.3%']);
  for (const label of ['Verify All in Browser', 'Publish Run to Board', 'Export JSON', 'Export CSV']) assert.ok(open.includes(label), label);
  assert.doesNotMatch(open, /keybox|Remove|rgb_/);
  assert.match(open, new RegExp(`<a href="/t/${run.id}"><b>Sample run</b><span>5 steps · 91\\.3% cached</span></a>`));
  boardKeys.set({ slug: 'platform-team', key, name: 'Platform team' });
  const held = renderToStaticMarkup(createElement(BoardPage, props));
  assert.match(held, /keybox.*Copy key.*Copy CLI command.*Delete board/);
  assert.match(held, />Remove</);
  assert.doesNotMatch(held, /rgb_/);
  assert.deepEqual(boardKeys.list(), [{ slug: 'platform-team', key, name: 'Platform team' }]);
  sessionStorage.setItem('rungist.board.broken', '{"key":"nope"}');
  assert.equal(boardKeys.get('broken'), undefined); assert.equal(boardKeys.list().length, 1);
  boardKeys.clear('platform-team');
  assert.equal(boardKeys.get('platform-team'), undefined);
});

await test('publishing to a board sends its slug and key, and a board link or slug is accepted for one you did not create', async () => {
  const bundle = await local('codex.jsonl', sampleCodex()), key = `rgb_${'b'.repeat(64)}`, root = await sha256(canonicalJson(bundle)), id = makeTraceId(bundle.title, root), sent = [];
  const real = globalThis.fetch;
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    globalThis.fetch = async (url, init) => { sent.push({ url, init }); return answer(201, { id, rootHash: root, manageToken: 'rgm_' + 'c'.repeat(64), board: { slug: 'platform-team', url: 'x' } }); };
    assert.deepEqual(await publishTrace(bundle, { slug: 'platform-team', key }), { ok: true, trace: { id, rootHash: root, manageToken: 'rgm_' + 'c'.repeat(64), board: 'platform-team' } });
    assert.deepEqual([sent[0].url, sent[0].init.headers['X-Board-Slug'], sent[0].init.headers['X-Board-Token']], ['/api/traces', 'platform-team', key]);
    assert.equal((await publishTrace(bundle)).trace.board, undefined);
    assert.equal('X-Board-Slug' in sent[1].init.headers || 'X-Board-Token' in sent[1].init.headers, false);
    globalThis.fetch = async () => answer(403, { error: 'FORBIDDEN' });
    assert.deepEqual(await publishTrace(bundle, { slug: 'platform-team', key }), { ok: false, status: 403, code: 'FORBIDDEN' });
    assert.deepEqual(await attachTrace({ slug: 'platform-team', key }, id), { ok: false, status: 403, code: 'FORBIDDEN' });
    globalThis.fetch = async () => answer(201, { slug: 'platform-team', url: 'x', publishToken: key });
    assert.deepEqual(await createBoard({ name: '  Platform   team ', description: 'Agent PRs', ownerLabel: '' }), { ok: true, board: { slug: 'platform-team', key, name: 'Platform team' } });
    globalThis.fetch = async () => answer(201, { slug: 'platform-team', url: 'x', publishToken: 'not-a-key' });
    assert.equal((await createBoard({ name: 'x', description: '', ownerLabel: '' })).code, 'UNEXPECTED_RESPONSE');
  } finally { globalThis.fetch = real; }
  assert.equal(boardSlug(' https://rungist.example.test/b/platform-team/ '), 'platform-team');
  assert.equal(boardSlug('platform-team'), 'platform-team');
  for (const wrong of ['', 'ab', 'Platform', 'a--b', '-ab', 'https://rungist.example.test/t/platform-team']) assert.equal(boardSlug(wrong), undefined, wrong);
  for (const code of ['BOARD_NOT_FOUND', 'FORBIDDEN', 'BOARD_FULL']) assert.match(publishErrors[code], /Nothing was published/);
});

await test('a pull request is matched against the run by asking GitHub directly, and limits are reported as not checked', async () => {
  const bundle = await local('codex.jsonl', sampleCodex()), pr = { owner: 'acme', repo: 'app', number: 12 }, asked = [];
  bundle.steps[1] = { ...bundle.steps[1], commit: { sha: 'b'.repeat(40), message: 'Add pricing page', committedAt: bundle.steps[1].endedAt } };
  const reply = (status, body, headers = {}) => async (url, init) => { asked.push({ url, init }); return new Response(JSON.stringify(body), { status, headers }); };
  const found = await lookupPullRequest(bundle, pr, reply(200, [{ sha: 'b'.repeat(40), commit: { message: 'Add pricing page\n\nbody' } }, { sha: 'c'.repeat(40), commit: { message: 'By hand' } }]));
  assert.deepEqual([asked[0].url, asked[0].init.credentials, asked[0].init.referrerPolicy], ['https://api.github.com/repos/acme/app/pulls/12/commits?per_page=100', 'omit', 'no-referrer']);
  assert.equal(found.status, 'matched');
  assert.deepEqual([found.match.matched, found.match.traceOnly, found.match.commits.map(c => [c.subject, c.step])], [1, 0, [['Add pricing page', 1], ['By hand', undefined]]]);
  assert.deepEqual(await lookupPullRequest(bundle, pr, reply(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' })), { status: 'rate-limited', resetAt: 1_800_000_000_000 });
  assert.deepEqual(await lookupPullRequest(bundle, pr, reply(429, {})), { status: 'rate-limited', resetAt: undefined });
  assert.deepEqual(await lookupPullRequest(bundle, pr, reply(404, {})), { status: 'missing' });
  assert.deepEqual(await lookupPullRequest(bundle, pr, reply(403, {})), { status: 'unreachable' });
  assert.deepEqual(await lookupPullRequest(bundle, pr, reply(200, { message: 'not a list' })), { status: 'unreachable' });
  assert.deepEqual(await lookupPullRequest(bundle, pr, async () => { throw new TypeError('offline'); }), { status: 'unreachable' });
});

await test('the Nexus card reports only what the Nexus session logs record, and stays away from other runs', async () => {
  const codex = await local('codex.jsonl', sampleCodex()), claude = await local('claude.jsonl', sampleClaude());
  const facts = nexusFacts(codex), usageOf = f => ({ calls: f.calls, freshInputTokens: f.freshInputTokens, cacheReadTokens: f.cacheReadTokens, outputTokens: f.outputTokens, reasoningTokens: f.reasoningTokens });
  assert.deepEqual([facts.sessionCount, facts.totalSessions, facts.requestedModels, facts.routedModels, facts.toolCalls], [1, 1, ['nexus/auto'], [], 11]);
  assert.deepEqual(usageOf(facts), { calls: 11, freshInputTokens: 29_700, cacheReadTokens: 311_300, outputTokens: 3_410, reasoningTokens: null });
  const card = plain(renderToStaticMarkup(createElement(NexusCard, { bundle: codex })));
  for (const fact of ['Built on Fireworks Nexus', 'fireworks-ai · nexus/auto', '91.3%of input tokens were cache reads', '311,300 cache read', '29,700 fresh input', 'Nexus sessions1', 'Model calls11', 'Tool calls11', 'Output tokens3,410',
    'Codex · nexus/auto91.3%11 model calls11 tool calls29.7k fresh input311k cache read3.4k output', 'These logs do not record which downstream model answered each call']) assert.ok(card.includes(fact), fact);
  assert.doesNotMatch(card, /\$|saved|routed to|gpt|deepseek|claude/i);

  assert.equal(nexusFacts(claude), undefined);
  assert.equal(renderToStaticMarkup(createElement(NexusCard, { bundle: claude })), '');

  const mixed = { ...codex, sessions: [claude.sessions[0], codex.sessions[0]], steps: [...claude.steps, ...codex.steps.map(s => ({ ...s, session: 1 }))] };
  const part = nexusFacts(mixed);
  assert.deepEqual([part.perSession.map(s => s.index), part.totalSessions, part.toolCalls, usageOf(part)], [[1], 2, 11, usageOf(facts)]);
  assert.ok(plain(renderToStaticMarkup(createElement(NexusCard, { bundle: mixed }))).includes('Nexus sessions1 of 2'));
  const direct = { ...claude, sessions: [{ ...claude.sessions[0], requestedModel: 'nexus/auto' }] };
  assert.equal(nexusFacts(direct).sessionCount, 1);
  assert.equal(nexusFacts({ ...codex, sessions: [{ ...codex.sessions[0], requestedModel: 'accounts/fireworks/models/direct' }] }), undefined);
  const routed = { ...codex, sessions: [{ ...codex.sessions[0], routedModels: ['backend-test'] }] };
  assert.match(plain(renderToStaticMarkup(createElement(NexusCard, { bundle: routed }))), /Backend the log recorded for routed calls: backend-test\. No per-call split or savings figure is shown\./);
  const silent = { ...codex, sessions: [{ ...codex.sessions[0], usage: { ...codex.sessions[0].usage, freshInputTokens: 0, cacheReadTokens: 0 } }] };
  assert.ok(plain(renderToStaticMarkup(createElement(NexusCard, { bundle: silent }))).includes('—of input tokens were cache reads'));
});

await test('titles are cut between words, never inside one', () => {
  const title = 'Commit: Fix trace verification, redaction, and worker lifecycle';
  assert.equal(clipWords(title, 80), title);
  assert.equal(clipWords(title, 60), 'Commit: Fix trace verification, redaction, and worker…');
  assert.equal(clipWords(title, 47), 'Commit: Fix trace verification, redaction, and…');
  assert.equal(clipWords(title, 44), 'Commit: Fix trace verification, redaction…');
  assert.equal(clipWords('RunGist Web Viewer — Claude Code polish', 22), 'RunGist Web Viewer…');
  assert.equal(clipWords('supercalifragilistic', 8), 'superca…');
  for (let max = 9; max < title.length; max++) {
    const cut = clipWords(title, max);
    assert.ok(cut.length <= max && cut.endsWith('…') && title.startsWith(cut.slice(0, -1)) && /^[\s,:]/.test(title.slice(cut.length - 1)), `max ${max}: ${cut}`);
  }
  const measure = text => text.length * 7;
  assert.equal(fitWords(title, 500, measure), title);
  assert.equal(fitWords('RunGist Web Viewer — Claude Code polish', 160, measure), 'RunGist Web Viewer…');
  assert.equal(fitWords('RunGist Web Viewer — Claude Code polish', 100, measure), 'RunGist Web…');
  assert.equal(fitWords('supercalifragilistic', 40, measure), 'supercalifragilistic');
});

await test('a step link in the address opens that step, and a bad one falls back to the default', () => {
  assert.equal(stepFromUrl('', '#s12'), 11);
  assert.equal(stepFromUrl('?step=3', ''), 2);
  assert.equal(stepFromUrl('?step=3', '#s7'), 6);
  for (const [search, hash] of [['', ''], ['', '#s0'], ['', '#step-4'], ['?step=0', ''], ['?step=-2', ''], ['?step=1e3', ''], ['', '#s1234567']]) assert.equal(stepFromUrl(search, hash), undefined, `${search}${hash}`);
});

await test('board search matches title, summary, agent, model, repository and hash, and an empty query keeps every run', async () => {
  const run = (patch) => ({ id: 'run-0123456789abcdef', root_hash: 'a'.repeat(64), title: 'Pricing page', summary: 'Three tiers', sessions_json: JSON.stringify([{ agent: 'codex', provider: 'fireworks-ai', requestedModel: 'nexus/auto' }]), repo_url: 'https://github.com/example/landing', ...patch });
  const runs = [run({}), run({ id: 'retry-fedcba9876543210', root_hash: 'b'.repeat(64), title: 'Retry helper', summary: 'Backs off three times', sessions_json: JSON.stringify([{ agent: 'aider', provider: 'unknown', requestedModel: 'example/model' }]), repo_url: null }), run({ id: 'old-0000000000000000', root_hash: 'c'.repeat(64), title: 'Old run', summary: '', sessions_json: '{not json', repo_url: null })];
  const ids = query => searchRuns(runs, query).map(r => r.title);
  assert.equal(searchRuns(runs, '  '), runs);
  assert.deepEqual(ids('PRICING'), ['Pricing page']);
  assert.deepEqual(ids('three'), ['Pricing page', 'Retry helper']);
  assert.deepEqual(ids('aider'), ['Retry helper']);
  assert.deepEqual(ids('nexus codex'), ['Pricing page']);
  assert.deepEqual(ids('example/landing'), ['Pricing page']);
  assert.deepEqual(ids('bbbbbbbb'), ['Retry helper']);
  assert.deepEqual(ids('old'), ['Old run']);
  assert.deepEqual(ids('pricing aider'), []);
  const page = props => renderToStaticMarkup(createElement(BoardPage, { check: new BoardCheck(), notify() {}, onCopy() {}, onOpen() {}, onPublish() {}, onChanged() {}, onDeleted() {}, ...props }));
  const board = { slug: 'team', name: 'Team', description: '', owner_label: null, created_at: '2026-12-19T00:00:00Z', active_at: '2026-12-19T00:00:00Z', run_count: 0, step_count: 0, commit_count: 0, secrets_scrubbed: 0, values_scrubbed: 0, outputs_withheld: 0, nexus_fresh_input_tokens: 0, nexus_cache_read_tokens: 0, nexus_run_count: 0 };
  assert.doesNotMatch(page({ detail: { board, runs: [] } }), /type="search"/);
  const full = page({ detail: { board: { ...board, run_count: 3 }, runs: runs.map(r => ({ ...r, step_count: 1, commit_count: 0, added_at: '2026-12-19T00:00:00Z' })) } });
  assert.equal(full.split('type="search"').length, 2);
});

await test('each of the five session formats drafts, seals and passes the publish gate in the browser path', async () => {
  const fixture = name => readFile(new URL(`../../core/tests/fixtures/${name}`, import.meta.url), 'utf8');
  const sessions = { 'history.md': (await import('../../core/tests/fixtures/session-aider.mjs')).default, 'gemini.json': await fixture('session-gemini.json'), 'completions.jsonl': await fixture('session-nexus.jsonl'), 'codex.jsonl': await fixture('session-codex.jsonl'), 'claude.jsonl': await fixture('session-claude.jsonl') };
  const agents = [];
  for (const [name, text] of Object.entries(sessions)) {
    const session = await readSession(name, bytes(text), Date.UTC(2026, 11, 19));
    const result = await draft(session, { title: 'Imported run', summary: '', literals: [] });
    assert.equal(result.ok, true, name);
    assert.equal((await validateBundle(JSON.parse(canonicalJson(result.bundle)))).ok, true, name);
    assert.deepEqual(scanTraceForLeaks(result.bundle), [], name);
    agents.push(result.bundle.sessions[0].agent);
  }
  assert.deepEqual(agents, ['aider', 'gemini', 'generic-jsonl', 'codex', 'claude-code']);
});

await test('a count the log left out is shown as unknown, never as zero or as a cache share', async () => {
  const session = await readSession('history.md', bytes((await import('../../core/tests/fixtures/session-aider.mjs')).default));
  const { bundle } = await draft(session, { title: 'Aider run', summary: '', literals: [] });
  assert.deepEqual(bundle.sessions[0].unreportedUsage, ['calls', 'freshInputTokens', 'reasoningTokens', 'cacheReadTokens']);
  assert.equal(recipeFacts(bundle).cached, undefined);
  assert.doesNotMatch(sharePost(bundle, 'https://rungist.example/t/aider-0123456789abcdef'), /cache/);
  const tiles = plain(renderToStaticMarkup(createElement(Telemetry, { bundle, index: 0, onStep() {} })));
  assert.match(tiles, /Fresh input—/);
  assert.match(tiles, /Cache read—not recorded by this log/);
  assert.match(tiles, /Model calls—1 session/);
  assert.doesNotMatch(tiles, /\d+(?:\.\d+)?% cached|0s in/);
  const tips = html => [...html.matchAll(/<div class="col[^"]*" title="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tips(renderToStaticMarkup(createElement(Telemetry, { bundle, index: 0, onStep() {} }))), bundle.steps.map((s, k) => `Step ${k + 1} · — fresh · ${s.usage.cacheReadTokens ? s.usage.cacheReadTokens : '—'} cached · ${s.usage.outputTokens} out`));
  assert.ok(bundle.steps.some(s => s.usage.cacheReadTokens === 0) && bundle.steps.some(s => s.usage.cacheReadTokens > 0) && bundle.steps.every(s => s.usage.freshInputTokens === 0));
  const whole = await local('codex.jsonl', sampleCodex());
  assert.doesNotMatch(tips(renderToStaticMarkup(createElement(Telemetry, { bundle: whole, index: 0, onStep() {} }))).join('\n'), /—/);
  const counted = { ...bundle, sessions: [{ ...bundle.sessions[0], unreportedUsage: ['calls', 'freshInputTokens'], usage: { ...bundle.sessions[0].usage, cacheReadTokens: 7500 } }] };
  assert.match(plain(renderToStaticMarkup(createElement(Telemetry, { bundle: counted, index: 0, onStep() {} }))), /Cache read7\.5kshare unknown: input total not recorded/);
  assert.equal(recipeFacts(counted).cached, undefined);
});

await test('a draft that still holds a private-looking value is refused with its category and place, never the value', async () => {
  const dirty = sampleCodex().replace('Highlight the middle tier', 'Mail the owner at quiet.person@corp.example and highlight the middle tier');
  const clean = await draft(await readSession('codex.jsonl', bytes(dirty)), { title: 'Sample run', summary: '', literals: [] });
  assert.equal(clean.ok, true);
  assert.doesNotMatch(canonicalJson(clean.bundle), /quiet\.person/);
  const findings = scanTraceForLeaks({ ...clean.bundle, summary: 'Ask quiet.person@corp.example' });
  assert.deepEqual(findings.map(f => [f.category, f.severity, f.location]), [['email', 'medium', '$.summary']]);
  assert.doesNotMatch(describeLeaks(findings), /quiet|corp/);
  assert.equal(describeLeaks(findings), '1 unscrubbed value: email (medium) at $.summary');
});
