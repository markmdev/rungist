import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canonicalJson, detectImageMeta, makeTraceId, sha256, validateBundle } from '@rungist/core';
import { NexusCard } from '../dist/components/Nexus.js';
import { TopBar } from '../dist/components/TopBar.js';
import { clipWords, fitWords } from '../dist/lib/format.js';
import { claimedCommits, verifyCommits } from '../dist/lib/github.js';
import { diffLines, tokenize } from '../dist/lib/highlight.js';
import { Drafting, defaultTitle, draft, readSession } from '../dist/lib/importer.js';
import { REEL_LABEL_GAP, cumulativeTree, nexusFacts, openingStep, recovered, reel, reelLabels, units } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';
import { ProofCheck } from '../dist/lib/proof.js';
import { sampleClaude, sampleCodex } from '../dist/lib/samples.js';
import { tamperStep, tamperTarget, verifyAssets, verifyChain } from '../dist/lib/verify.js';

globalThis.cancelAnimationFrame ??= () => {};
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

await test('the page shell keeps the Worker injection points and has nothing inline for the CSP to block', async () => {
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /<title>[^<]*<\/title>/);
  assert.ok(page.includes('<!-- RUNGIST_METADATA -->') && page.includes('<!-- RUNGIST_TRACE_LINKS -->'));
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

await test('the browser import removes the account name itself and leaves every email address to the core redactor', async () => {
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
  assert.deepEqual(outputs.slice(0, 3), ['[REDACTED]', 'Ada Lovelace\n[REDACTED]', '[REDACTED]\n4821+octo@users.noreply.github.com']);
  assert.match(outputs[3], /git@github\.com:example\/landing\.git/);
  assert.match(outputs[4], /1 \[REDACTED\]  staff[^]*\nadapter\.ts$/);
  assert.doesNotMatch(canonicalJson(result.bundle), /private\.example|navy\.example|\bada\b/);
  const replaced = Object.fromEntries(result.bundle.redaction.replaced.map(r => [r.rule, r.count]));
  assert.deepEqual([replaced.literal, replaced['email-address']], [2, 2]);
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

const bar = current => renderToStaticMarkup(createElement(TopBar, { ...(current ? { current } : {}), featured: [], onOpen() {}, onHome() {}, onImport() {}, onCopyAgent() {}, onCopyLink() {}, onSeal() {}, onNexus() {} }));
const plain = markup => markup.replace(/<[^>]+>/g, '');

await test('every page opens with one line that says what RunGist is and who it serves', () => {
  const pitch = 'GitHub Gist for coding-agent runs — replayable, redacted, tamper-evident build receipts for PR reviews and client handoffs.';
  const blank = bar();
  assert.equal(blank.split('class="pitch"').length, 2);
  assert.ok(plain(blank).includes(pitch));
  assert.doesNotMatch(blank, /nx-chip/);
  const current = { id: undefined, title: 'Sample run', owner: undefined, step: 0, steps: 3, local: true, nexus: undefined };
  assert.doesNotMatch(bar(current), /nx-chip|Fireworks/);
  const onNexus = bar({ ...current, nexus: 'Fireworks Nexus · 91.3% cached' });
  assert.ok(plain(onNexus).includes(pitch));
  assert.match(onNexus, /<button class="nx-chip"[^>]*>.*Fireworks Nexus · 91\.3% cached<\/button>/);
});

await test('the Nexus card reports only what the Nexus session logs record, and stays away from other runs', async () => {
  const codex = await local('codex.jsonl', sampleCodex()), claude = await local('claude.jsonl', sampleClaude());
  const facts = nexusFacts(codex);
  assert.deepEqual([facts.sessions.length, facts.of, facts.providers, facts.models, facts.tools], [1, 1, ['fireworks-ai'], ['nexus/auto'], 11]);
  assert.deepEqual(facts.usage, { calls: 11, freshInputTokens: 29_700, cacheReadTokens: 311_300, outputTokens: 3_410, reasoningTokens: 0 });
  const card = plain(renderToStaticMarkup(createElement(NexusCard, { bundle: codex })));
  for (const fact of ['Built on Fireworks Nexus', 'fireworks-ai · nexus/auto', '91.3%of input tokens were cache reads', '311,300 cache read', '29,700 fresh input', 'Nexus sessions1', 'Model calls11', 'Tool calls11', 'Output tokens3,410',
    'Codex · nexus/auto91.3%11 model calls11 tool calls29.7k fresh input311k cache read3.4k output', 'Local Codex logs do not record which downstream model answered each call']) assert.ok(card.includes(fact), fact);
  assert.doesNotMatch(card, /\$|saved|routed to|gpt|deepseek|claude/i);

  assert.equal(nexusFacts(claude), undefined);
  assert.equal(renderToStaticMarkup(createElement(NexusCard, { bundle: claude })), '');

  const mixed = { ...codex, sessions: [claude.sessions[0], codex.sessions[0]], steps: [...claude.steps, ...codex.steps.map(s => ({ ...s, session: 1 }))] };
  const part = nexusFacts(mixed);
  assert.deepEqual([part.sessions.map(s => s.index), part.of, part.tools, part.usage], [[1], 2, 11, facts.usage]);
  assert.ok(plain(renderToStaticMarkup(createElement(NexusCard, { bundle: mixed }))).includes('Nexus sessions1 of 2'));
  const direct = { ...claude, sessions: [{ ...claude.sessions[0], requestedModel: 'nexus/auto' }] };
  assert.equal(nexusFacts(direct).sessions.length, 1);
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
