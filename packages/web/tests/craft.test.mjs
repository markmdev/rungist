import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sealGeometry } from '@rungist/core';
import { Clip } from '../dist/components/Clip.js';
import { CompactionRail } from '../dist/components/Compaction.js';
import { Flagships, Gallery, flagshipFacts, medium, shortTitle } from '../dist/components/Flagships.js';
import { RecipeView } from '../dist/components/RecipeView.js';
import { Mark, Rosette } from '../dist/components/Rosette.js';
import { Stage } from '../dist/components/Stage.js';
import { compaction } from '../dist/lib/compaction.js';
import { clipUrl, reel, units } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';

const POSTER = 'a'.repeat(64), FILM = 'b'.repeat(64), ROOT = 'c5f0ce250bdae711a0b98fd1586da0033ff43bd40c70fcde8e3f7cf9afcb45db';
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const call = (input, exitCode = 0) => ({ name: 'exec_command', category: 'shell', input, output: 'ok', exitCode });
const usage = { calls: 1, freshInputTokens: 10, cacheReadTokens: 90, outputTokens: 5, reasoningTokens: 0 };
const at = minute => `2026-12-19T10:${String(minute).padStart(2, '0')}:00.000Z`;
const file = (path, additions, deletions) => ({ path, status: 'modified', additions, deletions });
const step = (index, extra) => ({ index, session: 0, kind: 'milestone', title: `Step ${index + 1}`, startedAt: at(index * 2), endedAt: at(index * 2 + 1), messages: [], tools: [], usage, ...extra });
const assets = [{ sha256: POSTER, mediaType: 'image/png', bytes: 10, width: 1280, height: 720 }, { sha256: FILM, mediaType: 'video/mp4', bytes: 10, width: 1280, height: 720, durationMs: 12_000 }];
const master = step(1, {
  tools: Array.from({ length: 10 }, (_, i) => call(`render pass ${i + 1}`)),
  commit: { sha: '6e43bbf3aaaaaaa', message: 'Master the launch film', committedAt: at(3) },
  changes: { source: 'git', files: [file('film/a.js', 100, 3), file('film/b.js', 60, 4), file('film/c.js', 40, 2), file('film/d.css', 20, 1), file('film/e.html', 8, 1), file('film/f.json', 4, 1), file('film/g.md', 1, 1)] },
  checkpoint: { capturedBy: 'backfill', asset: POSTER, video: FILM },
});
const film = () => ({
  schemaVersion: 'rungist.v1', title: 'Launch film — storyboard to master', summary: 'Three prompts.', assets,
  sessions: [{ agent: 'codex', provider: 'openai', requestedModel: 'gpt-test', startedAt: at(0), endedAt: at(9), rawSha256: 'd'.repeat(64), usage }],
  steps: [step(0, { kind: 'prompt', prompt: 'Master the film at sixty frames a second.', tools: [call('ls'), call('ffprobe cut.mp4', 1), call('git status')] }), master],
  redaction: { engineVersion: 'x', dropped: [], replaced: [], withheldOutputs: 0 }, provenance: { algorithm: 'sha256-chain-v1', stepHashes: ['e'.repeat(64), 'f'.repeat(64)] },
});

await test('agent work compacts to one line of real counts: actions, files, lines and the outcome', () => {
  const work = compaction([master], assets);
  assert.deepEqual(work.parts, ['10 actions', '7 files', '+233 −13', 'MP4 checkpoint rendered']);
  assert.deepEqual([work.actions, work.files, work.additions, work.deletions, work.failed, work.commit, work.rows.length], [10, 7, 233, 13, 0, '6e43bbf', 10]);
  assert.deepEqual(compaction([master], assets.slice(0, 1)).parts.at(-1), 'screenshot checkpoint');
  assert.deepEqual(compaction([{ ...master, checkpoint: { capturedBy: 'agent', tests: { status: 'pass', summary: '9 passed' } } }]).parts.at(-1), 'tests pass');
  assert.deepEqual(compaction([{ ...master, checkpoint: undefined }]).parts.at(-1), 'commit 6e43bbf');
  assert.deepEqual(compaction([step(0, { tools: [call('ls'), call('npm test', 1), call('npm test', 2), call('npm test')] })]).parts, ['4 actions', '2 failed, then carried on']);
  assert.deepEqual(compaction([step(0, { tools: [call('ls')], changes: { source: 'git', files: [file('one.ts', 1204, 0)] } })]).parts, ['1 action', '1 file', '+1,204 −0']);
  const twice = compaction([step(0, { tools: [call('a')], changes: { source: 'git', files: [file('same.ts', 5, 1)] } }), step(1, { tools: [call('b')], changes: { source: 'git', files: [file('same.ts', 2, 2), file('other.ts', 1, 0)] } })]);
  assert.deepEqual(twice.parts, ['2 actions', '2 files', '+8 −3']);
  assert.deepEqual(compaction([step(0, { kind: 'prompt', prompt: 'Only words.' })]).parts, []);
});

await test('the compaction rail is one collapsed line that names its panel, and opens to every call', () => {
  const work = compaction([film().steps[0], master], assets);
  const shut = renderToStaticMarkup(createElement(CompactionRail, { work, variant: 'stage' }));
  const [, controls] = shut.match(/<button type="button" class="cx-line" aria-expanded="false" aria-controls="([^"]+)">/);
  assert.ok(shut.includes(`<div class="cx-body" id="${controls}" inert="">`));
  assert.match(shut, /^<div class="cx stage\s+melts\s*">/);
  assert.equal(plain(shut.match(/<button.*?<\/button>/s)[0]), '13 actions 7 files +233 −13 1 failed, then carried on MP4 checkpoint rendered Expand');
  assert.equal(shut.split('<button').length, 2);
  const ghost = shut.match(/<div class="cx-ghost" aria-hidden="true">(.*?)<\/div><\/div>/s)[1];
  assert.equal(ghost.split('<span').length - 1, 6);
  assert.equal(shut.match(/<ol class="cx-rows">(.*?)<\/ol>/s)[1].split('<li').length - 1, 13);
  assert.match(shut, /<li class="err"><i>2<\/i><span>[^<]*ffprobe cut\.mp4[^<]*<\/span><b>exit 1<\/b><\/li>/);
  const open = renderToStaticMarkup(createElement(CompactionRail, { work, variant: 'recipe', startOpen: true }, createElement('p', { className: 'extra' }, 'diffs')));
  assert.match(open, /^<div class="cx recipe open\s*">/);
  assert.match(open, /<button type="button" class="cx-line" aria-expanded="true"/);
  assert.doesNotMatch(open, /inert|cx-ghost/);
  assert.match(open, /Collapse<\/em>.*<p class="extra">diffs<\/p>/s);
  assert.equal(renderToStaticMarkup(createElement(CompactionRail, { work: compaction([step(0, { kind: 'prompt', prompt: 'Only words.' })]), variant: 'stage' })), '');
  assert.doesNotMatch(renderToStaticMarkup(createElement(CompactionRail, { work: compaction([step(0, { tools: [call('ls')] })]), variant: 'stage' })), /cx-ghost|melts/);
});

await test('a clip checkpoint is a native video served from its run, with its still as the poster and its own controls', () => {
  const html = renderToStaticMarkup(createElement(Clip, { src: clipUrl('run-0123456789abcdef', FILM), poster: `/a/${POSTER}`, label: 'First cut', durationMs: 12_000 }));
  assert.match(html, new RegExp(`<video src="/t/run-0123456789abcdef/media/${FILM}" poster="/a/${POSTER}" playsInline="" loop="" preload="metadata" aria-label="First cut"></video>`));
  assert.doesNotMatch(html, / controls| autoplay| style=/i);
  assert.match(html, /<button type="button" class="clip-play" aria-label="Play clip">/);
  assert.match(html, /<input type="range" min="0" max="1000" step="1" aria-label="Clip position" aria-valuetext="0:00 of 0:12" value="0"\/>|<input type="range"[^>]*aria-label="Clip position"[^>]*aria-valuetext="0:00 of 0:12"/);
  assert.match(html, /<span class="clip-time">0:00 \/ 0:12<\/span>/);
  assert.match(html, /<button type="button" class="clip-sound" aria-pressed="false">Sound off<\/button>/);
});

await test('the Time Machine and the recipe both play the cut at its step, and a draft with no address shows the still', () => {
  const bundle = film(), strip = reel(bundle), now = { step: 1, call: 0, playing: false, speed: 1 };
  const props = { bundle, calls: strip.calls, player: new Player(bundle.steps.map(units)), now, compare: false, onCompare() {}, nexus: undefined, onInspect() {}, onTelemetry() {} };
  const stage = renderToStaticMarkup(createElement(Stage, { ...props, id: 'film-0123456789abcdef' }));
  assert.equal(stage.split('<video').length, 2);
  assert.ok(stage.includes(`src="/t/film-0123456789abcdef/media/${FILM}" poster="/a/${POSTER}"`));
  assert.match(plain(stage), /10 actions 7 files \+233 −13 MP4 checkpoint rendered Expand/);
  assert.match(stage, /class="cx-line" aria-expanded="false"/);
  const prompt = renderToStaticMarkup(createElement(Stage, { ...props, id: 'film-0123456789abcdef', now: { ...now, step: 0 } }));
  assert.doesNotMatch(prompt, /<video/);
  assert.match(plain(prompt), /Master the film at sixty frames a second\..*3 actions 1 failed, then carried on Expand/);
  const draft = renderToStaticMarkup(createElement(Stage, props));
  assert.doesNotMatch(draft, /<video/);
  assert.ok(draft.includes(`src="/a/${POSTER}"`));

  const recipe = renderToStaticMarkup(createElement(RecipeView, { bundle, id: 'film-0123456789abcdef', onSelectStep() {}, onOpenCompare() {} }));
  assert.equal(recipe.split('<video').length, 2);
  assert.ok(recipe.includes(`src="/t/film-0123456789abcdef/media/${FILM}" poster="/a/${POSTER}"`));
  assert.match(plain(recipe), /13 actions 7 files \+233 −13 1 failed, then carried on MP4 checkpoint rendered Expand/);
  assert.match(recipe, /<div class="cx-body" id="[^"]+" inert="">/);
});

await test('the live seal is the same rosette as the card, drawn without inline styles, and says its state', () => {
  const g = sealGeometry(ROOT);
  for (const [state, said] of [['checking', 'Seal being recomputed'], ['sealed', 'Seal unaltered'], ['void', 'Seal void'], ['quiet', 'Seal not minted yet']]) {
    const html = renderToStaticMarkup(createElement(Rosette, { digest: ROOT, size: 196, state }));
    assert.match(html, new RegExp(`^<svg class="rosette ${state}" width="196" height="196" viewBox="-104 -104 208 208" role="img" aria-label="${said}\\. Drawn from sha256:${ROOT}">`));
    assert.ok(html.includes(g.bandA) && html.includes(g.rose) && html.includes(g.ticks));
    assert.doesNotMatch(html, /style=|<style|<script|<text|UNALTERED/);
    assert.equal(html.includes('rs-sweep'), state !== 'quiet');
  }
  assert.notEqual(renderToStaticMarkup(createElement(Rosette, { digest: ROOT, size: 96 })).match(/<path id="[^"]+-a" d="([^"]+)"/)[1], renderToStaticMarkup(createElement(Rosette, { digest: 'ab'.repeat(32), size: 96 })).match(/<path id="[^"]+-a" d="([^"]+)"/)[1]);
  const uses = html => html.split('<use href="#').length - 1;
  const mark = renderToStaticMarkup(createElement(Mark, { size: 24 })), own = renderToStaticMarkup(createElement(Mark, { size: 24, digest: ROOT }));
  assert.equal(uses(own), g.petals - 1); assert.equal(uses(mark), 6); assert.equal(uses(renderToStaticMarkup(createElement(Mark, { size: 24, digest: 'nope' }))), 6);
  assert.notEqual(own.replace(/rs\w+/g, ''), renderToStaticMarkup(createElement(Mark, { size: 24, digest: 'ab'.repeat(32) })).replace(/rs\w+/g, ''));
  assert.match(mark, /^<svg class="mark" width="24" height="24" viewBox="-104 -104 208 208" aria-hidden="true">/);
  assert.doesNotMatch(mark, /style=|<rect[^>]*rx=/);
});

await test('the entry row says what the product does, offers a log drop and the gallery, and switches between at most five real runs', () => {
  const run = (id, title, extra = {}) => ({ id, title, summary: '', root_hash: ROOT, step_count: 28, commit_count: 4, checkpoint_count: 2, primary_asset: POSTER, nexus_fresh_input_tokens: null, nexus_cache_read_tokens: null, ...extra });
  const runs = [run('film-0123456789abcdef', 'Astra Launch Video Cook — storyboard to master', { step_count: 6, commit_count: 3, checkpoint_count: 3 }), run('site-0123456789abcdef', 'Site2API — Browser workflow compiler', { nexus_fresh_input_tokens: 375_161, nexus_cache_read_tokens: 14_146_412 }), run('self-0123456789abcdef', 'RunGist — Self-build on Fireworks Nexus Auto', { step_count: 19, nexus_fresh_input_tokens: 179_011, nexus_cache_read_tokens: 4_362_613, primary_asset: null }), run('more-0123456789abcdef', 'A fourth run')];
  const html = renderToStaticMarkup(createElement(Flagships, { featured: runs, current: runs[1].id, onOpen() {}, onImport() {}, onBoards() {}, onGallery() {} }));
  assert.match(html, /^<section class="flag" aria-label="What HowICooked does">/);
  assert.match(html, /<h1>Show how you <em>cooked<\/em> it\.<\/h1><p>Drop in a Codex, Claude Code or Fireworks Nexus log\. HowICooked publishes the prompts, diffs and visual checkpoints, [^<]+<\/p>/);
  assert.match(html, /<button class="btn solid">.*Drop a session log<\/button><button class="btn">Browse the gallery<\/button><a class="btn" href="\/boards">Proof Boards<\/a>/);
  assert.match(html, /<nav class="flag-runs" aria-label="Featured runs"><h2><button type="button">Explore all 4 live recipes<span aria-hidden="true"> →<\/span><\/button><\/h2>/);
  const links = markup => [...markup.matchAll(/<a href="(\/t\/[^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(links(html), runs.map(r => `/t/${r.id}`));
  const seven = Array.from({ length: 7 }, (_, n) => run(`run${n}-0123456789abcdef`, `Run ${n}`));
  const crowded = renderToStaticMarkup(createElement(Flagships, { featured: seven, current: seven[6].id, onOpen() {}, onImport() {}, onBoards() {}, onGallery() {} }));
  assert.deepEqual(links(crowded), seven.slice(0, 5).map(r => `/t/${r.id}`));
  assert.match(crowded, /Explore all 7 live recipes/);
  assert.deepEqual([...html.matchAll(/<i>([^<]+)<\/i>/g)].map(m => m[1]), ['01 · Film', '02 · Compiler', '03 · Self-build', '04 · Build']);
  assert.equal(medium({ title: 'Orbital Ricochet: a sunlit ceramic arcade game', summary: '' }), 'Game');
  assert.equal(medium({ title: 'Untitled', summary: 'A landing page website rebuilt in one pass' }), 'Website');
  assert.equal(medium({ title: 'Untitled', summary: '' }), 'Build');
  assert.equal(html.split('aria-current="page"').length, 2);
  assert.match(html, /<a href="\/t\/site-0123456789abcdef" aria-current="page"/);
  assert.equal(html.split('<img').length - 1, 3);
  assert.deepEqual([...html.matchAll(/<b>([^<]+)<\/b><small>([^<]+)<\/small>/g)].map(m => [m[1], m[2]]), [
    ['Astra Launch Video Cook', '6 steps · 3 commits · 3 checkpoints'], ['Site2API', 'Fireworks Nexus · 97.4% cached · 28 steps · 4 commits'], ['RunGist', 'Fireworks Nexus · 96.1% cached · 19 steps · 4 commits'], ['A fourth run', '28 steps · 4 commits · 2 checkpoints'],
  ]);
  assert.equal(html.split('<p>').length, 2);
  assert.equal(html.split('<button').length, 4);
  const gallery = renderToStaticMarkup(createElement(Gallery, { featured: runs, current: runs[1].id, onOpen() {} }));
  assert.deepEqual([...gallery.matchAll(/<a class="gcard" href="([^"]+)"/g)].map(m => m[1]), runs.map(r => `/t/${r.id}`));
  assert.equal(gallery.split('aria-current="page"').length, 2);
  assert.equal(gallery.split('<img').length - 1, 3);
  assert.match(gallery, /<b>A fourth run<\/b>/);
  assert.doesNotMatch(html, /class="card|grid/);
  assert.equal(shortTitle('Plain title'), 'Plain title');
  assert.equal(flagshipFacts(run('x', 'y', { step_count: 1, commit_count: 0, checkpoint_count: 0 })), '1 step');
});
