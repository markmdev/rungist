import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canonicalJson, makeTraceId, sha256, validateBundle } from '@rungist/core';
import { claimedCommits, verifyCommits } from '../dist/lib/github.js';
import { diffLines, tokenize } from '../dist/lib/highlight.js';
import { Drafting, draft, readSession } from '../dist/lib/importer.js';
import { cumulativeTree, openingStep, recovered, reel } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';
import { ProofCheck } from '../dist/lib/proof.js';
import { sampleClaude, sampleCodex } from '../dist/lib/samples.js';
import { tamperStep, tamperTarget, verifyChain } from '../dist/lib/verify.js';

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
