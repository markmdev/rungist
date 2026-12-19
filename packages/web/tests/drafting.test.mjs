import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, scanTraceForLeaks } from '@rungist/core';
import { Drafting, draft, publishable, readSession } from '../dist/lib/importer.js';
import { sampleClaude, sampleCodex } from '../dist/lib/samples.js';

const bytes = text => new TextEncoder().encode(text);
const fresh = drafting => new Promise(done => {
  const check = () => { if (!publishable(drafting.snapshot())) return false; stop(); done(publishable(drafting.snapshot())); return true; };
  const stop = drafting.subscribe(check);
  check();
});

await test('an edit withdraws the draft at once, and only a draft of the latest text can be previewed or published', async t => {
  const drafting = new Drafting(await readSession('codex.jsonl', bytes(sampleCodex().replace('Highlight the middle tier', 'CobaltPineProject: highlight the middle tier'))));
  assert.equal(publishable(drafting.snapshot()), undefined);
  assert.match(canonicalJson(await fresh(drafting)), /CobaltPineProject/);
  const offered = [];
  drafting.subscribe(() => { const bundle = publishable(drafting.snapshot()); if (bundle) offered.push(canonicalJson(bundle)); });

  // WHY: hashing is held at a gate so the second edit is certain to land while the first redraft is still computing.
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let computing, release;
  const started = new Promise(done => { computing = done; }), gate = new Promise(done => { release = done; });
  t.mock.method(crypto.subtle, 'digest', async (...args) => { computing(); await gate; return digest(...args); });
  drafting.edit({ literals: 'CobaltPineProject' });
  assert.equal(publishable(drafting.snapshot()), undefined);
  assert.equal(drafting.snapshot().result.ok, true);
  await started;
  drafting.edit({ literals: 'CobaltPineProject\nmiddle tier' });
  assert.equal(publishable(drafting.snapshot()), undefined);
  release();
  const sealed = canonicalJson(await fresh(drafting));
  assert.doesNotMatch(sealed, /CobaltPineProject|middle tier/);

  drafting.edit({ title: 'A' });
  drafting.edit({ title: 'A second title' });
  assert.equal(publishable(drafting.snapshot()), undefined);
  const renamed = await fresh(drafting);
  assert.equal(renamed.title, 'A second title');
  assert.deepEqual(offered, [sealed, canonicalJson(renamed)]);
});

await test('a home path quoted on a changed line never reaches the published diff, whole or as a home-relative tail', async () => {
  const home = ['', 'Users', 'riley'].join('/');
  const rows = sampleClaude().split('\n').filter(Boolean).map(line => JSON.parse(line));
  for (const row of rows) {
    delete row.cwd;
    for (const part of Array.isArray(row.message.content) ? row.message.content : []) if (part.input?.file_path?.endsWith('/src/retry.ts')) part.input.file_path = 'src/retry.ts';
    if (!row.toolUseResult?.structuredPatch) continue;
    row.toolUseResult.filePath = 'src/retry.ts';
    row.toolUseResult.structuredPatch[0].lines.push(`+const brief = "${home}/Documents/unlisted-brief.txt";`);
    row.toolUseResult.structuredPatch[0].newLines++;
  }
  const result = await draft(await readSession('claude.jsonl', bytes(rows.map(row => JSON.stringify(row)).join('\n'))), { title: 'Retry fix', summary: '', literals: [] });
  assert.equal(result.ok, true);
  const diffs = result.bundle.steps.flatMap(step => step.changes?.files ?? []).map(file => file.diff ?? '');
  assert.ok(diffs.some(diff => diff.includes('+const brief = "[OUTSIDE_WORKSPACE]";')), diffs.join('\n'));
  assert.doesNotMatch(canonicalJson(result.bundle), /riley|unlisted-brief|Documents/);
  assert.deepEqual(scanTraceForLeaks(result.bundle), []);
});
