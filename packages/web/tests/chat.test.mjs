import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecipeView } from '../dist/components/RecipeView.js';
import { Stage } from '../dist/components/Stage.js';
import { HumanTurn, agentBadge, promptPreview } from '../dist/components/Turn.js';
import { comparePair, reel, units } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';
import { chapters } from '../dist/lib/recipe.js';

const SHOT = 'a'.repeat(64), SHOT_2 = 'b'.repeat(64);
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (html, piece) => html.split(piece).length - 1;
const at = minute => `2026-12-20T09:${String(minute).padStart(2, '0')}:00.000Z`;
const call = (input, exitCode = 0) => ({ name: 'exec_command', category: 'shell', input, output: 'ok', exitCode });
const usage = { calls: 1, freshInputTokens: 10, cacheReadTokens: 90, outputTokens: 5, reasoningTokens: 0 };
const step = (index, extra) => ({ index, session: 0, kind: 'milestone', title: `Step ${index + 1}`, startedAt: at(index * 2), endedAt: at(index * 2 + 1), messages: [], tools: [], usage, ...extra });
const run = (steps, session = {}) => ({
  schemaVersion: 'rungist.v1', title: 'Kiln — a glaze mixer in two prompts', summary: 'Two prompts.',
  assets: [SHOT, SHOT_2].map(sha256 => ({ sha256, mediaType: 'image/png', bytes: 10, width: 1440, height: 900 })),
  sessions: [{ agent: 'codex', provider: 'fireworks-ai', requestedModel: 'nexus/auto', startedAt: at(0), endedAt: at(30), rawSha256: 'd'.repeat(64), usage, ...session }],
  steps, redaction: { engineVersion: 'x', dropped: [], replaced: [], withheldOutputs: 0 }, provenance: { algorithm: 'sha256-chain-v1', stepHashes: steps.map(() => 'e'.repeat(64)) },
});
const FIRST = 'Build the glaze mixer with three sliders.', SECOND = 'Make the swatch update as I drag.';
const kiln = () => run([
  step(0, { kind: 'prompt', prompt: FIRST, title: 'User prompt', tools: [call('ls'), call('npm test', 1)] }),
  step(1, { tools: [call('git commit -m mixer')], messages: ['Built the mixer. All 9 tests pass.'], commit: { sha: '1111111aaaaaaa', message: 'feat: add the glaze mixer', committedAt: at(3) }, changes: { source: 'git', files: [{ path: 'src/mixer.js', status: 'added', additions: 80, deletions: 0 }] } }),
  step(2, { kind: 'checkpoint', startedAt: at(5), endedAt: at(5), commit: { sha: '1111111aaaaaaa', message: 'feat: add the glaze mixer', committedAt: at(3) }, checkpoint: { asset: SHOT, caption: 'v1: three sliders', capturedBy: 'rungist-checkpoint', tests: { status: 'pass', summary: '9/9 node --test' } } }),
  step(3, { kind: 'prompt', prompt: SECOND, title: 'User prompt' }),
  step(4, { tools: [call('npm test')], messages: ['The swatch now follows the pointer. I kept the old easing.'] }),
  step(5, { kind: 'checkpoint', startedAt: at(11), endedAt: at(11), checkpoint: { asset: SHOT_2, capturedBy: 'agent' } }),
]);
const stage = (bundle, index, extra = {}) => renderToStaticMarkup(createElement(Stage, { bundle, calls: reel(bundle).calls, player: new Player(bundle.steps.map(units)), now: { step: index, call: 0, playing: false, speed: 1 }, compare: false, onCompare() {}, nexus: undefined, onInspect() {}, onTelemetry() {}, ...extra }));
const recipe = bundle => renderToStaticMarkup(createElement(RecipeView, { bundle, onSelectStep() {}, onOpenCompare() {} }));
const turns = html => [...html.matchAll(/class="turn (turn-you|turn-agent)(?: (past|live))?"/g)].map(m => m[2] ? `${m[1]} ${m[2]}` : m[1]);

await test('a checkpoint taken after a commit joins that commit’s turn, so one prompt reads as one reply', () => {
  const told = chapters(kiln());
  assert.deepEqual(told.map(c => c.steps), [[0, 1, 2], [3, 4, 5]]);
  assert.deepEqual(told.map(c => c.promptState), ['own', 'own']);
  assert.deepEqual([told[0].commit.sha, told[0].checkpoints.map(c => c.step), told[1].checkpoints.map(c => c.before)], ['1111111aaaaaaa', [2], [2]]);
  const later = kiln();
  later.steps[2].commit = { sha: '2222222bbbbbbb', message: 'fix: clamp the sliders', committedAt: at(5) };
  assert.deepEqual(chapters(later).map(c => c.steps), [[0, 1], [2], [3, 4, 5]]);
});

await test('in the Time Machine a step with a screen shows the human prompt, then the agent’s card beside the monitor', () => {
  const html = stage(kiln(), 2);
  assert.deepEqual(turns(html), ['turn-you', 'turn-agent']);
  assert.match(html, /<div class="focus"><div class="turn turn-you"><section class="bubble " aria-label="Human prompt">.*?<\/section><\/div><div class="reply"><div class="turn turn-agent"><section class="agent-card " aria-label="Agent reply">.*?<\/section><\/div><div class="shot"/s);
  assert.equal(count(html, '<div class="bezel">'), 1);
  assert.equal(count(html, `src="/a/${SHOT}"`), 1);
  assert.doesNotMatch(html, /class="thread|class="earlier"/);
  const [bubble, card] = [html.match(/<section class="bubble ".*?<\/section>/s)[0], html.match(/<section class="agent-card ".*?<\/section>/s)[0]].map(plain);
  assert.equal(bubble, `Human Prompt 1 of 2 ${FIRST}`);
  assert.equal(card, 'Agent Codex · nexus/auto Step 3 9/9 tests passed commit 1111111 Add the glaze mixer screenshot rungist checkpoint Compare with Step 6 Inspect Diff &amp; Tools');
  assert.equal(count(card, FIRST), 0);
  assert.match(stage(kiln(), 5), /Compare with Step 3/);
});

await test('a step with no screen drops the monitor and shows the conversation so far, newest turn last', () => {
  const html = stage(kiln(), 4);
  assert.doesNotMatch(html, /class="shot"|class="bezel"|class="frame"|storybox|<img /);
  assert.match(html, /<div class="focus chat"><div class="thread sheet"><div class="thread-in"><button type="button" class="earlier" title="Go to Step 1">/);
  assert.deepEqual(turns(html), ['turn-you past', 'turn-agent past', 'turn-you', 'turn-agent']);
  const earlier = plain(html.match(/<button type="button" class="earlier".*?<\/button>/s)[0]);
  assert.equal(earlier, `Human Prompt 1 of 2 ${FIRST} Agent Steps 1–3 Worked for 5m 00s 3 actions 1 file +80 −0 1 failed, then carried on 9/9 tests passed commit 1111111 Add the glaze mixer`);
  const now = plain(html.slice(html.lastIndexOf('<div class="turn turn-you">'), html.indexOf('<footer class="transport"')));
  assert.equal(now, `Human Prompt 2 of 2 ${SECOND} Agent Codex · nexus/auto Step 5 Worked for 1m 00s 1 action Show full response &amp; actions The swatch now follows the pointer. I kept the old easing. 1 npm test The swatch now follows the pointer. I kept the old easing. Inspect Diff &amp; Tools`);
  const opening = stage(kiln(), 0);
  assert.deepEqual(turns(opening), ['turn-you', 'turn-agent']);
  assert.doesNotMatch(opening, /class="earlier"|class="shot"/);
});

await test('a prompt whose turn is still running stays lit in the thread while the agent works on', () => {
  const bundle = kiln();
  bundle.steps[1].commit = undefined; bundle.steps[2].commit = { sha: '2222222bbbbbbb', message: 'fix: clamp the sliders', committedAt: at(5) };
  bundle.steps.splice(3, 0, step(6, { tools: [call('npm run build')], commit: { sha: '3333333ccccccc', message: 'chore: build', committedAt: at(7) } }));
  bundle.steps.forEach((s, index) => { s.index = index; });
  assert.deepEqual(chapters(bundle).map(c => c.steps), [[0, 1, 2], [3], [4, 5, 6]]);
  const html = stage(bundle, 3);
  assert.deepEqual(turns(html), ['turn-you live', 'turn-agent past', 'turn-agent']);
  assert.equal(count(html, FIRST), 1);
});

await test('the recipe reads as one transcript: every prompt bubble is followed by its agent card, and the agent never repeats the prompt', () => {
  const html = recipe(kiln());
  assert.match(html, /<main class="rcp" aria-labelledby="rcp-title"><div class="rcp-in sheet">/);
  assert.deepEqual(turns(html), ['turn-you', 'turn-agent', 'turn-you', 'turn-agent']);
  assert.deepEqual([count(html, FIRST), count(html, SECOND)], [1, 1], 'each prompt is printed once, in its own bubble');
  const cards = [...html.matchAll(/<section class="agent-card ".*?<\/section>/gs)].map(m => m[0]);
  assert.equal(cards.length, 2);
  for (const card of cards) assert.doesNotMatch(card, new RegExp(`${FIRST}|${SECOND}`));
  assert.match(plain(cards[0].replace(/<div class="cx-ghost".*?<\/div><\/div>/s, '')), /^Agent Codex · nexus\/auto Worked for 5m 00s 3 actions 1 file \+80 −0 1 failed, then carried on 9\/9 tests passed commit 1111111 Show full response &amp; actions/);
  assert.match(cards[0], /<p class="agent-lead">Add the glaze mixer<\/p><figure class="rcp-shot">/);
  assert.match(plain(cards[1]), /The swatch now follows the pointer\. I kept the old easing\./);
  assert.equal(count(html, '<img '), 2);

  const quiet = run([step(0, { kind: 'prompt', prompt: FIRST, title: 'User prompt' }), step(1, { kind: 'prompt', prompt: SECOND, title: 'User prompt', messages: ['Here is the revised brief.'] })], { requestedModel: 'unknown' });
  const bare = recipe(quiet);
  assert.deepEqual(turns(bare), ['turn-you', 'turn-agent', 'turn-you', 'turn-agent']);
  const [first, second] = [...bare.matchAll(/<section class="agent-card (?:quiet)?".*?<\/section>/gs)].map(m => plain(m[0]));
  assert.equal(first, 'Agent Codex No reply or tool calls recorded in this turn');
  assert.match(second, /^Agent Codex Worked for 1m 00s 1 message Show full response .*Here is the revised brief\./);
  assert.doesNotMatch(plain(bare.replace(/<section class="bubble.*?<\/section>/gs, '')), new RegExp(`${FIRST}|${SECOND}`));
  const silent = stage(quiet, 0);
  assert.match(plain(silent), /No reply or tool calls recorded in this turn/);
  assert.doesNotMatch(silent, /Inspect Diff|class="shot"/);
});

await test('every prompt bubble says when the publisher edited it: the current one, earlier ones and the one still lit', () => {
  const edited = () => { const bundle = kiln(); bundle.steps[0].promptEdited = true; return bundle; };
  const marked = html => [...html.matchAll(/<span class="who"><b>Human<\/b><span>([^<]+)<\/span>(<em>edited by the publisher<\/em>)?<\/span>/g)].map(m => [m[1], !!m[2]]);
  assert.deepEqual(marked(stage(edited(), 2)), [['Prompt 1 of 2', true]]);
  assert.deepEqual(marked(stage(edited(), 4)), [['Prompt 1 of 2', true], ['Prompt 2 of 2', false]]);
  assert.deepEqual(marked(recipe(edited())), [['Prompt 1 of 2', true], ['Prompt 2 of 2', false]]);
  const running = edited();
  running.steps[1].commit = undefined; running.steps[2].commit = { sha: '2222222bbbbbbb', message: 'fix: clamp the sliders', committedAt: at(5) };
  running.steps.splice(3, 0, step(6, { tools: [call('npm run build')], commit: { sha: '3333333ccccccc', message: 'chore: build', committedAt: at(7) } }));
  running.steps.forEach((s, index) => { s.index = index; });
  const lit = stage(running, 3);
  assert.deepEqual(turns(lit), ['turn-you live', 'turn-agent past', 'turn-agent']);
  assert.deepEqual(marked(lit), [['Prompt 1 of 2', true]]);
  assert.deepEqual(marked(stage(kiln(), 4)), [['Prompt 1 of 2', false], ['Prompt 2 of 2', false]]);
});

await test('two checkpoints taken at one commit both stay in the turn, each with its own picture and caption', () => {
  const bundle = kiln();
  bundle.steps.splice(3, 0, step(6, { kind: 'checkpoint', startedAt: at(6), endedAt: at(6), commit: bundle.steps[2].commit, checkpoint: { asset: SHOT_2, caption: 'v1 on a phone', capturedBy: 'rungist-checkpoint' } }));
  bundle.steps.forEach((s, index) => { s.index = index; });
  bundle.steps.at(-1).checkpoint.asset = SHOT;
  const told = chapters(bundle);
  assert.deepEqual(told.map(c => c.steps), [[0, 1, 2, 3], [4, 5, 6]]);
  assert.deepEqual(told[0].checkpoints.map(c => [c.step, c.asset, c.caption, c.before]), [[2, SHOT, 'v1: three sliders', -1], [3, SHOT_2, 'v1 on a phone', 2]]);
  const card = recipe(bundle).match(/<section class="agent-card ".*?<\/section>/s)[0];
  assert.equal(count(card, '<figure class="rcp-shot">'), 2);
  assert.ok(card.indexOf(`src="/a/${SHOT}" alt="v1: three sliders"`) > 0 && card.indexOf(`src="/a/${SHOT}" alt="v1: three sliders"`) < card.indexOf(`src="/a/${SHOT_2}" alt="v1 on a phone"`));
  assert.match(plain(card), /The product at Step 3, captured with rungist checkpoint\..*The product at Step 4, captured with rungist checkpoint\. Compare before \/ after/);
});

await test('a failing test run is quoted as recorded in both views, never restated as a count of failures', () => {
  const bundle = kiln();
  bundle.steps[2].checkpoint.tests = { status: 'fail', summary: '36/38 passed, 2 failed' };
  for (const html of [stage(bundle, 2), recipe(bundle)]) {
    assert.match(plain(html), /tests fail: 36\/38 passed, 2 failed/);
    assert.doesNotMatch(plain(html), /36\/38 tests failed|tests passed/);
  }
});

await test('a long prompt opens as a short bubble with Show full prompt, and a short one has no toggle', () => {
  const long = `${'Tune the kiln curve so the glaze does not craze. '.repeat(12).trim()}\nSecond paragraph.`;
  assert.equal(promptPreview('Short ask.', 170, 2), 'Short ask.');
  const cut = promptPreview(long, 170, 2);
  assert.ok(cut.length <= 170 && cut.endsWith('…') && long.startsWith(cut.slice(0, -1)));
  assert.equal(promptPreview('one\ntwo\nthree', 170, 2), 'one\ntwo…');
  const html = renderToStaticMarkup(createElement(HumanTurn, { label: 'Prompt 2 of 6', text: long, edited: true, max: 170, lines: 2 }));
  assert.match(html, /<button type="button" class="bubble-more" aria-expanded="false">Show full prompt<\/button>/);
  assert.match(plain(html), /^Human Prompt 2 of 6 edited by the publisher Tune the kiln curve/);
  assert.doesNotMatch(html, /Second paragraph/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(HumanTurn, { label: 'Prompt', text: 'Short ask.', max: 170, lines: 2 })), /<button/);
  assert.equal(agentBadge(kiln(), 0), 'Codex · nexus/auto');
  assert.equal(agentBadge(run([], { requestedModel: 'unknown' }), 0), 'Codex');
});

await test('the stylesheet puts the human on the right and the agent on the left, on a solid reading sheet', async () => {
  const css = await readFile(new URL('../src/styles/chat.css', import.meta.url), 'utf8');
  assert.match(css, /^\.turn-you\{justify-content:flex-end\}$/m);
  assert.doesNotMatch(css, /\.turn-agent\{[^}]*justify-content/);
  assert.match(css, /^\.sheet\{background:var\(--panel\);/m);
  assert.match(css, /^\.bubble\{[^}]*background:linear-gradient\(180deg,var\(--blue\),#1D55D6\);color:#fff/m);
  assert.match(css, /^\.reply\{[^}]*min-height:230px;display:grid;grid-template-columns:minmax\(280px,400px\) minmax\(0,1fr\)/m);
});

await test('Compare opens on the previous checkpoint, or first against last from the first one, and each side lists every checkpoint', () => {
  const { steps } = kiln();
  assert.deepEqual([5, 2, 4].map(index => comparePair(steps, index)), [{ before: 2, after: 5 }, { before: 2, after: 5 }, undefined]);
  assert.equal(comparePair(steps.slice(0, 3), 2), undefined);
  assert.match(stage(kiln(), 2), /aria-pressed="false">.*?Compare with Step 6<\/button>/);
  assert.doesNotMatch(stage(run(steps.slice(0, 3)), 2), /Compare with|Hide compare/);
  const html = stage(kiln(), 2, { compare: true });
  assert.match(html, new RegExp(`<img src="/a/${SHOT}" alt="Step 3 before"[^>]*><img src="/a/${SHOT_2}" alt="Step 6"`));
  assert.match(html, /role="slider"[^>]*aria-label="Compare Step 3 with Step 6"/);
  assert.match(html, /<label class="tagL">Step 3 · BEFORE<svg.*?<select aria-label="Before checkpoint"><option value="2" selected="">Step 3 · v1: three sliders<\/option><option value="5" disabled="">Step 6 · Step 6<\/option><\/select><\/label>/);
  assert.match(html, /<label class="tagR">Step 6 · AFTER<svg.*?<select aria-label="After checkpoint"><option value="2" disabled="">Step 3 · v1: three sliders<\/option><option value="5" selected="">Step 6 · Step 6<\/option><\/select><\/label>/);
  assert.match(stage(kiln(), 5, { compare: true }), /Hide compare/);
});
