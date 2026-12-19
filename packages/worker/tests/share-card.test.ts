import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheReadShare, digestRows, NEXUS_SHARE_LABEL, SEAL_EXTENT, sealGeometry } from '@rungist/core';

// WHY: the Worker package exports only its entry, and this file runs from dist/tests, one level below the compiled module.
const card = await import(new URL('../share-card.js', import.meta.url).href) as typeof import('../src/share-card.js');
const { badgeText, cachedShare, escapeXml, renderBoardOgSvg, renderOgMetaTags, renderTraceBadgeSvg, renderTraceOgSvg, textWidth, traceCardFromRow, wrapWords } = card;
const board = { title: 'Fireworks Buildathon', traces: 12, verified: 12, nexusFreshInputTokens: 554_172, nexusCacheReadTokens: 18_509_025, digest: 'c5f0ce250bdae711a0b98fd1586da0033ff43bd40c70fcde8e3f7cf9afcb45db' };

const selfBuild = { title: 'RunGist — Self-build on Fireworks Nexus Auto', rootHash: 'b4033cd81a57a4fe'.padEnd(64, '0'), steps: 19, commits: 4, checkpoints: 3, freshInputTokens: 179_011, cacheReadTokens: 4_362_613, nexus: true };
const site2api = { title: 'Site2API — Browser workflow compiler on Fireworks Nexus Auto', rootHash: '1ee3ecfaaa2c60a7'.padEnd(64, '0'), steps: 28, commits: 4, checkpoints: 2, freshInputTokens: 375_161, cacheReadTokens: 14_146_412, nexus: true };

function wellFormed(svg: string): void {
  const open: string[] = [];
  for (const [, closing, name, , selfClosing] of svg.matchAll(/<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g)) {
    if (selfClosing) continue;
    if (closing) assert.equal(open.pop(), name, `unbalanced </${name}>`);
    else open.push(name);
  }
  assert.deepEqual(open, []);
  assert.equal(svg.replace(/<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g, '').includes('<'), false, 'stray markup');
  assert.doesNotMatch(svg, /&(?!amp;|lt;|gt;|quot;|#39;)/);
}
const texts = (svg: string) => [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"([^>]*)>([^<]*)<\/text>/g)].map(([, x, y, attrs, body]) => ({
  x: Number(x), y: Number(y), body, end: attrs.includes('text-anchor="end"'), middle: attrs.includes('text-anchor="middle"'), length: Number(attrs.match(/textLength="([\d.]+)"/)?.[1] ?? 0),
}));

const hrefs = (svg: string) => [...new Set([...svg.matchAll(/href="([^"]+)"/g)].map(m => m[1]))];
const ids = (svg: string) => [...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
const ROSETTE_LEFT = 930 - SEAL_EXTENT * 2.06;

await test('the trace card is a self-contained 1200×630 SVG built from the real numbers', () => {
  const svg = renderTraceOgSvg(selfBuild, { host: 'rungist.example.test' });
  wellFormed(svg);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630" viewBox="0 0 1200 630"/);
  assert.equal(svg.replace('xmlns="http://www.w3.org/2000/svg"', '').includes('http'), false);
  assert.doesNotMatch(svg, /<image|<script|<foreignObject|<style|style="|@import|url\((?!#)/);
  assert.equal(new Set(ids(svg)).size, ids(svg).length);
  for (const href of hrefs(svg)) assert.ok(href.startsWith('#') && ids(svg).includes(href.slice(1)), href);
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids(svg).includes(id), id);
  for (const fact of ['>19<', '>STEPS<', '>4<', '>COMMITS<', '>3<', '>CHECKPOINTS<', '>96.1%<', '>NEXUS CACHE READS<', '>SHA-256 CHAIN · 19 LINKS<', '>b4033cd81a57a4fe<', 'rungist.example.test', `sha256:${selfBuild.rootHash}`]) assert.ok(svg.includes(fact), fact);
  assert.ok(renderTraceOgSvg(site2api).includes('>97.4%<'));
});

await test('the seal on a card is a guilloché rosette cut from the root hash, never a pill or a rubber stamp', () => {
  const svg = renderTraceOgSvg(selfBuild), again = renderTraceOgSvg({ ...selfBuild }), other = renderTraceOgSvg(site2api);
  assert.equal(svg, again);
  const geometry = sealGeometry(selfBuild.rootHash), bands = (card: string) => ['seal-a', 'seal-b', 'seal-r'].map(id => card.match(new RegExp(`<path id="${id}" d="([^"]+)"`))?.[1]);
  assert.deepEqual(bands(svg), [geometry.bandA, geometry.bandB, geometry.rose]);
  for (const [i, band] of bands(svg).entries()) assert.notEqual(band, bands(other)[i]);
  assert.ok(svg.includes(geometry.ticks) && !other.includes(geometry.ticks));
  assert.equal((svg.match(/<use href="#seal-a"/g) ?? []).length, geometry.lobes);
  assert.ok(svg.length < 60_000, `${svg.length} bytes`);
  const [upper, lower] = digestRows(selfBuild.rootHash);
  assert.equal(texts(svg).filter(t => t.y === 543).map(t => t.body).join(''), upper);
  assert.ok(texts(svg).some(t => t.y === 566 && t.body === lower));
  for (const card of [svg, other, renderBoardOgSvg(board), renderTraceBadgeSvg(selfBuild)]) {
    assert.doesNotMatch(card, /UNALTERED|seal-top|seal-bottom|<textPath|#FF6A2B|#FFA074|rx="1[0-9]"|>sha256:/i);
  }
  assert.throws(() => renderTraceOgSvg({ ...selfBuild, rootHash: 'not-a-hash' }), TypeError);
});

await test('the cache figure and the Nexus name appear only when the record carries them', () => {
  const plain = { ...selfBuild, title: 'Retry helper' };
  const dry = renderTraceOgSvg({ ...plain, cacheReadTokens: 0 });
  assert.doesNotMatch(dry, /CACHE READS|cache reads|Fireworks|NEXUS/);
  const other = renderTraceOgSvg({ ...plain, nexus: false });
  assert.match(other, />96\.1%<.*>CACHE READS</);
  assert.doesNotMatch(other, /Fireworks|NEXUS/);
  assert.doesNotMatch(renderTraceOgSvg({ ...plain, commits: 0, checkpoints: 0 }), /COMMIT|CHECKPOINT/);
  assert.match(renderTraceOgSvg({ ...plain, steps: 1, commits: 1, checkpoints: 1 }), />STEP<.*>COMMIT<.*>CHECKPOINT<.*>SHA-256 CHAIN · 1 LINK</);
  assert.equal(cachedShare(0, 0), undefined);
  assert.equal(cachedShare(375_161, 14_146_412), '97.4%');
  assert.equal(cachedShare(375_161, 14_146_412), cacheReadShare({ freshInputTokens: 375_161, cacheReadTokens: 14_146_412 }));
});

await test('titles wrap on word boundaries, stay inside the text column and never reach the seal', () => {
  const long = 'Rebuild the entire multi-tenant billing reconciliation pipeline with idempotent retries, ledger snapshots and a staged migration plan for every region';
  for (const name of [selfBuild.title, site2api.title, long, 'Fix', 'Supercalifragilisticexpialidocious'.repeat(3), '日本語のタイトルで長い実行を公開する テスト テスト テスト テスト']) {
    const svg = renderTraceOgSvg({ ...selfBuild, title: name });
    wellFormed(svg);
    const lines = texts(svg).filter(t => t.x === 72 && t.y > 200 && t.y < 400);
    assert.ok(lines.length >= 1 && lines.length <= 3, name);
    for (const line of lines) assert.ok(line.x + line.length <= ROSETTE_LEFT - 28 + 1, `${line.body} is ${line.length} wide`);
  }
  const words = new Set(long.split(' '));
  const lines = texts(renderTraceOgSvg({ ...selfBuild, title: long })).filter(t => t.x === 72 && t.y > 200 && t.y < 400).map(t => t.body);
  assert.equal(lines.length, 3);
  assert.ok(lines[2].endsWith('…'));
  for (const word of lines.join(' ').replace(/…$/, '').split(' ')) assert.ok(words.has(word) || words.has(`${word},`), `"${word}" was cut mid-word`);
  assert.deepEqual(wrapWords('alpha beta gamma delta', 60, 2, text => text.length * 10), ['alpha', 'beta…']);
  assert.deepEqual(wrapWords('  alpha   beta ', 200, 2, text => text.length * 10), ['alpha beta']);
});

await test('every text run on the card sits inside the frame, even with the largest counts', () => {
  for (const trace of [selfBuild, site2api, { ...selfBuild, steps: 400, commits: 400, checkpoints: 400, cacheReadTokens: 999_999_999_999 }]) {
    for (const t of texts(renderTraceOgSvg(trace, { host: 'a-very-long-hostname.for-a-self-hosted.rungist.example.test' }))) {
      if (t.middle) continue;
      const left = t.end ? t.x - t.length : t.x, right = t.end ? t.x : t.x + t.length;
      assert.ok(left >= 72 - 0.5 && right <= 1128 + 0.5, `${t.body}: ${left}–${right}`);
      if (t.y > 120 && t.y < 500) assert.ok(right < ROSETTE_LEFT, `${t.body} runs under the seal`);
    }
  }
});

await test('hostile titles are escaped everywhere they appear', () => {
  const hostile = '</title><script>alert("x")</script> & \u0000\u0008 \'quoted\' ]]>';
  for (const svg of [renderTraceOgSvg({ ...selfBuild, title: hostile }), renderBoardOgSvg({ ...board, title: hostile })]) {
    wellFormed(svg);
    assert.doesNotMatch(svg, /<script|\u0000|\u0008/);
    assert.ok(svg.includes('&lt;/title&gt;&lt;script&gt;'));
  }
  assert.equal(escapeXml('a\u0001b\uD800c<&>"\''), 'abc&lt;&amp;&gt;&quot;&#39;');
});

await test('the README badge states the real counts, names Fireworks Nexus only for a Nexus run, and is exactly as wide as its text', () => {
  assert.equal(badgeText(selfBuild), 'Fireworks Nexus · 19 steps · 4 commits · 96.1% cached');
  assert.equal(badgeText({ ...selfBuild, nexus: false }), '19 steps · 4 commits · 96.1% cached');
  assert.equal(badgeText({ ...selfBuild, steps: 1, commits: 0, cacheReadTokens: 0, nexus: false }), '1 step');
  assert.equal(badgeText({ ...site2api, steps: 1234, commits: 1 }), 'Fireworks Nexus · 1,234 steps · 1 commit · 97.4% cached');
  for (const trace of [selfBuild, site2api, { ...selfBuild, nexus: false }, { ...selfBuild, steps: 1, commits: 0, cacheReadTokens: 0 }, { ...selfBuild, steps: 400, commits: 400 }]) {
    const svg = renderTraceBadgeSvg(trace);
    wellFormed(svg);
    const width = Number(svg.match(/^<svg[^>]* width="(\d+)" height="20"/)?.[1]), [brand, text] = texts(svg);
    assert.match(svg, /<path id="badge-r" d="/);
    assert.equal(brand.body, 'RunGist');
    assert.equal(text.body, badgeText(trace));
    assert.equal(svg.includes('Fireworks Nexus'), trace.nexus === true);
    assert.ok(Math.abs(text.length - (textWidth(text.body, 11) + 0.2 * ([...text.body].length - 1))) < 0.11);
    const slack = width - (text.x + text.length);
    assert.ok(slack >= 8 && slack <= 11, `right padding is ${slack}`);
    assert.ok(brand.x + brand.length < text.x - 20);
    assert.equal(svg.includes('✓'), false);
    for (const ref of hrefs(svg)) assert.ok(ids(svg).includes(ref.slice(1)), ref);
  }
});

await test('the badge emblem is cut from the root hash, so two runs with the same counts never share a badge', () => {
  const emblem = (svg: string) => `${svg.match(/<path id="badge-r" d="([^"]+)"/)![1]} x${svg.split('<use href="#badge-r"').length - 1}`;
  const digests = Array.from({ length: 64 }, (_, i) => Array.from({ length: 32 }, (_, k) => ((i * 37 + k * 101 + i * k) % 256).toString(16).padStart(2, '0')).join(''));
  const badges = digests.map(rootHash => renderTraceBadgeSvg({ ...selfBuild, rootHash }));
  assert.equal(new Set(badges).size, 64);
  assert.ok(new Set(badges.map(emblem)).size >= 48, `${new Set(badges.map(emblem)).size} distinct emblems`);
  for (const [i, svg] of badges.entries()) {
    wellFormed(svg);
    const g = sealGeometry(digests[i]);
    assert.equal(svg.split('<use href="#badge-r"').length - 1, g.petals - 1);
    assert.ok(svg.includes(`sha256:${digests[i].slice(0, 16)}</title>`));
    assert.equal(texts(svg).some(text => text.body.includes(digests[i].slice(0, 8))), false);
    assert.ok(svg.length < 7000, `${svg.length} bytes`);
  }
  assert.equal(renderTraceBadgeSvg(selfBuild), renderTraceBadgeSvg({ ...selfBuild }));
  assert.notEqual(emblem(renderTraceBadgeSvg(selfBuild)), emblem(renderTraceBadgeSvg({ ...selfBuild, rootHash: site2api.rootHash })));
  const turned = [0, 64, 128, 192].map(byte => emblem(renderTraceBadgeSvg({ ...selfBuild, rootHash: `0000${'00'.repeat(6)}${byte.toString(16).padStart(2, '0')}`.padEnd(64, '0') })));
  assert.equal(new Set(turned).size, 4);
});

await test('the board card states the same Nexus cache share, under the same label, as the board page', () => {
  const whole = renderBoardOgSvg(board, { host: 'rungist.example.test' });
  wellFormed(whole);
  const share = cacheReadShare({ freshInputTokens: board.nexusFreshInputTokens, cacheReadTokens: board.nexusCacheReadTokens })!;
  assert.equal(share, '97.1%');
  const figure = texts(whole).find(t => t.body === NEXUS_SHARE_LABEL.toUpperCase())!;
  assert.ok(texts(whole).some(t => t.body === share && t.x === figure.x && t.y === figure.y - 26));
  for (const fact of ['Fireworks Buildathon', '>12<', '>RUNS<', '>VERIFIED<', '>PROOF BOARD<', '>BOARD DIGEST · SHA-256 OF 12 RUN ROOTS<', `${NEXUS_SHARE_LABEL} ${share}`]) assert.ok(whole.includes(fact), fact);
  assert.doesNotMatch(whole, /of input tokens|across the board/);
  assert.match(whole, /<path id="seal-a" d="/);
  const partial = renderBoardOgSvg({ ...board, title: 'Team', verified: 9, nexusFreshInputTokens: 0, nexusCacheReadTokens: 0 });
  assert.ok(partial.includes('12 runs, 9 verified'));
  assert.doesNotMatch(partial, /cache share|CACHE SHARE/);
  assert.ok(whole.includes('url(#seal-metal)') && !partial.includes('seal-metal'));
  assert.ok(renderBoardOgSvg({ ...board, title: 'New', traces: 0, verified: 0 }).includes('>0<'));
  assert.ok(renderBoardOgSvg({ ...board, title: 'Over', traces: 3, verified: 7 }).includes('3 runs, 3 verified'));
  assert.notEqual(renderBoardOgSvg({ ...board, digest: 'ab'.repeat(32) }).match(/<path id="seal-a" d="([^"]+)"/)?.[1], whole.match(/<path id="seal-a" d="([^"]+)"/)?.[1]);
});

await test('meta tags are escaped and pick the large card only when an image is given', () => {
  const tags = renderOgMetaTags({ title: 'Build "it" <now>', description: 'A & B\nnext line', url: 'https://rungist.example.test/t/x-0123456789abcdef', imageUrl: 'https://rungist.example.test/a/abc', imageWidth: 1440, imageHeight: 900, imageAlt: 'The app' });
  assert.ok(tags.includes('<meta property="og:title" content="Build &quot;it&quot; &lt;now&gt;">'));
  assert.ok(tags.includes('<meta property="og:description" content="A &amp; B next line">'));
  assert.ok(tags.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(tags.includes('<meta property="og:image:width" content="1440">'));
  assert.ok(tags.includes('<meta name="twitter:image:alt" content="The app">'));
  for (const line of tags.split('\n')) assert.match(line, /^<meta (?:property|name)="[a-z:_]+" content="[^"<>]*">$/);
  const bare = renderOgMetaTags({ title: 'T', description: 'D', url: 'https://rungist.example.test/b/team' });
  assert.ok(bare.includes('<meta name="twitter:card" content="summary">'));
  assert.doesNotMatch(bare, /image/);
});

await test('a stored trace row maps onto the card without inventing a provider', () => {
  const row = { title: 'Run', root_hash: 'a'.repeat(64), step_count: 5, checkpoint_count: 1, commit_count: 2, fresh_input_tokens: 10, cache_read_tokens: 90 };
  const nexus = JSON.stringify([{ provider: 'fireworks-ai', requestedModel: 'nexus/auto' }]), mixed = JSON.stringify([{ provider: 'fireworks-ai', requestedModel: 'nexus/auto' }, { provider: 'unknown', requestedModel: 'claude-fable-5-2' }]);
  assert.deepEqual(traceCardFromRow({ ...row, sessions_json: nexus }), { title: 'Run', rootHash: 'a'.repeat(64), steps: 5, commits: 2, checkpoints: 1, freshInputTokens: 10, cacheReadTokens: 90, nexus: true });
  assert.equal(traceCardFromRow({ ...row, sessions_json: mixed }).nexus, false);
  assert.equal(traceCardFromRow({ ...row, sessions_json: '{not json' }).nexus, false);
  assert.equal(traceCardFromRow(row).nexus, false);
});
