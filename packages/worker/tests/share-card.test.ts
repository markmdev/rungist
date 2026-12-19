import assert from 'node:assert/strict';
import { test } from 'node:test';

// WHY: the Worker package exports only its entry, and this file runs from dist/tests, one level below the compiled module.
const card = await import(new URL('../share-card.js', import.meta.url).href) as typeof import('../src/share-card.js');
const { badgeText, cachedShare, escapeXml, renderBoardOgSvg, renderOgMetaTags, renderTraceBadgeSvg, renderTraceOgSvg, textWidth, traceCardFromRow, wrapWords } = card;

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

await test('the trace card is a self-contained 1200×630 SVG built from the real numbers', () => {
  const svg = renderTraceOgSvg(selfBuild, { host: 'rungist.example.test' });
  wellFormed(svg);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630" viewBox="0 0 1200 630"/);
  assert.equal(svg.replace('xmlns="http://www.w3.org/2000/svg"', '').includes('http'), false);
  assert.doesNotMatch(svg, /<image|<script|<foreignObject|@import|url\((?!#)/);
  assert.deepEqual([...svg.matchAll(/href="([^"]+)"/g)].map(m => m[1]), ['#seal-top', '#seal-bottom']);
  for (const fact of ['sha256:b4033cd81a57a4fe', '>19<', '>STEPS<', '>4<', '>COMMITS<', '>3<', '>CHECKPOINTS<', '96.1% of input tokens were cache reads on Fireworks Nexus', 'UNALTERED', 'VERIFIED', '19 OF 19 LINKS', 'rungist.example.test']) assert.ok(svg.includes(fact), fact);
  assert.ok(renderTraceOgSvg(site2api).includes('97.4% of input tokens were cache reads on Fireworks Nexus'));
});

await test('the cache bar and the Nexus name appear only when the record carries them', () => {
  const plain = { ...selfBuild, title: 'Retry helper' };
  const dry = renderTraceOgSvg({ ...plain, cacheReadTokens: 0 });
  assert.doesNotMatch(dry, /cache reads|Fireworks/);
  const other = renderTraceOgSvg({ ...plain, nexus: false });
  assert.match(other, /96\.1% of input tokens were cache reads</);
  assert.doesNotMatch(other, /Fireworks/);
  assert.doesNotMatch(renderTraceOgSvg({ ...plain, commits: 0, checkpoints: 0 }), /COMMIT|CHECKPOINT/);
  assert.match(renderTraceOgSvg({ ...plain, steps: 1, commits: 1, checkpoints: 1 }), />STEP<.*>COMMIT<.*>CHECKPOINT</);
  assert.equal(cachedShare(0, 0), undefined);
  assert.equal(cachedShare(375_161, 14_146_412), '97.4%');
});

await test('titles wrap on word boundaries, stay inside the text column and never reach the seal', () => {
  const long = 'Rebuild the entire multi-tenant billing reconciliation pipeline with idempotent retries, ledger snapshots and a staged migration plan for every region';
  for (const name of [selfBuild.title, site2api.title, long, 'Fix', 'Supercalifragilisticexpialidocious'.repeat(3), '日本語のタイトルで長い実行を公開する テスト テスト テスト テスト']) {
    const svg = renderTraceOgSvg({ ...selfBuild, title: name });
    wellFormed(svg);
    const lines = texts(svg).filter(t => t.x === 72 && t.y > 200 && t.y < 400);
    assert.ok(lines.length >= 1 && lines.length <= 3, name);
    for (const line of lines) assert.ok(line.x + line.length <= 72 + 690 + 1, `${line.body} is ${line.length} wide`);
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
      if (t.y > 400 && t.y < 480) assert.ok(right < 984 - 126, `${t.body} runs under the seal`);
    }
  }
});

await test('hostile titles are escaped everywhere they appear', () => {
  const hostile = '</title><script>alert("x")</script> & \u0000\u0008 \'quoted\' ]]>';
  for (const svg of [renderTraceOgSvg({ ...selfBuild, title: hostile }), renderBoardOgSvg({ title: hostile, traces: 2, verified: 2, freshInputTokens: 1, cacheReadTokens: 9 })]) {
    wellFormed(svg);
    assert.doesNotMatch(svg, /<script|\u0000|\u0008/);
    assert.ok(svg.includes('&lt;/title&gt;&lt;script&gt;'));
  }
  assert.equal(escapeXml('a\u0001b\uD800c<&>"\''), 'abc&lt;&amp;&gt;&quot;&#39;');
});

await test('the README badge states the real counts and is exactly as wide as its text', () => {
  assert.equal(badgeText(selfBuild), '19 steps · 4 commits · 96.1% cached');
  assert.equal(badgeText({ ...selfBuild, steps: 1, commits: 0, cacheReadTokens: 0 }), '1 step');
  assert.equal(badgeText({ ...selfBuild, steps: 1234, commits: 1 }), '1,234 steps · 1 commit · 96.1% cached');
  for (const trace of [selfBuild, site2api, { ...selfBuild, steps: 1, commits: 0, cacheReadTokens: 0 }, { ...selfBuild, steps: 400, commits: 400 }]) {
    const svg = renderTraceBadgeSvg(trace);
    wellFormed(svg);
    const width = Number(svg.match(/^<svg[^>]* width="(\d+)" height="20"/)?.[1]), [brand, text] = texts(svg);
    assert.equal(brand.body, 'RunGist');
    assert.equal(text.body, badgeText(trace));
    assert.ok(Math.abs(text.length - (textWidth(text.body, 11) + 0.2 * ([...text.body].length - 1))) < 0.11);
    const slack = width - (text.x + text.length);
    assert.ok(slack >= 8 && slack <= 11, `right padding is ${slack}`);
    assert.ok(brand.x + brand.length < text.x - 20);
    assert.equal(svg.includes('✓'), false);
  }
});

await test('the board card counts runs and only stamps a fully verified board', () => {
  const whole = renderBoardOgSvg({ title: 'Fireworks Buildathon', traces: 12, verified: 12, freshInputTokens: 554_172, cacheReadTokens: 18_509_025 }, { host: 'rungist.example.test' });
  wellFormed(whole);
  for (const fact of ['Fireworks Buildathon', '>12<', '>RUNS<', '>VERIFIED<', '97.1% of input tokens were cache reads across the board', 'UNALTERED', '12 OF 12 RUNS', 'PROOF BOARD']) assert.ok(whole.includes(fact), fact);
  const partial = renderBoardOgSvg({ title: 'Team', traces: 12, verified: 9, freshInputTokens: 0, cacheReadTokens: 0 });
  assert.ok(partial.includes('PARTIAL') && partial.includes('9 OF 12 RUNS'));
  assert.doesNotMatch(partial, /UNALTERED|cache reads/);
  assert.ok(renderBoardOgSvg({ title: 'New', traces: 0, verified: 0, freshInputTokens: 0, cacheReadTokens: 0 }).includes('EMPTY'));
  assert.ok(renderBoardOgSvg({ title: 'Over', traces: 3, verified: 7, freshInputTokens: 0, cacheReadTokens: 0 }).includes('3 OF 3 RUNS'));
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
