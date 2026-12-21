import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { agentPrompt, canonicalJson, computeStepHashes, installCommand, isVideo, publishCommand } from '@rungist/core';
import { listen, memory, staticAssets } from '../../worker/dist/tests/harness.js';
import { sampleCodex } from '../dist/lib/samples.js';

const run = promisify(execFile);
const { env, db } = memory(staticAssets(new URL('../../worker/public/', import.meta.url)));
const server = await listen(env), browser = await chromium.launch({ channel: 'chromium' });

const seeded = await run(process.execPath, [fileURLToPath(new URL('../../../scripts/seed-showcase.mjs', import.meta.url)), '--endpoint', server.origin]);
const filmId = seeded.stdout.match(/^http:\/\/127\.0\.0\.1:\d+\/t\/([a-z0-9-]+)$/m)[1];
const film = JSON.parse(await readFile(new URL('../../../fixtures/astra-launch-film/bundle.json', import.meta.url), 'utf8'));
const clips = film.assets.filter(isVideo).map(asset => asset.sha256), stills = film.assets.filter(asset => !isVideo(asset)).map(asset => asset.sha256);
const clipStep = film.steps.findIndex(step => step.checkpoint?.video) + 1;

const DESKTOP = { viewport: { width: 1440, height: 900 } }, PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
async function open(t, path, device = DESKTOP) {
  const context = await browser.newContext(device), page = await context.newPage(), problems = [], requested = [];
  t.after(() => context.close());
  page.on('pageerror', error => problems.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  // WHY: a video element cancels its own range request when it seeks, which is not a failure of the page.
  page.on('requestfailed', request => { if (request.failure()?.errorText !== 'net::ERR_ABORTED') problems.push(`${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText}`); });
  page.on('response', response => { if (response.status() >= 400) problems.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  page.on('request', request => requested.push(request));
  await page.goto(server.origin + path);
  return { page, problems, requested };
}

const SECRET = 'CobaltPineProject';
async function importSample(page) {
  const rows = sampleCodex(Date.now()).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const prompt = rows.find(row => row.type === 'response_item' && row.payload.type === 'message' && row.payload.role === 'user').payload.content[0];
  prompt.text = `${SECRET} ${prompt.text}`;
  await page.getByRole('button', { name: 'Drop a log', exact: true }).first().click();
  await page.locator('.modal input[type=file]').setInputFiles({ name: 'rollout-sample.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(rows.map(row => JSON.stringify(row)).join('\n')) });
  await page.getByRole('button', { name: 'Publish unlisted link' }).click({ trial: true });
  await page.getByText('Edit the prompt or remove more values').click();
  assert.match(await page.locator('.edits textarea').first().inputValue(), new RegExp(`^${SECRET} `));
}
const actions = page => page.evaluate(() => [...document.querySelectorAll('.modal-f .row button')].map(button => [button.textContent, button.disabled]));

await test('a value added under Also remove is gone from what Publish sends, however fast Publish is pressed', async t => {
  const { page, problems, requested } = await open(t, '/');
  await importSample(page);
  await page.locator('textarea[placeholder="acme-internal"]').fill(SECRET);
  const markdown = await publishAndCheckRedaction(page, requested);
  assert.ok(markdown.includes('Prompt: \\[REDACTED\\] Add a pricing page'));
  assert.deepEqual(problems, []);
});

await test('Back to publish keeps the previewed redaction and prompt in the POST, JSON and Markdown', async t => {
  const { page, problems, requested } = await open(t, '/');
  await importSample(page);
  await page.getByLabel('Also remove', { exact: false }).fill(SECRET);
  await page.getByLabel('Prompt preview', { exact: false }).fill(SECRET + ' Show the annual plan');
  await page.getByRole('button', { name: 'Preview in viewer' }).click();
  await page.getByRole('button', { name: 'Read Recipe' }).click();
  await page.getByText('[REDACTED] Show the annual plan', { exact: true }).first().waitFor();
  assert.ok(!(await page.locator('main').innerText()).includes(SECRET));
  assert.equal(requested.some(request => request.method() === 'POST'), false);
  await page.getByRole('button', { name: 'Back to publish' }).click();
  const markdown = await publishAndCheckRedaction(page, requested);
  assert.ok(markdown.includes('Prompt \\[Edited by publisher\\]: \\[REDACTED\\] Show the annual plan'));
  assert.deepEqual(problems, []);
});

async function publishAndCheckRedaction(page, requested) {
  await page.getByRole('button', { name: 'Publish unlisted link' }).click();
  await page.waitForURL(/\/t\/[a-z0-9-]+$/);
  const id = new URL(page.url()).pathname.slice(3), posts = requested.filter(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/traces').map(request => request.postData());
  assert.equal(posts.length, 1);
  const json = await (await fetch(`${server.origin}/t/${id}.json`)).text(), markdown = await (await fetch(`${server.origin}/t/${id}.md`)).text();
  assert.equal(json, posts[0]);
  for (const [name, text] of [['the POST body', posts[0]], ['the public JSON', json], ['the public Markdown', markdown]]) assert.equal(text.split(SECRET).length - 1, 0, `${name} still holds the value the publisher removed`);
  assert.ok(JSON.parse(json).redaction.replaced.some(row => row.rule === 'literal'));
  return markdown;
}

await test('Preview and Publish switch off on the keystroke and come back only for a draft of the current text', async t => {
  const { page, problems } = await open(t, '/');
  await importSample(page);
  assert.deepEqual(await actions(page), [['Preview in viewer', false], ['Publish unlisted link', false]]);
  const onKeystroke = await page.evaluate(() => {
    const field = document.querySelector('.modal input[maxlength="120"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Renamed before publishing');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return [...document.querySelectorAll('.modal-f .row button')].map(button => button.disabled);
  });
  assert.deepEqual(onKeystroke, [true, true]);
  await page.getByRole('button', { name: 'Preview in viewer' }).click();
  await page.locator('main.stage').waitFor();
  assert.match(await page.title(), /Renamed before publishing/);
  assert.deepEqual(problems, []);
});

const clip = page => page.evaluate(() => {
  const video = document.querySelector('main.stage video'), slider = document.querySelector('main.stage .clip input[type=range]');
  return { at: video.currentTime, length: video.duration, slider: Number(slider.value), paused: video.paused, ready: video.readyState, width: video.videoWidth };
});

await test('a clip checkpoint plays in the page, and the position slider follows it so the arrow keys step from where it is', async t => {
  const { page, problems, requested } = await open(t, `/t/${filmId}?step=${clipStep}`);
  await page.waitForFunction(() => { const video = document.querySelector('main.stage video'); return video && video.readyState >= 2 && video.currentTime > 0.2; }, null, { timeout: 30_000 });
  const early = await clip(page);
  assert.ok(early.ready >= 2 && early.width > 0 && !early.paused);
  await page.waitForFunction(() => document.querySelector('main.stage video').currentTime > 2, null, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Pause clip' }).click();
  // WHY: the slider is brought level when the pause event arrives, a moment after the click returns.
  await page.waitForFunction(() => { const video = document.querySelector('main.stage video'); return video.paused && Number(document.querySelector('main.stage .clip input[type=range]').value) === Math.round(video.currentTime / video.duration * 1000); });
  const paused = await clip(page), tick = paused.length / 1000;
  assert.ok(paused.at > early.at + 1.5, `played from ${early.at}s to ${paused.at}s`);
  assert.ok(Math.abs(paused.slider * tick - paused.at) <= tick, `slider at ${paused.slider} of 1000 while the clip is at ${paused.at}s of ${paused.length}s`);
  await page.getByLabel('Clip position').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => !document.querySelector('main.stage video').seeking);
  const stepped = await clip(page);
  assert.equal(stepped.slider, paused.slider + 1);
  assert.ok(stepped.at > paused.at - tick && stepped.at <= paused.at + 2 * tick, `ArrowRight moved the clip from ${paused.at}s to ${stepped.at}s`);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => !document.querySelector('main.stage video').seeking);
  const back = await clip(page);
  assert.equal(back.slider, paused.slider - 1);
  assert.ok(Math.abs(back.at - (paused.slider - 1) * tick) <= tick);
  const media = requested.map(request => new URL(request.url()).pathname).filter(path => path.includes('/media/'));
  assert.ok(media.length > 0 && media.every(path => path.startsWith(`/t/${filmId}/media/`) && clips.includes(path.split('/').at(-1))));
  assert.deepEqual(problems, []);
});

await test('pressing the compacted line opens the panel beneath it to its real height, and pressing again closes it', async t => {
  const { page, problems } = await open(t, `/t/${filmId}`);
  let found = 0;
  for (let step = 1; step <= film.steps.length && !found; step++) {
    await page.goto(`${server.origin}/t/${filmId}?step=${step}`);
    await page.locator('main.stage').waitFor();
    if (await page.locator('main.stage button.cx-line').count()) found = step;
  }
  assert.ok(found > 0, 'no step of the film shows compacted agent work');
  const height = () => page.evaluate(() => document.querySelector('main.stage .cx-body').getBoundingClientRect().height);
  const settle = wanted => page.waitForFunction(open => { const body = document.querySelector('main.stage .cx-body'); return body.inert !== open && body.getAnimations({ subtree: true }).length === 0 && document.querySelector('main.stage .cx').getAnimations().length === 0; }, wanted);
  const line = page.locator('main.stage button.cx-line');
  assert.equal(await line.getAttribute('aria-expanded'), 'false');
  const closed = await height();
  await line.click();
  await settle(true);
  const opened = await height(), rows = await page.locator('main.stage .cx-rows li').count();
  assert.equal(await line.getAttribute('aria-expanded'), 'true');
  assert.ok(rows > 0 && opened >= closed + rows * 12, `panel went from ${closed}px to ${opened}px for ${rows} rows`);
  await line.click();
  await settle(false);
  assert.ok(Math.abs(await height() - closed) < 1);
  assert.deepEqual(problems, []);
});

await test('the Proof & Privacy inspector hashes every clip from its run and every still from the asset store', async t => {
  const { page, problems, requested } = await open(t, `/t/${filmId}`);
  await page.locator('button.seal').click();
  await page.getByText(`${film.assets.length} of ${film.assets.length} media files match their SHA-256`).waitFor({ timeout: 60_000 });
  const fetched = new Set(requested.filter(request => request.resourceType() === 'fetch').map(request => new URL(request.url()).pathname));
  for (const hash of clips) { assert.ok(fetched.has(`/t/${filmId}/media/${hash}`), `clip ${hash.slice(0, 8)} was not hashed from its run`); assert.equal(fetched.has(`/a/${hash}`), false); }
  for (const hash of stills) assert.ok(fetched.has(`/a/${hash}`), `still ${hash.slice(0, 8)} was not hashed`);
  assert.equal(clips.length + stills.length, film.assets.length);
  assert.deepEqual(problems, []);
});

await test('on a phone the selected inspector tab sits whole inside the tab strip, on opening and after every switch', async t => {
  const { page, problems } = await open(t, `/t/${filmId}`, PHONE);
  await page.locator('button.seal').click();
  await page.locator('.drawer [role=tab][aria-selected=true]').waitFor();
  const selected = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => {
    const strip = document.querySelector('.drawer .tabs').getBoundingClientRect(), tab = document.querySelector('.drawer [role=tab][aria-selected=true]'), box = tab.getBoundingClientRect();
    done({ tab: tab.textContent, cutLeft: Math.max(0, Math.round(strip.left - box.left)), cutRight: Math.max(0, Math.round(box.right - strip.right)) });
  })));
  assert.deepEqual(await selected(), { tab: 'Proof & Privacy', cutLeft: 0, cutRight: 0 });
  const labels = await page.locator('.drawer [role=tab]').allTextContents();
  for (const label of [...labels, ...labels.toReversed()]) {
    await page.evaluate(name => [...document.querySelectorAll('.drawer [role=tab]')].find(tab => tab.textContent === name).click(), label);
    assert.deepEqual(await selected(), { tab: label, cutLeft: 0, cutRight: 0 });
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(problems, []);
});

await test('a blocked clipboard says so on the install block and returns focus to Copy agent prompt', async t => {
  const { page, problems } = await open(t, '/');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    document.execCommand = () => false;
  });
  await page.getByRole('tab', { name: 'Point your agent' }).click();
  const copy = page.locator('.inst-copy');
  assert.equal(await copy.innerText(), 'Copy agent prompt');
  await copy.focus();
  await page.keyboard.press('Enter');
  await page.locator('.inst-copy.blocked').getByText('Copy was blocked').waitFor();
  assert.ok(await copy.evaluate(button => button === document.activeElement));
  assert.deepEqual(problems, []);
});

async function reviewForBoard(page, name) {
  await page.getByRole('button', { name: 'New Board' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create Board' }).click();
  await page.getByRole('button', { name: 'Publish Run to Board' }).click();
  await page.getByRole('button', { name: 'Load sample dirty Codex/Nexus log' }).click();
  await page.getByRole('button', { name: 'Publish to board' }).click({ trial: true });
}

await test('switching a board import to unlisted survives preview', async t => {
  const { page, problems } = await open(t, '/boards');
  await reviewForBoard(page, 'Private review');
  const destination = page.getByRole('combobox', { name: 'Publish to' });
  await destination.selectOption({ label: 'Unlisted link only' });
  await page.getByRole('button', { name: 'Preview in viewer' }).click();
  await page.getByRole('button', { name: 'Back to publish' }).click();
  assert.equal(await destination.inputValue(), '');
  await page.getByRole('button', { name: 'Publish unlisted link' }).click();
  await page.waitForURL(/\/t\/[a-z0-9-]+$/);
  assert.deepEqual((await (await fetch(server.origin + '/api/boards/private-review')).json()).traces, []);
  assert.deepEqual(problems, []);
});

await test('when the board disappears the publisher sees a live link, a board warning and a working Delete button', async t => {
  const { page } = await open(t, '/boards');
  await reviewForBoard(page, 'Launch week');
  const put = env.BUCKET.put;
  t.mock.method(env.BUCKET, 'put', async (...args) => {
    const stored = await put(...args);
    const removed = await fetch(server.origin + '/api/boards/launch-week', { method: 'DELETE', headers: { 'X-Admin-Token': env.ADMIN_TOKEN } });
    assert.equal(removed.status, 204);
    return stored;
  });
  await page.getByRole('button', { name: 'Publish to board' }).click();
  await page.waitForURL(/\/t\/[a-z0-9-]+$/);
  assert.match(await page.locator('.toast').innerText(), /published.*not added to the board/i);
  const url = page.url();
  await page.getByRole('button', { name: 'Delete trace' }).click();
  await page.waitForURL(server.origin + '/');
  assert.equal((await fetch(url + '.json')).status, 404);
});

await test('two steps citing one SHA show one commit in the listing, SVG and Recipe', async t => {
  const bundle = structuredClone(film);
  const commit = bundle.steps.find(step => step.commit).commit;
  for (const step of bundle.steps) delete step.commit;
  bundle.steps[1].commit = bundle.steps[3].commit = commit;
  bundle.provenance.stepHashes = await computeStepHashes(bundle.steps);
  const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'X-Admin-Token': env.ADMIN_TOKEN }, body: canonicalJson(bundle) });
  assert.equal(published.status, 201);
  const { id } = await published.json();
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  const svg = await (await fetch(server.origin + '/t/' + id + '/card.svg')).text();
  const { page, problems } = await open(t, '/t/' + id);
  await page.getByRole('button', { name: 'Read Recipe' }).click();
  const recipe = await page.locator('main.rcp header').first().innerText();
  assert.deepEqual({
    listing: traces.find(row => row.id === id).commit_count,
    card: svg.replace(/<[^>]+>/g, ' ').match(/\b\d+\s+COMMITS?\b/)?.[0].replace(/\s+/g, ' '),
    recipe: recipe.match(/\b\d+ (?:GitHub )?commits?\b/i)?.[0].replace(/GitHub /i, '').toLowerCase(),
  }, { listing: 1, card: '1 COMMIT', recipe: '1 commit' });
  assert.deepEqual(problems, []);
});

await test('pressing a step label on the timeline opens that step, the last one included, on desktop and phone', async t => {
  const last = film.steps.length - 1;
  for (const device of [DESKTOP, PHONE]) {
    const { page, problems } = await open(t, `/t/${filmId}#s${last - 1}`, device);
    await page.locator('.ctl .pos').filter({ hasText: `Step ${last - 1} of ${film.steps.length}` }).waitFor();
    const label = page.locator('.reel .marks span').nth(last);
    assert.doesNotMatch(await label.getAttribute('class'), /quiet/, 'the last step has no visible label');
    const box = await label.boundingBox(), at = [box.x + box.width / 2, box.y + 6];
    if (device === PHONE) await page.touchscreen.tap(...at); else await page.mouse.click(...at);
    await page.locator('.ctl .pos').filter({ hasText: `Step ${last + 1} of ${film.steps.length}` }).waitFor({ timeout: 3000 });
    assert.equal(new URL(page.url()).hash, `#s${last + 1}`);
    const track = await page.locator('.reel').boundingBox();
    await page.mouse.click(track.x + 2, track.y + 30);
    await page.locator('.ctl .pos').filter({ hasText: `Step 1 of ${film.steps.length}` }).waitFor({ timeout: 3000 });
    assert.deepEqual(problems, []);
  }
});

await test('on a phone the header keeps the product name and lets the run title give way', async t => {
  const board = await fetch(server.origin + '/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.44' }, body: JSON.stringify({ name: 'Header check board with a long name' }) });
  assert.equal(board.status, 201);
  for (const path of [`/t/${filmId}`, '/boards', `/b/${(await board.json()).slug}`]) {
    const { page, problems } = await open(t, path, PHONE);
    const name = page.locator('.bar .brand b');
    await name.waitFor({ timeout: 5000 });
    assert.equal(await name.innerText(), 'HowICooked');
    const box = await name.boundingBox(), width = PHONE.viewport.width;
    assert.ok(box.width > 60 && box.x >= 0 && box.x + box.width <= width, 'the product name is cut or off screen');
    const parts = await page.locator('.bar > .brand, .bar > .crumb, .bar > .acts').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [r.left, r.right]; }));
    for (const [i, [left]] of parts.entries()) if (i) assert.ok(left >= parts[i - 1][1], 'header parts overlap');
    const crumbs = await page.locator('.bar .crumb .here > span:not(.sep)').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [r.left, r.right]; }));
    for (const [i, [left]] of crumbs.entries()) if (i) assert.ok(left - crumbs[i - 1][1] >= 4, 'breadcrumb names run together');
    assert.ok(parts.at(-1)[1] <= width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, 'the page scrolls sideways');
    assert.deepEqual(problems, []);
  }
});

await test('both ways into the Gallery list every featured run, and a card opens its run', async t => {
  const ids = [];
  for (const title of ['Gallery run one', 'Gallery run two']) {
    const bundle = { ...structuredClone(film), title };
    const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'X-Admin-Token': env.ADMIN_TOKEN }, body: canonicalJson(bundle) });
    assert.equal(published.status, 201);
    ids.push((await published.json()).id);
  }
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  assert.ok(traces.length >= 2);
  const { page, problems } = await open(t, `/t/${ids[0]}`);
  const cards = page.locator('.gal a.gcard');
  await page.locator('main.stage').waitFor();
  assert.deepEqual([await page.locator('.hero').count(), await page.locator('.flag-runs').count(), await page.locator('.bar .brand b').innerText()], [0, 0, 'HowICooked']);
  await page.locator('.bar').getByRole('button', { name: 'Publish yours' }).waitFor();
  await page.locator('.views').getByRole('button', { name: 'Gallery', exact: true }).click();
  assert.deepEqual(await cards.evaluateAll(links => links.map(a => a.getAttribute('href'))), traces.map(row => `/t/${row.id}`));
  await page.locator(`.gal a.gcard[href="/t/${ids[1]}"]`).click();
  await page.waitForURL(url => url.pathname === `/t/${ids[1]}`);
  await page.locator('main.stage').waitFor();
  assert.equal(await cards.count(), 0);
  await page.locator('.views').getByRole('button', { name: 'Gallery', exact: true }).click();
  assert.equal(await cards.count(), traces.length);
  assert.equal(await page.locator('.gal a.gcard[aria-current=page]').getAttribute('href'), `/t/${ids[1]}`);
  await page.locator('.gal a.gcard[aria-current=page]').click();
  await page.locator('main.stage').waitFor();
  assert.equal(new URL(page.url()).pathname, `/t/${ids[1]}`);
  assert.deepEqual(problems, []);

  const home = await open(t, '/');
  await home.page.getByRole('button', { name: `Explore all ${traces.length} live recipes` }).click();
  assert.deepEqual(await home.page.locator('.gal a.gcard').evaluateAll(links => links.map(a => a.getAttribute('href'))), traces.map(row => `/t/${row.id}`));
  await home.page.locator(`.gal a.gcard[href="/t/${ids[0]}"]`).click();
  await home.page.locator('.demo main.stage').waitFor();
  assert.equal(await home.page.locator('.runhead h2').getAttribute('title'), 'Gallery run one');
  assert.equal(new URL(home.page.url()).pathname, '/');
  assert.equal(await home.page.locator('.hero h1').count(), 1);
  assert.deepEqual(home.problems, []);
});

await test('the entry row fits five featured runs with no sideways overflow on a laptop, a small window and a phone', async t => {
  for (const title of ['Orbital Ricochet: A sunlit ceramic arcade game in three prompts', 'Site2API: Browser workflow compiler on Fireworks Nexus Auto', 'RunGist web viewer: Claude Code UI polish pass']) {
    const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'X-Admin-Token': env.ADMIN_TOKEN, 'CF-Connecting-IP': '192.0.2.61' }, body: canonicalJson({ ...structuredClone(film), title }) });
    assert.equal(published.status, 201);
  }
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  assert.ok(traces.length >= 5);
  for (const device of [DESKTOP, { viewport: { width: 1100, height: 800 } }, PHONE]) {
    const { page, problems } = await open(t, '/', device);
    await page.locator('.flag-runs li').nth(4).waitFor();
    assert.equal((await page.locator('.hero h1').innerText()).replace(/\s+/g, ' '), 'Share the recipe behind your AI build.');
    assert.deepEqual(await page.locator('.hero').evaluate(hero => [hero.scrollWidth - hero.clientWidth, [...hero.querySelectorAll('.hero-in > *')].every(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })]), [0, true]);
    assert.equal(await page.locator('.static').count(), 0);
    const fit = await page.evaluate(() => {
      const shelf = document.querySelector('.flag-runs'), box = shelf.getBoundingClientRect(), flag = document.querySelector('.flag');
      return { page: document.documentElement.scrollWidth - innerWidth, flag: flag.scrollWidth - flag.clientWidth, shelf: shelf.scrollWidth - shelf.clientWidth, left: box.left, right: innerWidth - box.right, chips: shelf.querySelectorAll('li').length };
    });
    assert.deepEqual(fit, { page: 0, flag: 0, shelf: 0, left: fit.left, right: fit.right, chips: 5 }, `${device.viewport.width}px wide`);
    assert.ok(fit.left >= 0 && fit.right >= 0, 'the shelf runs off the screen');
    if (device !== PHONE) {
      const chips = await page.locator('.flag-runs li').evaluateAll(items => items.map(item => { const r = item.getBoundingClientRect(); return [r.left, r.right]; }));
      const shelf = await page.locator('.flag-runs').boundingBox();
      for (const [left, right] of chips) assert.ok(left >= shelf.x - 0.5 && right <= shelf.x + shelf.width + 0.5, 'a run chip is cut off');
    }
    assert.deepEqual(problems, []);
  }
});

await test('the home page leads with real install commands, an agent prompt and a log drop, then its live examples and footer', async t => {
  const { page, problems } = await open(t, '/');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const commands = [`curl -fsSL ${server.origin}/install.sh | sh`, `"$HOME/.local/bin/howicooked" publish --endpoint ${server.origin}`];
  assert.deepEqual(commands, [installCommand(server.origin), publishCommand(server.origin)]);
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.palette, getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toUpperCase(), document.querySelector('meta[name=theme-color]').content]), ['sky', '#C9DCFF', '#C9DCFF']);
  assert.deepEqual(await page.locator('.stk-bezel i').evaluateAll(notes => notes.map(note => note.textContent)), ['Checkpoint']);
  assert.deepEqual(await page.locator('.inst-code code').allInnerTexts(), commands);
  assert.deepEqual(await page.locator('.bar > .sitenav a').evaluateAll(links => links.map(a => [a.textContent, a.getAttribute('href')])), [['Examples', '/#examples'], ['Proof Boards', '/boards'], ['Agent docs', '/SKILL.md']]);
  assert.deepEqual(await page.locator('.bar .acts > :is(a, button):visible').allInnerTexts(), ['Drop a log', 'Install']);
  assert.equal(await page.locator('.bar .seal, .bar .sharebtn, .hero .btn.solid').count(), 0);
  await page.locator('.inst-copy').click();
  await page.locator('.inst-copy.copied').getByText('Copied!').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), commands.join('\n'));
  await page.getByRole('tab', { name: 'Point your agent' }).click();
  const prompt = `Read ${server.origin}/SKILL.md and publish my latest coding-agent session to HowICooked.`;
  assert.deepEqual(await page.locator('.inst-code code').allInnerTexts(), [prompt]);
  await page.locator('.inst-copy').click();
  await page.locator('.inst-copy.copied').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), prompt);
  const installer = await fetch(server.origin + '/install.sh'), skill = await fetch(server.origin + '/SKILL.md');
  assert.deepEqual([installer.status, skill.status], [200, 200]);
  assert.match(await installer.text(), /ln -s "\$target\/packages\/cli\/dist\/bin\.js" "\$bin\/howicooked"/);
  assert.ok((await skill.text()).includes(commands[1]));
  assert.deepEqual(await page.locator('.hero-trust li').allInnerTexts(), ['Log text scrubbed on your machine', 'No login', 'SHA-256 re-checked in every browser']);

  await page.locator('.hero').getByRole('button', { name: 'Drop a .jsonl log' }).click();
  await page.locator('.modal input[type=file]').waitFor({ state: 'attached' });
  await page.keyboard.press('Escape');
  await page.locator('.hero').getByRole('button', { name: 'Explore live builds' }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector('#examples').getBoundingClientRect().top - document.querySelector('.bar').getBoundingClientRect().bottom) < 2);
  assert.match(await page.locator('.flag-eye').innerText(), /^LIVE EXAMPLES/i);
  assert.equal(await page.locator('.demo .seal').count(), 1);
  await page.locator('.demo').getByRole('button', { name: 'Gallery', exact: true }).click();
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  assert.equal(await page.locator('.gal a.gcard').count(), traces.length);
  assert.match(await page.locator('.gal .gtag').first().innerText(), /^01 · \S/);
  assert.equal(await page.locator('.foot').count(), 1);
  await page.locator('.land-foot .foot').getByRole('link', { name: 'About' }).click();
  await page.waitForURL(url => url.pathname === '/about');
  await page.locator('.doc h1').waitFor();
  assert.equal(await page.locator('.doc h1').innerText(), 'About HowICooked');
  assert.equal(await page.title(), 'About HowICooked · HowICooked');
  assert.deepEqual(await page.locator('.foot a').evaluateAll(links => links.map(a => a.getAttribute('href')).slice(0, 4)), ['/about', '/privacy', '/contact', '/llms.txt']);
  assert.equal(await page.locator('link[rel=alternate][type="text/markdown"]').getAttribute('href'), '/llms.txt');
  await page.locator('.bar').getByRole('link', { name: 'Install' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('.inst:focus').waitFor();
  assert.deepEqual(problems, []);

  const cream = await open(t, '/?palette=cream');
  await cream.page.locator('.hero h1').waitFor();
  assert.deepEqual(await cream.page.evaluate(() => [document.documentElement.dataset.palette, getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toUpperCase()]), ['cream', '#F7F5EE']);
  assert.deepEqual(cream.problems, []);
});

const PRODUCTION = (await readFile(new URL('../../../README.md', import.meta.url), 'utf8')).match(/https:\/\/howicooked\.[a-z0-9-]+\.workers\.dev/)[0];
await test('at the production address the install commands show whole, in the app and without JavaScript, on a desktop, a laptop and a phone', async t => {
  const lines = [installCommand(PRODUCTION), publishCommand(PRODUCTION)];
  for (const device of [DESKTOP, { viewport: { width: 1280, height: 650 } }, PHONE]) for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ ...device, javaScriptEnabled }), page = await context.newPage(), where = `${device.viewport.width}x${device.viewport.height}${javaScriptEnabled ? '' : ' without JavaScript'}`;
    t.after(() => context.close());
    // WHY: the box has to hold the address people will really copy, so the production host is answered by the test server and nothing leaves this machine.
    await context.route(PRODUCTION + '/**', async route => {
      const url = new URL(route.request().url()), response = await route.fetch({ url: server.origin + url.pathname + url.search });
      if (!(response.headers()['content-type'] ?? '').startsWith('text/html')) return route.fulfill({ response });
      return route.fulfill({ response, body: (await response.text()).replaceAll(server.origin, PRODUCTION) });
    });
    await page.goto(PRODUCTION + '/');
    const box = page.locator(javaScriptEnabled ? '.inst-code' : '.static pre');
    await box.waitFor();
    const fit = () => box.evaluate(pre => {
      const inner = pre.getBoundingClientRect(), rows = [...pre.querySelectorAll('code')].map(code => { const range = document.createRange(); range.selectNodeContents(code); return [...range.getClientRects()]; });
      return { text: pre.innerText.trim(), page: document.documentElement.scrollWidth - innerWidth, hidden: pre.scrollWidth - pre.clientWidth, inside: rows.flat().every(r => r.left >= inner.left && r.right <= inner.right + 0.5) && inner.left >= 0 && inner.right <= innerWidth, rows: rows.map(row => new Set(row.map(r => Math.round(r.top))).size) };
    });
    const cli = await fit();
    assert.deepEqual({ ...cli, rows: undefined }, { text: lines.join('\n'), page: 0, hidden: 0, inside: true, rows: undefined }, where);
    if (!javaScriptEnabled) { assert.equal(await page.locator('.hero').count(), 0, where); continue; }
    if (device !== PHONE) assert.deepEqual(cli.rows, [1, 1], `${where}: a command wraps`);
    await page.getByRole('tab', { name: 'Point your agent' }).click();
    assert.deepEqual({ ...await fit(), rows: undefined }, { text: agentPrompt(PRODUCTION), page: 0, hidden: 0, inside: true, rows: undefined }, where);
  }
});

await test('the install tabs follow the arrow, Home and End keys and keep one tab stop', async t => {
  const { page, problems } = await open(t, '/');
  const tabs = () => page.locator('.inst-tabs [role=tab]').evaluateAll(all => all.map(tab => [tab.textContent, tab.getAttribute('aria-selected'), tab.tabIndex, tab === document.activeElement]));
  const cli = ['Install CLI', 'true', 0, true], agent = ['Point your agent', 'true', 0, true];
  await page.getByRole('tab', { name: 'Install CLI' }).focus();
  for (const [key, selected] of [['ArrowRight', agent], ['ArrowRight', cli], ['ArrowLeft', agent], ['Home', cli], ['End', agent], ['ArrowLeft', cli]]) {
    await page.keyboard.press(key);
    const now = await tabs();
    assert.deepEqual(now.find(tab => tab[1] === 'true'), selected, key);
    assert.deepEqual(now.filter(tab => tab[1] !== 'true').map(tab => tab.slice(1)), [['false', -1, false]], key);
    assert.equal(await page.locator('#inst-panel').getAttribute('aria-labelledby'), selected === cli ? 'inst-cli' : 'inst-agent');
    assert.equal(await page.locator('.inst-code code').count(), selected === cli ? 2 : 1, key);
  }
  assert.deepEqual(problems, []);
});

await test('on the home page Examples, Explore, Install and the logo move around the page without restarting the replay', async t => {
  const { page, problems, requested } = await open(t, '/');
  const stage = await page.locator('.demo main.stage').elementHandle(), pos = page.locator('.demo .ctl .pos');
  const atExamples = () => page.waitForFunction(() => Math.abs(document.querySelector('#examples').getBoundingClientRect().top - document.querySelector('.bar').getBoundingClientRect().bottom) < 2);
  const atTop = () => page.waitForFunction(() => document.querySelector('.land').scrollTop === 0 && scrollY === 0);
  await page.locator('.hero').getByRole('button', { name: 'Explore live builds' }).click();
  await atExamples();
  const before = await pos.innerText(), [at, of] = before.match(/\d+/g).map(Number);
  await page.keyboard.press(at < of ? 'ArrowRight' : 'ArrowLeft');
  await page.waitForFunction(text => document.querySelector('.demo .ctl .pos').innerText !== text, before);
  const step = await pos.innerText(), loads = () => requested.filter(request => /^\/(?:t\/[^/]+\.json|api\/traces)$/.test(new URL(request.url()).pathname)).length, loaded = loads();
  const same = async label => { assert.equal(await stage.evaluate(node => node.isConnected), true, `${label} rebuilt the example`); assert.equal(await pos.innerText(), step, label); assert.equal(loads(), loaded, `${label} fetched the example again`); assert.equal(new URL(page.url()).pathname, '/'); };

  await page.locator('.bar').getByRole('link', { name: 'HowICooked home' }).click();
  await atTop(); await same('the logo');
  await page.locator('.bar .sitenav').getByRole('link', { name: 'Examples' }).click();
  await atExamples(); await same('Examples');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'examples');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#examples .flag-runs')), true, 'Tab after Examples does not land in the examples');
  await page.locator('.bar').getByRole('link', { name: 'Install' }).click();
  await page.locator('.inst:focus').waitFor();
  await atTop(); await same('Install');
  await page.locator('.hero').getByRole('button', { name: 'Explore live builds' }).click();
  await atExamples(); await same('Explore live builds');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'examples');
  assert.deepEqual(problems, []);
});

await test('on a phone the example row stays where it was scrolled when a build is picked, and Share keeps its name', async t => {
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  const { page, problems } = await open(t, '/', PHONE);
  const pill = page.locator('.flag-runs li a').nth(3), strip = page.locator('.flag-runs ul');
  await pill.scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  const before = await strip.evaluate(list => list.scrollLeft), was = await pill.boundingBox();
  assert.ok(before > 0 && was.x >= 0 && was.x + was.width <= PHONE.viewport.width, 'the fourth build was not scrolled into view');
  await pill.tap();
  await page.locator(`.runhead h2[title=${JSON.stringify(traces[3].title)}]`).waitFor();
  await page.waitForTimeout(350);
  const now = await pill.boundingBox();
  assert.equal(await pill.getAttribute('aria-current'), 'page');
  assert.ok(Math.abs(await strip.evaluate(list => list.scrollLeft) - before) <= 1 && Math.abs(now.x - was.x) <= 1, `the row jumped from ${was.x} to ${now.x}`);

  const share = page.locator('.demo').getByRole('button', { name: 'Share', exact: true });
  assert.equal(await share.count(), 1);
  assert.equal(await share.locator('.wide').isVisible(), false);
  await share.tap();
  await page.getByRole('dialog').waitFor();
  assert.deepEqual(problems, []);
});

await test('a build that fails to load leaves the open example in place beside a retry, and an empty site offers no Examples', async t => {
  const { traces } = await (await fetch(server.origin + '/api/traces')).json(), second = traces[1];
  const { page, problems } = await open(t, '/');
  const stage = await page.locator('.demo main.stage').elementHandle(), opened = await page.locator('.runhead h2').getAttribute('title');
  await page.route(`**/t/${second.id}.json`, route => route.fulfill({ status: 503, body: 'down' }), { times: 1 });
  await page.locator('.flag-runs li a').nth(1).click();
  const alert = page.locator('.demo [role=alert]');
  await alert.waitFor();
  assert.ok((await alert.innerText()).includes(second.title));
  assert.equal(await stage.evaluate(node => node.isConnected), true);
  assert.deepEqual([await page.locator('.runhead h2').getAttribute('title'), await page.locator('.flag-runs li').count(), await page.locator('.flag-runs a[aria-current=page]').getAttribute('href')], [opened, 5, `/t/${traces[0].id}`]);
  await page.getByRole('button', { name: `Explore all ${traces.length} live recipes` }).waitFor();
  await alert.getByRole('button', { name: 'Try again' }).click();
  await page.locator(`.runhead h2[title=${JSON.stringify(second.title)}]`).waitFor();
  assert.equal(await alert.count(), 0);
  assert.deepEqual(problems.filter(item => !item.includes('503')), []);

  const context = await browser.newContext(DESKTOP), empty = await context.newPage();
  t.after(() => context.close());
  await empty.route('**/api/traces', route => route.fulfill({ json: { traces: [] } }));
  await empty.goto(server.origin + '/');
  await empty.locator('.inst-code').waitFor();
  await empty.waitForLoadState('networkidle');
  assert.deepEqual(await empty.locator('.bar .sitenav a').allInnerTexts(), ['Proof Boards', 'Agent docs']);
  assert.deepEqual([await empty.getByRole('button', { name: 'Explore live builds' }).count(), await empty.locator('#examples').count(), await empty.locator('.foot').count()], [0, 0, 1]);
  await empty.setViewportSize({ width: 390, height: 844 });
  await empty.getByRole('button', { name: 'More actions' }).click();
  assert.deepEqual(await empty.locator('.actmenu [role=menuitem] b').allInnerTexts(), ['Proof Boards', 'Drop a log']);
});

await test('the footer wordmark keeps the header\'s colours, and reduced motion holds the hero stickers still', async t => {
  const { page, problems } = await open(t, '/');
  await page.locator('.land-foot .wordmark').waitFor();
  const ink = at => page.locator(at).evaluate(mark => [getComputedStyle(mark).color, getComputedStyle(mark.querySelector('span')).color, getComputedStyle(mark.querySelector('span')).backgroundColor]);
  assert.deepEqual(await ink('.land-foot .wordmark'), await ink('.bar .wordmark'));
  const bob = target => target.locator('.stk > *').evaluateAll(stickers => [...new Set(stickers.map(sticker => getComputedStyle(sticker).animationName))]);
  assert.deepEqual(await bob(page), ['stk-bob']);
  assert.deepEqual(problems, []);
  const context = await browser.newContext({ ...DESKTOP, reducedMotion: 'reduce' }), still = await context.newPage();
  t.after(() => context.close());
  await still.goto(server.origin + '/');
  await still.locator('.stk-seal').waitFor();
  assert.deepEqual(await bob(still), ['none']);
});

await test('every view shows one site footer, on the home page and on a build of its own', async t => {
  const { traces } = await (await fetch(server.origin + '/api/traces')).json();
  for (const path of ['/', `/t/${traces[0].id}`]) {
    const { page, problems } = await open(t, path);
    await page.locator('main.stage').waitFor();
    for (const view of ['Read Recipe', 'Gallery', 'Time Machine']) {
      await page.locator('.views').getByRole('button', { name: view, exact: true }).click();
      await page.locator(view === 'Read Recipe' ? '.rcp-in' : view === 'Gallery' ? '.gal' : 'main.stage').waitFor();
      assert.equal(await page.locator('.foot').count(), path === '/' || view !== 'Time Machine' ? 1 : 0, `${path} ${view}`);
    }
    assert.deepEqual(problems, []);
  }
});

await test('the diff inspector keeps a gap between file tabs', async t => {
  const step = film.steps.findLastIndex(s => (s.changes?.files.filter(f => f.diff).length ?? 0) > 1);
  const { page, problems } = await open(t, `/t/${filmId}#s${step + 1}`);
  await page.getByRole('button', { name: 'Inspect Diff & Tools' }).click();
  const tabs = await page.locator('.drawer .chips button').evaluateAll(buttons => buttons.map(b => { const r = b.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }));
  assert.equal(tabs.length, film.steps[step].changes.files.filter(f => f.diff).length);
  for (const [i, tab] of tabs.entries()) {
    if (!i) continue;
    const before = tabs[i - 1], sameRow = tab.top < before.bottom;
    assert.ok((sameRow ? tab.left - before.right : tab.top - before.bottom) >= 4, 'file tabs touch');
  }
  assert.deepEqual(problems, []);
});

await test('short desktop windows keep a visible checkpoint frame and unknown paths stay on Not found after mount', async t => {
  const home = await open(t, '/', { viewport: { width: 1280, height: 650 } });
  await home.page.locator('.hero').getByRole('button', { name: 'Explore live builds' }).click();
  await home.page.waitForFunction(() => Math.abs(document.querySelector('#examples').getBoundingClientRect().top - document.querySelector('.bar').getBoundingClientRect().bottom) < 2);
  const shown = await home.page.locator('.shot .frame').boundingBox();
  assert.ok(shown && shown.width >= 200 && shown.height >= 120 && shown.y >= 60 && shown.y + shown.height <= 650, `expected the example's frame on screen at 1280x650, got ${JSON.stringify(shown)}`);
  const deck = await home.page.locator('main.stage .transport').boundingBox(), hops = await home.page.locator('main.stage .hops button').evaluateAll(buttons => buttons.map(b => Math.round(b.getBoundingClientRect().bottom)));
  assert.ok(deck.y + deck.height <= 650 && hops.length === 2 && hops.every(bottom => bottom <= 650), `the example's timeline ends at y=${deck.y + deck.height} and its step buttons at ${hops} in a 650 px window`);
  assert.deepEqual(home.problems, []);
  const { page, problems } = await open(t, `/t/${filmId}`, { viewport: { width: 1280, height: 650 } });
  await page.locator('.shot .frame').waitFor();
  const box = await page.locator('.shot .frame').boundingBox();
  assert.ok(box && box.width >= 200 && box.height >= 120, `expected visible frame at 1280x650, got ${JSON.stringify(box)}`);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.getByRole('button', { name: 'Show full prompt' }).click();
  await page.getByRole('button', { name: 'Show less' }).waitFor();
  const box2 = await page.locator('.shot .frame').boundingBox();
  assert.ok(box2 && box2.width >= 200 && box2.height >= 120, `expected visible frame with prompt expanded, got ${JSON.stringify(box2)}`);
  assert.deepEqual(problems, []);

  const miss = await open(t, '/mistyped-route-404');
  await miss.page.locator('.blank h1').waitFor();
  assert.match(await miss.page.locator('.blank h1').innerText(), /gone|not found/i);
  assert.equal(await miss.page.locator('.shot .frame').count(), 0);
  assert.ok(miss.problems.includes('404 /mistyped-route-404'));
  assert.deepEqual(miss.problems.filter(item => item !== '404 /mistyped-route-404' && !item.includes('status of 404')), []);
});

// WHY: alignment and contrast are facts of the laid-out page, so they are measured in the browser against the column each turn sits in.
const sides = (page, column) => page.evaluate(column => {
  const col = document.querySelector(column), you = [...col.querySelectorAll('.turn-you:not(.past) .bubble')].at(-1).getBoundingClientRect(), agent = [...col.querySelectorAll('.turn-agent:not(.past) .agent-card')].at(-1).getBoundingClientRect();
  const style = getComputedStyle(col), box = col.getBoundingClientRect(), left = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth), right = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
  return { youRight: Math.round(right - you.right), youLeft: Math.round(you.left - left), agentLeft: Math.round(agent.left - left), agentRight: Math.round(right - agent.right), promptFirst: you.top < agent.top, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
}, column);
const contrast = (page, selectors) => page.evaluate(selectors => {
  const parse = c => { const p = c.match(/rgba?\(([^)]+)\)/)[1].split(/[,\s/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  return selectors.map(selector => {
    const el = document.querySelector(selector), ink = parse(getComputedStyle(el).color), grounds = [];
    for (let node = el; node && !grounds.length; node = node.parentElement) {
      const style = getComputedStyle(node), solid = parse(style.backgroundColor);
      if (style.backgroundImage !== 'none') grounds.push(...[...style.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map(m => parse(m[0])));
      else if (solid[3] === 1) grounds.push(solid);
    }
    return [selector, Math.min(...grounds.map(ground => { const [hi, lo] = [lum(ink), lum(ground)].sort((a, b) => b - a); return (hi + .05) / (lo + .05); }))];
  });
}, selectors);

await test('the human prompt sits on the right and the agent’s reply on the left, in the Time Machine and the recipe, on a desktop, a short laptop and a phone', async t => {
  for (const [device, wide] of [[DESKTOP, true], [{ viewport: { width: 1280, height: 650 } }, true], [PHONE, false]]) {
    const { page, problems } = await open(t, `/t/${filmId}?step=${clipStep}`, device);
    await page.locator('main.stage .shot .frame').waitFor();
    const stage = await sides(page, 'main.stage .focus'), frame = await page.locator('main.stage .shot .frame').boundingBox(), card = await page.locator('main.stage .agent-card').boundingBox();
    assert.ok(stage.youRight <= 1 && stage.youLeft >= 20 && stage.agentLeft <= 1 && stage.promptFirst, `Time Machine at ${device.viewport.width}: ${JSON.stringify(stage)}`);
    assert.ok(frame.height > 100 && frame.width >= 200, `the checkpoint frame is ${frame.width}×${frame.height} at ${device.viewport.width}×${device.viewport.height}`);
    assert.ok(wide ? card.x + card.width <= frame.x : card.y >= frame.y + frame.height, 'the agent card sits beside the monitor on a wide window and below it on a phone');
    assert.equal(stage.overflow, 0);
    await page.locator('.views').getByRole('button', { name: 'Read Recipe', exact: true }).click();
    await page.locator('.rcp-in .turn-agent').first().waitFor();
    const read = await sides(page, 'main.rcp .rcp-list');
    assert.ok(read.youRight <= 1 && read.youLeft >= 20 && read.agentLeft <= 1 && read.agentRight >= 20 && read.promptFirst, `Read Recipe at ${device.viewport.width}: ${JSON.stringify(read)}`);
    assert.equal(read.overflow, 0);
    assert.equal(await page.locator('.rcp-in').evaluate(sheet => getComputedStyle(sheet).backgroundColor), 'rgb(255, 255, 255)');
    assert.deepEqual(problems, []);
  }
});

await test('a run with no pictures fills the Time Machine with its conversation, and its words pass AA on both palettes', async t => {
  const bundle = structuredClone(film);
  bundle.title = 'A build told only in words';
  bundle.assets = [];
  for (const step of bundle.steps) delete step.checkpoint;
  bundle.provenance.stepHashes = await computeStepHashes(bundle.steps);
  const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.71' }, body: canonicalJson(bundle) });
  assert.equal(published.status, 201);
  const { id } = await published.json(), last = bundle.steps.length;
  for (const palette of ['sky', 'cream']) for (const device of [DESKTOP, PHONE]) {
    const { page, problems } = await open(t, `/t/${id}?palette=${palette}#s${last}`, device);
    await page.locator('main.stage .thread').waitFor();
    assert.equal(await page.locator('main.stage .shot, main.stage .bezel, main.stage img').count(), 0);
    assert.ok(await page.locator('main.stage .thread .earlier').count() > 0, 'the earlier turns are missing');
    const thread = await page.locator('main.stage .thread').boundingBox(), deck = await page.locator('main.stage .transport').boundingBox(), views = await page.locator('.views').boundingBox();
    const now = await page.locator('main.stage .thread-in > .turn').last().boundingBox();
    assert.ok(thread.height >= (deck.y - (views.y + views.height)) * .8, `the thread is ${thread.height}px of the ${deck.y - (views.y + views.height)}px above the timeline`);
    assert.ok(now.y + now.height <= deck.y && deck.y - (now.y + now.height) <= 48, `the current turn ends ${deck.y - (now.y + now.height)}px above the timeline`);
    const at = await sides(page, 'main.stage .thread');
    assert.ok(at.youRight <= 1 && at.youLeft >= 20 && at.agentLeft <= 1 && at.promptFirst && at.overflow === 0, JSON.stringify(at));
    const low = (await contrast(page, ['.thread-in > .turn-you .bubble-text', '.thread-in > .turn-you .who', '.thread-in > .turn-agent .who', '.thread-in > .turn-agent .cx-parts', '.thread-in > .turn-agent .agent-lead', '.earlier .bubble-text', '.earlier .cx-parts'])).filter(([, ratio]) => ratio < 4.5);
    assert.deepEqual(low, [], `${palette} palette`);
    assert.deepEqual(problems, []);
  }
});

await test('Prompts only keeps a jump to the timeline on every prompt, whether or not the agent left a reply', async t => {
  const bundle = structuredClone(film);
  bundle.title = 'A build with two bare prompts';
  const bare = at => ({ ...structuredClone(bundle.steps[0]), prompt: `Bare prompt ${at}.`, title: 'User prompt', messages: [], tools: [] });
  bundle.steps.splice(2, 0, bare('one'));
  bundle.steps.push(bare('two'));
  bundle.steps.forEach((step, index) => { step.index = index; });
  bundle.provenance.stepHashes = await computeStepHashes(bundle.steps);
  const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.72' }, body: canonicalJson(bundle) });
  assert.equal(published.status, 201, await published.clone().text());
  const { id } = await published.json(), prompts = bundle.steps.filter(step => step.prompt?.trim()).length;
  const { page, problems } = await open(t, `/t/${id}`);
  await page.locator('.views').getByRole('button', { name: 'Read Recipe', exact: true }).click();
  await page.getByRole('button', { name: /^Prompts only/ }).click();
  const jumps = page.locator('.rcp-list .rcp-then button');
  assert.deepEqual([await page.locator('.rcp-list .turn-you').count(), await jumps.count()], [prompts, prompts]);
  assert.deepEqual(await jumps.allInnerTexts(), ['Open Step 2 in the timeline', 'Open Step 3 in the timeline', 'Open Step 5 in the timeline', 'Open Step 7 in the timeline', 'Open Step 8 in the timeline']);
  assert.match(await page.locator('.rcp-list .rcp-then').nth(1).innerText(), /No reply or tool calls recorded in this turn/);
  await jumps.nth(1).click();
  await page.locator('.ctl .pos').filter({ hasText: `Step 3 of ${bundle.steps.length}` }).waitFor();
  assert.deepEqual(problems, []);
});

await test('two checkpoints at one commit both show in the recipe, and a failing test run reads as it was recorded', async t => {
  const bundle = structuredClone(film);
  bundle.title = 'One commit, two cuts';
  const [commit, second] = bundle.steps.filter(step => step.checkpoint?.asset);
  const between = bundle.steps[second.index - 1];
  delete between.prompt; delete between.promptEdited; between.kind = 'milestone';
  second.commit = commit.commit;
  second.checkpoint.tests = { status: 'fail', summary: '36/38 passed, 2 failed' };
  bundle.provenance.stepHashes = await computeStepHashes(bundle.steps);
  const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.73' }, body: canonicalJson(bundle) });
  assert.equal(published.status, 201, await published.clone().text());
  const { id } = await published.json();
  const { page, problems } = await open(t, `/t/${id}#s${second.index + 1}`);
  await page.locator('main.stage .shot .frame').waitFor();
  const card = await page.locator('main.stage .agent-card .cx-parts').innerText();
  assert.match(card, /tests fail: 36\/38 passed, 2 failed/);
  assert.doesNotMatch(card, /tests failed|tests passed/);
  await page.locator('.views').getByRole('button', { name: 'Read Recipe', exact: true }).click();
  const first = page.locator('.rcp-list > li').first();
  assert.equal(await first.locator('.rcp-shot').count(), 2);
  assert.deepEqual(await first.locator('.rcp-shot video').evaluateAll(videos => videos.map(video => video.getAttribute('src').split('/').at(-1))), [commit.checkpoint.video, second.checkpoint.video]);
  assert.match(await first.locator('.agent-card .cx-parts').innerText(), /tests fail: 36\/38 passed, 2 failed/);
  assert.deepEqual(problems, []);
});

await test('the wheel over the compacted line leaves Show full response & actions where it is', async t => {
  const step = film.steps.findIndex(s => !s.checkpoint?.asset && s.tools.length > 1 && s.messages.length) + 1;
  for (const viewport of [DESKTOP.viewport, { width: 1280, height: 650 }]) {
    const { page, problems } = await open(t, `/t/${filmId}#s${step}`, { viewport });
    const line = page.locator('main.stage .thread-in > .turn-agent button.cx-line');
    await line.waitFor();
    await page.waitForFunction(() => document.querySelector('main.stage .thread-in > .turn-agent .cx').getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
    const before = await line.boundingBox();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 240);
    await page.waitForTimeout(250);
    const after = await line.boundingBox(), rail = await page.locator('main.stage .thread-in > .turn-agent .cx').evaluate(cx => ({ scrolled: cx.scrollTop, overflow: getComputedStyle(cx).overflowY }));
    assert.deepEqual(rail, { scrolled: 0, overflow: 'visible' });
    assert.ok(Math.abs(after.y - before.y) < 1, `the line moved from y=${before.y} to y=${after.y} at ${viewport.width}×${viewport.height}`);
    assert.equal(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('button.cx-line'), [after.x + after.width / 2, after.y + after.height / 2]), true, 'the control is no longer under the pointer');
    await line.click();
    assert.equal(await line.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(problems, []);
  }
});

await test('on a phone, dragging the timeline keeps the page 390 px wide and the timeline at the bottom of the window', async t => {
  for (const step of [clipStep, film.steps.findIndex(s => !s.checkpoint?.asset) + 1]) {
    const { page, problems } = await open(t, `/t/${filmId}#s${step}`, PHONE);
    await page.locator('main.stage .transport').waitFor();
    const reel = await page.locator('.reel').boundingBox(), y = reel.y + reel.height - 8;
    const measure = () => page.evaluate(() => { const deck = document.querySelector('.transport').getBoundingClientRect(), tip = document.querySelector('.tip')?.getBoundingClientRect(); return { width: document.documentElement.scrollWidth, deckBottom: Math.round(deck.bottom), tipLeft: tip ? Math.round(tip.left) : null, tipRight: tip ? Math.round(tip.right) : null }; });
    const rest = await measure();
    assert.deepEqual([rest.width, rest.deckBottom], [390, 844]);
    await page.mouse.move(reel.x + 4, y);
    await page.mouse.down();
    for (const x of [.3, .6, .9, .98]) {
      await page.mouse.move(reel.x + reel.width * x, y, { steps: 4 });
      const held = await measure();
      assert.ok(held.tipLeft !== null && held.tipLeft >= 0 && held.tipRight <= 390, `the tooltip spans ${held.tipLeft}–${held.tipRight} px at ${x * 100}%`);
      assert.deepEqual([held.width, held.deckBottom], [390, 844], `while holding at ${x * 100}%`);
    }
    await page.mouse.up();
    assert.deepEqual(problems, []);
  }
});

const shots = film.steps.flatMap((s, i) => s.checkpoint?.asset ? [{ step: i + 1, src: `/a/${s.checkpoint.asset}` }] : []);
const compared = page => page.locator('.frame.split').evaluate(frame => {
  const [before, after] = frame.querySelectorAll('img'), slider = frame.querySelector('.divider'), words = tag => [...frame.querySelector(tag).childNodes].filter(node => node.nodeType === 3).map(node => node.textContent).join('');
  return { before: new URL(before.src).pathname, beforeAlt: before.alt, after: new URL(after.src).pathname, tags: [words('.tagL'), words('.tagR')], slider: slider.getAttribute('aria-label'), wipe: slider.getAttribute('aria-valuenow'), left: slider.style.left };
});
const compareButton = page => page.locator('main.stage .agent-acts .btn[aria-pressed]');

await test('Compare opens on the previous checkpoint, and either side picks any checkpoint without moving the wipe', async t => {
  assert.deepEqual(shots.map(shot => shot.step), [2, 4, 6]);
  const { page, problems } = await open(t, `/t/${filmId}#s6`);
  assert.equal(await compareButton(page).innerText(), 'Compare with Step 4');
  await compareButton(page).click();
  assert.deepEqual(await compared(page), { before: shots[1].src, beforeAlt: 'Step 4 before', after: shots[2].src, tags: ['Step 4 · BEFORE', 'Step 6 · AFTER'], slider: 'Compare Step 4 with Step 6', wipe: '50', left: '50%' });
  await page.locator('.divider').focus();
  for (let press = 0; press < 3; press++) await page.keyboard.press('ArrowRight');
  assert.equal(new URL(page.url()).hash, '#s6');
  for (const tag of ['.tagL', '.tagR']) {
    const box = await page.locator(tag).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('Escape');
    assert.equal((await compared(page)).wipe, '56', `pressing ${tag} moved the wipe`);
  }
  const before = page.getByLabel('Before checkpoint'), after = page.getByLabel('After checkpoint');
  assert.deepEqual(await after.locator('option').evaluateAll(options => options.map(option => [option.value, option.disabled])), [['1', false], ['3', true], ['5', false]]);
  await before.selectOption('1');
  assert.deepEqual(await compared(page), { before: shots[0].src, beforeAlt: 'Step 2 before', after: shots[2].src, tags: ['Step 2 · BEFORE', 'Step 6 · AFTER'], slider: 'Compare Step 2 with Step 6', wipe: '56', left: '56%' });
  await page.waitForFunction(() => [...document.querySelectorAll('.frame.split img')].every(img => img.complete && img.naturalWidth > 0));
  await after.selectOption('3');
  assert.deepEqual(await compared(page), { before: shots[0].src, beforeAlt: 'Step 2 before', after: shots[1].src, tags: ['Step 2 · BEFORE', 'Step 4 · AFTER'], slider: 'Compare Step 2 with Step 4', wipe: '56', left: '56%' });
  assert.equal(await compareButton(page).innerText(), 'Hide compare');
  for (const [step, tags] of [[4, ['Step 2 · BEFORE', 'Step 4 · AFTER']], [6, ['Step 4 · BEFORE', 'Step 6 · AFTER']]]) {
    await page.locator(`main.stage .marks b[data-step="${step - 1}"]`).click();
    await page.waitForURL(url => url.hash === `#s${step}`);
    assert.deepEqual((await compared(page)).tags, tags, `jumping straight to Step ${step}`);
  }
  assert.deepEqual(problems, []);
});

await test('from the first checkpoint Compare opens first against last, and another run opens with Compare off', async t => {
  const ids = [];
  for (const title of ['Compare run one', 'Compare run two']) {
    const published = await fetch(server.origin + '/api/traces', { method: 'POST', headers: { 'X-Admin-Token': env.ADMIN_TOKEN }, body: canonicalJson({ ...structuredClone(film), title }) });
    assert.equal(published.status, 201);
    ids.push((await published.json()).id);
  }
  const { page, problems } = await open(t, `/t/${ids[0]}#s2`);
  assert.equal(await compareButton(page).innerText(), 'Compare with Step 6');
  await compareButton(page).click();
  assert.deepEqual(await compared(page), { before: shots[0].src, beforeAlt: 'Step 2 before', after: shots[2].src, tags: ['Step 2 · BEFORE', 'Step 6 · AFTER'], slider: 'Compare Step 2 with Step 6', wipe: '50', left: '50%' });
  await page.getByLabel('After checkpoint').selectOption('3');
  assert.deepEqual((await compared(page)).tags, ['Step 2 · BEFORE', 'Step 4 · AFTER']);
  await page.locator('.views').getByRole('button', { name: 'Gallery', exact: true }).click();
  await page.locator(`.gal a.gcard[href="/t/${ids[1]}"]`).click();
  await page.waitForURL(url => url.pathname === `/t/${ids[1]}`);
  await page.locator('main.stage .shot .frame').waitFor();
  assert.equal(await page.locator('.frame.split').count(), 0);
  assert.deepEqual([await compareButton(page).innerText(), await compareButton(page).getAttribute('aria-pressed')], ['Compare with Step 4', 'false']);
  await compareButton(page).click();
  assert.deepEqual((await compared(page)).tags, ['Step 4 · BEFORE', 'Step 6 · AFTER']);
  assert.deepEqual(problems, []);
});

await test('the Compare pickers stay inside the monitor with no sideways overflow, and the timeline stays in the window', async t => {
  for (const palette of ['sky', 'cream']) for (const device of [DESKTOP, { viewport: { width: 1280, height: 650 } }, PHONE]) {
    const { page, problems } = await open(t, `/t/${filmId}?palette=${palette}#s2`, device), { width, height } = device.viewport, at = `${palette} ${width}×${height}`;
    await compareButton(page).click();
    const tag = await page.locator('.tagR').boundingBox();
    if (device.hasTouch) await page.touchscreen.tap(tag.x + tag.width / 2, tag.y + tag.height / 2);
    else await page.mouse.click(tag.x + tag.width / 2, tag.y + tag.height / 2);
    await page.keyboard.press('Escape');
    assert.equal((await compared(page)).wipe, '50', `pressing AFTER moved the wipe at ${at}`);
    const seen = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect(), frame = box('.frame.split'), left = box('.tagL'), right = box('.tagR'), deck = box('main.stage .transport');
      return { overflow: document.documentElement.scrollWidth - innerWidth, inside: left.left >= frame.left && right.right <= frame.right && left.top >= frame.top, gap: Math.round(right.left - left.right), frame: Math.round(frame.height), deck: Math.round(deck.bottom) };
    });
    assert.deepEqual([seen.overflow, seen.inside], [0, true], at);
    assert.ok(seen.gap >= 8, `the pickers are ${seen.gap} px apart at ${at}`);
    assert.ok(seen.frame > 100 && seen.deck <= height, `the monitor is ${seen.frame} px tall and the timeline ends at y=${seen.deck} at ${at}`);
    assert.deepEqual(problems, []);
  }
});

await test('the Compare pickers stay above the divider when the wipe overlaps either corner', async t => {
  for (const device of [{ viewport: { width: 1280, height: 650 } }, PHONE]) {
    const { page, problems } = await open(t, `/t/${filmId}#s6`, device);
    await compareButton(page).click();
    for (const [tag, steps] of [['.tagL', ['ArrowLeft', 16]], ['.tagR', ['ArrowRight', 32]]]) {
      await page.locator('.divider').focus();
      for (let i = 0; i < steps[1]; i++) await page.keyboard.press(steps[0]);
      const expected = (await compared(page)).wipe;
      const box = await page.locator(tag).boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      assert.equal(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y]), 'SELECT', `${tag} covered at ${expected}%`);
      if (device.hasTouch) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await page.keyboard.press('Escape');
      assert.equal((await compared(page)).wipe, expected, `pressing ${tag} moved the wipe from ${expected}%`);
    }
    assert.deepEqual(problems, []);
  }
});

await browser.close();
await server.close();
db.close();
