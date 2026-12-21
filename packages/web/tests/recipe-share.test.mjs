import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecipeView } from '../dist/components/RecipeView.js';
import { ShareKitModal } from '../dist/components/ShareKitModal.js';
import { Stage } from '../dist/components/Stage.js';
import { reel, units } from '../dist/lib/model.js';
import { Player } from '../dist/lib/player.js';
import { draft, readSession } from '../dist/lib/importer.js';
import { compaction } from '../dist/lib/compaction.js';
import { agentLink, badgeMarkdown, callRows, chapters, factLine, postLength, promptChapters, receiptName, recipeFacts, reportBlocks, sharePost, stepLink, when } from '../dist/lib/recipe.js';
import { sampleCodex } from '../dist/lib/samples.js';

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const SHOT_A = 'a'.repeat(64), SHOT_B = 'b'.repeat(64);
const usage = (fresh, cached) => ({ calls: 1, freshInputTokens: fresh, cacheReadTokens: cached, outputTokens: 100, reasoningTokens: 0 });
const at = minute => `2026-12-16T21:${String(minute).padStart(2, '0')}:00.000Z`;
const call = (input, exitCode = 0) => ({ name: 'exec_command', category: 'shell', input, output: 'ok', exitCode });
function step(index, extra) {
  return { index, session: 0, kind: 'milestone', title: `Step ${index + 1}`, startedAt: at(index * 2), endedAt: at(index * 2 + 1), messages: [], tools: [call('npm test')], usage: usage(100, 900), ...extra };
}
function story(options = {}) {
  const session = (provider, model) => ({ agent: 'codex', provider, requestedModel: model, startedAt: at(0), endedAt: at(20), rawSha256: 'c'.repeat(64), usage: usage(40_000, 960_000), repo: { url: 'https://github.com/example/orchard.git', branch: 'main' } });
  return {
    title: options.title ?? 'Orchard — a pricing page built in one sitting',
    summary: 'Two sessions, three commits.',
    sessions: [session('fireworks-ai', 'nexus/auto'), session(options.provider ?? 'fireworks-ai', options.model ?? 'nexus/auto')],
    assets: [{ sha256: SHOT_A, mediaType: 'image/png', bytes: 10, width: 1440, height: 900 }, { sha256: SHOT_B, mediaType: 'image/png', bytes: 10, width: 1440, height: 900 }],
    steps: [
      step(0, { kind: 'prompt', prompt: 'Build the pricing page with three tiers.', promptEdited: true, tools: [call('ls'), call('npm test', 1)] }),
      step(1, {
        messages: ['Starting.', 'The page is in place.\n\n- Three tiers render\n- Tests pass'],
        commit: { sha: '1111111aaaaaaa', message: 'feat(web): add the pricing page\n\nbody', committedAt: at(3) },
        changes: { source: 'git', files: [{ path: 'src/Pricing.tsx', status: 'added', additions: 120, deletions: 0 }, { path: 'src/App.tsx', status: 'modified', additions: 4, deletions: 2 }] },
        checkpoint: { asset: SHOT_A, caption: 'Three tiers', capturedBy: 'agent', tests: { status: 'pass', summary: '12 passed' } },
      }),
      step(2, { tools: [call('npm run build')] }),
      step(3, {
        commit: { sha: '2222222bbbbbbb', message: 'fix: align the tier cards', committedAt: at(7) },
        changes: { source: 'git', files: [{ path: 'src/Pricing.tsx', status: 'modified', additions: 9, deletions: 5 }] },
        checkpoint: { asset: SHOT_B, capturedBy: 'backfill' },
      }),
      step(4, { session: 1, kind: 'prompt', tools: [] }),
      step(5, { session: 1, commit: { sha: '3333333ccccccc', message: 'Ship the comparison table', committedAt: at(11) }, messages: ['Shipped.'] }),
      step(6, { session: 1, messages: ['Nothing was pushed.'] }),
    ],
    redaction: { engineVersion: 'test', dropped: [], withheldOutputs: 0, replaced: [], reviewedByPublisher: true },
  };
}
const sample = async () => {
  const result = await draft(await readSession('codex.jsonl', new TextEncoder().encode(sampleCodex())), { title: 'Sample run', summary: '', literals: [] });
  assert.equal(result.ok, true);
  return result.bundle;
};

await test('a build reads as chapters: a prompt opens one, a commit closes one, loose ends fold back', () => {
  const told = chapters(story());
  assert.deepEqual(told.map(c => c.steps), [[0, 1], [2, 3], [4, 5, 6]]);
  assert.deepEqual(told.map(c => c.promptState), ['own', 'continues', 'unpublished']);
  assert.deepEqual(told.map(c => compaction(c.steps.map(i => story().steps[i])).lead), ['Add the pricing page', 'Align the tier cards', 'Ship the comparison table']);
  const [first, second, third] = told;
  assert.deepEqual(first.prompt, { step: 0, text: 'Build the pricing page with three tiers.', edited: true });
  assert.deepEqual([first.files, first.additions, first.deletions, first.tools, first.failed], [2, 124, 2, 3, 1]);
  assert.equal(first.commit.url, 'https://github.com/example/orchard/commit/1111111aaaaaaa');
  assert.equal(first.tests.status, 'pass');
  assert.deepEqual(first.checkpoints.map(c => [c.step, c.before, c.caption]), [[1, -1, 'Three tiers']]);
  assert.equal(second.prompt, undefined);
  assert.deepEqual(second.checkpoints.map(c => [c.step, c.before, c.caption]), [[3, 1, undefined]]);
  assert.equal(third.prompt, undefined);
  assert.deepEqual(third.checkpoints, []);
});

await test('a prompt left out inside one session is not called a new session in Recipe or on the Stage', () => {
  const bundle = story(), { steps } = bundle;
  for (const step of steps) step.session = 0;
  bundle.sessions.length = 1;
  const omitted = chapters(bundle).find(chapter => chapter.steps[0] === 4);
  assert.deepEqual([omitted.promptState, omitted.newSession], ['unpublished', false]);
  const recipe = text(renderToStaticMarkup(createElement(RecipeView, { bundle, onSelectStep() {}, onOpenCompare() {} })));
  assert.match(recipe, /The publisher did not publish this prompt\./);
  assert.doesNotMatch(recipe, /A new session starts here/);
  const player = new Player(steps.map(units)), { calls } = reel(bundle);
  const stage = text(renderToStaticMarkup(createElement(Stage, { bundle, calls, player, now: { step: 4, call: 0, playing: false, speed: 1 } })));
  assert.match(stage, /The publisher did not publish this prompt\./);
  assert.doesNotMatch(stage, /A new session starts here/);
});

await test('Stage stops at unpublished prompts and session boundaries just like Recipe', () => {
  const bundle = story(), { steps } = bundle;
  const player = new Player(steps.map(units)), { calls } = reel(bundle);
  const markup = step => renderToStaticMarkup(createElement(Stage, { bundle, calls, player, now: { step, call: 0, playing: false, speed: 1 } }));
  const stage = step => text(markup(step)), now = step => text(markup(step).replace(/<button type="button" class="earlier".*?<\/button>/gs, ''));
  assert.ok(stage(3).includes(steps[0].prompt));
  assert.ok(stage(5).includes(steps[0].prompt), 'the earlier exchange left the thread');
  assert.match(stage(3), /Step 4 of 7 Click a step to scrub v1 → v2 /);
  assert.equal(chapters(bundle).at(-1).promptState, 'unpublished');
  assert.ok(!now(5).includes(steps[0].prompt), 'inherited the preceding session’s prompt');
  assert.match(stage(4), /A new session starts here\. The publisher did not publish this session’s prompt\./);
  assert.match(stage(5), /The publisher did not publish this session’s prompt\./);
  assert.doesNotMatch(stage(5), /A new session starts here/, 'repeated the session start on a later step');
  steps[4].kind = 'milestone';
  assert.equal(chapters(bundle).at(-1).promptState, 'none');
  assert.ok(!now(5).includes(steps[0].prompt), 'crossed a session boundary');
  assert.match(stage(4), /A new session starts here\. No prompt was recorded for this session\./);
  assert.match(stage(5), /No prompt was recorded for this session\./);
  assert.doesNotMatch(stage(5), /A new session starts here/, 'repeated the session start on a later step');
  steps[2].kind = 'prompt';
  assert.ok(!stage(3).includes(steps[0].prompt), 'skipped an unpublished prompt in the same session');
  assert.match(stage(3), /The publisher did not publish this prompt\./);
  steps[2].prompt = '   ';
  assert.match(stage(3), /The publisher did not publish this prompt\./);
  steps[0].kind = 'milestone';
  delete steps[0].prompt;
  assert.match(stage(0), /No prompt is recorded before this step\./);
});

await test('a run with no commits still tells one chapter per prompt', async () => {
  const bundle = await sample(), told = chapters(bundle);
  assert.equal(told.length, bundle.steps.filter(s => s.kind === 'prompt').length);
  assert.deepEqual(told.flatMap(c => c.steps), bundle.steps.map(s => s.index));
  assert.ok(told.every(c => c.prompt && !c.commit));
});

await test('the fact line states only what the bundle holds', async () => {
  assert.deepEqual(factLine(recipeFacts(story())), ['7 steps', '3 GitHub commits', '96.0% cache read on Fireworks Nexus']);
  assert.deepEqual(factLine(recipeFacts(story({ provider: 'anthropic', model: 'claude-fable-5-2' }))), ['7 steps', '3 GitHub commits', '96.0% cache read']);
  const uncached = story();
  for (const session of uncached.sessions) session.usage.cacheReadTokens = 0;
  for (const s of uncached.steps) delete s.commit;
  assert.deepEqual(factLine(recipeFacts(uncached)), ['7 steps']);
  const plain = recipeFacts(await sample());
  assert.equal(plain.commits, 0);
  assert.equal(plain.repo, undefined);
});

await test('the post for X carries real numbers, the link, and fits the limit', async () => {
  const url = 'https://rungist.example/t/orchard-0123456789abcdef';
  const post = sharePost(story(), url);
  assert.equal(post, `Orchard — a pricing page built in one sitting\n\nThe whole build, not a screenshot: the prompts, 7 steps and 3 commits you can check on GitHub. 96.0% of input tokens were cache reads on Fireworks Nexus.\n\n${url}`);
  const long = sharePost(story({ title: 'A very long title about the pricing page '.repeat(12) }), url);
  assert.ok(postLength(long, url) <= 280);
  assert.ok(long.endsWith(url));
  assert.match(long.split('\n')[0], /…$/);
  const bare = sharePost(await sample(), url);
  assert.doesNotMatch(bare, /commit|GitHub/);
  const other = sharePost(story({ provider: 'anthropic', model: 'claude-fable-5-2' }), url);
  assert.doesNotMatch(other, /Fireworks/);
});

await test('badge, agent link and receipt name are built from the trace URL and title', () => {
  const url = 'https://rungist.example/t/orchard-0123456789abcdef';
  assert.equal(badgeMarkdown(url), `[![HowICooked verified](${url}/badge.svg)](${url})`);
  assert.equal(agentLink(url), `${url}.md`);
  assert.equal(receiptName('Orchard — a Pricing Page!'), 'orchard-a-pricing-page-howicooked-receipt.png');
  assert.equal(receiptName('Café déjà vu'), 'cafe-deja-vu-howicooked-receipt.png');
  assert.equal(receiptName('日本語'), 'run-howicooked-receipt.png');
  assert.ok(receiptName('x'.repeat(200)).length <= 60 + '-howicooked-receipt.png'.length);
});

await test('an agent report splits into paragraphs and lists; times read in UTC', () => {
  assert.deepEqual(reportBlocks('Done.\nAll green.\n\n- one\n- two\n  wrapped\n\n1. first\n2) second'), [
    { kind: 'p', text: 'Done. All green.' },
    { kind: 'ul', items: ['one', 'two wrapped'] },
    { kind: 'ul', items: ['first', 'second'] },
  ]);
  assert.deepEqual(reportBlocks('Intro:\n- a\n- b'), [{ kind: 'p', text: 'Intro:' }, { kind: 'ul', items: ['a', 'b'] }]);
  assert.deepEqual(when('2026-12-16T21:50:07.000Z'), { date: '16 Dec 2026', time: '21:50 UTC' });
  assert.deepEqual(when('not a date'), { date: '', time: '' });
});

await test('runs of withheld calls collapse to one honest line and never show their input', () => {
  const held = (exitCode, withheld = 'outside-workspace') => ({ ...call('secret', exitCode), input: '[command withheld: named a path outside the workspace]', output: undefined, withheld });
  assert.deepEqual(callRows([held(0), held(0), held(0), call('npm test'), held(1), held(0), held(0, 'publisher'), held(0, 'publisher'), call('npm run build', 2)]), [
    { text: '3 calls withheld: each named a path outside the workspace', held: true, exit: undefined },
    { text: 'npm test', held: false, exit: undefined },
    { text: 'Withheld: this call named a path outside the workspace', held: true, exit: 1 },
    { text: 'Withheld: this call named a path outside the workspace', held: true, exit: undefined },
    { text: '2 calls withheld by the publisher', held: true, exit: undefined },
    { text: 'npm run build', held: false, exit: 2 },
  ]);
});

await test('the recipe shows prompt, checkpoint and one outcome line, and keeps raw calls behind a disclosure', () => {
  const html = renderToStaticMarkup(createElement(RecipeView, { bundle: story(), onSelectStep() {}, onOpenCompare() {}, onOpenShare() {} }));
  assert.match(html, /<h1[^>]*>Orchard — a pricing page built in one sitting<\/h1>/);
  assert.match(html, /Build the pricing page with three tiers\./);
  assert.match(html, /edited by the publisher/);
  assert.equal(html.match(/Copy prompt/g).length, 1);
  assert.match(html, /A new session starts here\. The publisher did not publish this session’s prompt\./);
  assert.doesNotMatch(html, /Same prompt|What the agent built/);
  assert.deepEqual([...html.matchAll(/class="cx-line".*?<\/button>/gs)].map(m => text(m[0].slice(m[0].indexOf('>') + 1))), [
    'Worked for 3m 00s 3 actions 2 files +124 −2 1 failed, then carried on tests pass: 12 passed commit 1111111 Show full response &amp; actions', 'Worked for 3m 00s 2 actions 1 file +9 −5 commit 2222222 Show actions', 'Worked for 5m 00s 2 actions commit 3333333 Show full response &amp; actions',
  ]);
  assert.equal(html.match(/Compare before \/ after/g).length, 1);
  assert.match(html, new RegExp(`href="https://github.com/example/orchard/commit/1111111aaaaaaa"[^>]*>Open commit 1111111<`));
  assert.match(html, /\+124/);
  assert.match(html, /Share this build/);
  assert.equal(html.match(/aria-expanded="false"/g).length >= 3, true);
  assert.doesNotMatch(html, /aria-expanded="true"/);
  const rails = [...html.matchAll(/<button type="button" class="cx-line" aria-expanded="false" aria-controls="([^"]+)">/g)].map(m => m[1]);
  assert.ok(rails.length >= 3);
  for (const id of rails) assert.ok(html.includes(`<div class="cx-body" id="${id}" inert="">`), id);
  assert.equal(html.split('class="cx-body"').length - 1, rails.length);
  assert.doesNotMatch(html.replace(/<div class="cx-body".*?<\/ol>.*?<\/div><\/div><\/div>/gs, '').replace(/<div class="cx-ghost".*?<\/div><\/div>/gs, ''), /npm test|npm run build/);
  assert.equal(html.match(/<img /g).length, 2);
});

await test('the recipe hides sharing until the trace is published', async () => {
  const html = renderToStaticMarkup(createElement(RecipeView, { bundle: await sample(), onSelectStep() {}, onOpenCompare() {} }));
  assert.doesNotMatch(html, /Share this build/);
  assert.doesNotMatch(html, /Compare before \/ after/);
});

await test('the share kit offers the receipt, the post, the badge and the agent link for the real trace URL', () => {
  const url = 'https://rungist.example/t/orchard-0123456789abcdef';
  const kit = props => renderToStaticMarkup(createElement(ShareKitModal, { trace: story(), step: 11, onCopyAgent() {}, onPrCard() {}, onClose() {}, ...props }));
  const html = kit({ traceUrl: url });
  assert.match(html, /role="dialog"/);
  assert.equal(stepLink(url, 11), `${url}#s12`);
  for (const label of ['Copy link to Step 12', 'Copy for Agent', 'Open PR Card']) assert.match(html, new RegExp(label));
  assert.match(html, /<code>#s12<\/code>/);
  const unpublished = kit({ traceUrl: undefined });
  assert.match(unpublished, /local preview\. Publish it to get its link/);
  assert.doesNotMatch(unpublished, /card\.svg|badge\.svg|Copy link|Post for X|undefined/);
  for (const label of ['Copy for Agent', 'Open PR Card']) assert.match(unpublished, new RegExp(label));
  assert.match(html, /aria-modal="true"/);
  assert.match(html, new RegExp(`src="${url}/card.svg"`));
  assert.match(html, new RegExp(`src="${url}/badge.svg"`));
  for (const label of ['Download PNG receipt', 'Copy link', 'Copy post', 'Copy badge', 'Copy Markdown link']) assert.match(html, new RegExp(label));
  assert.match(html, /7 steps and 3 commits you can check on GitHub/);
  assert.match(html, new RegExp(`${url}\\.md`));
  assert.doesNotMatch(html, /data:image|style="/);
});

await test('prompts only keeps every published prompt, in order, with its edit label and the outcome it led to', () => {
  const list = chapters(story()), prompts = promptChapters(list);
  assert.ok(prompts.length > 0 && prompts.length < list.length);
  assert.deepEqual(prompts.map(c => c.prompt.text), list.filter(c => c.prompt).map(c => c.prompt.text));
  const html = renderToStaticMarkup(createElement(RecipeView, { bundle: story(), onSelectStep() {}, onOpenCompare() {} }));
  assert.match(html, new RegExp(`aria-pressed="true">All chapters<i>${list.length}</i>`));
  assert.match(html, new RegExp(`aria-pressed="false">Prompts only<i>${prompts.length}</i>`));
  const silent = story();
  silent.steps = silent.steps.map(({ prompt, promptEdited, ...rest }) => rest);
  assert.doesNotMatch(renderToStaticMarkup(createElement(RecipeView, { bundle: silent, onSelectStep() {}, onOpenCompare() {} })), /Prompts only/);
});

await test('a long model name in the recipe closing line can wrap on a phone', async () => {
  const css = await (await import('node:fs/promises')).readFile(new URL('../src/styles/share-recipe.css', import.meta.url), 'utf8');
  assert.match(css, /^\.rcp-end p\{[^}]*overflow-wrap:anywhere/m);
  assert.match(css, /^@media \(max-width:760px\)\{\.rcp\{flex:none;overflow:visible\}\}$/m);
});
