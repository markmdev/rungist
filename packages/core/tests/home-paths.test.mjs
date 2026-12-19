import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditAndScrubText, computeStepHashes, createRedactor, newReport, newStep, parseAnySession, redactBundle, renderMarkdown, scanTraceForLeaks, zeroUsage } from '../dist/index.js';
import aiderHistory from './fixtures/session-aider.mjs';

const at = '2026-01-02T00:00:00.000Z';
const mac = ['', 'Users', 'riley'].join('/'), linux = ['', 'home', 'riley'].join('/'), windows = `C:${['', 'Users', 'riley'].join('\\')}`;
const brief = `${mac}/Documents/unlisted-brief.txt`;
const leaks = [
  `+const brief = "${brief}";`,
  `-const plan = '${linux}/notes/quarter-plan.md';`,
  `-${linux}/notes/quarter-plan.md`,
  `+const win = "${windows}\\Desktop\\budget.xlsx";`,
  `+const escaped = "${windows.replaceAll('\\', '\\\\')}\\\\Desktop\\\\budget.xlsx";`,
  '+const left = "~/Documents/unlisted-brief.txt";',
  `+open(file://${mac}/Library/keys.txt)`,
  `+cd ${linux}`,
];
const source = [
  "+const res = await fetch('/api/traces');",
  "+import { retry } from '/src/retry.ts';",
  '+const media = /^\\/t\\/[a-z0-9-]+\\/media\\/[a-f0-9]{64}$/;',
  '+const homes = /^\\/(?:Users|home)\\/[\\w.-]+/;',
  "+router.get('/users/42/posts', list);",
  '+const docs = "https://example.test/home/pricing";',
  '+const ratio = a / b / c;',
  '-// see ./notes/plan.md and ../shared/util.ts',
];
const diff = lines => ['@@ -1,4 +1,9 @@', ' export const attempts = 3;', ...lines].join('\n');
const withDiff = async text => {
  const step = { ...newStep(at, 'milestone', 'Edit the helper'), changes: { source: 'git', files: [{ path: 'src/retry.ts', status: 'modified', additions: 1, deletions: 1, diff: text }] } };
  return { schemaVersion: 'rungist.v1', title: 'Run', summary: 'A run', sessions: [{ agent: 'codex', requestedModel: 'gpt-test', provider: 'openai', startedAt: at, endedAt: at, usage: zeroUsage(), rawSha256: 'a'.repeat(64) }],
    steps: [step], assets: [], redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes([step]) } };
};

await test('a home-directory path on any line of a diff is found by the privacy gate', async () => {
  for (const line of leaks) {
    const found = auditAndScrubText(diff([line]), {}, true);
    assert.deepEqual(found.findings.map(f => f.category).filter(c => c === 'outside-path'), ['outside-path'], line);
    assert.doesNotMatch(found.text, /riley|unlisted-brief|quarter-plan|budget|keys\.txt/, line);
    const gate = scanTraceForLeaks(await withDiff(diff([line])));
    assert.ok(gate.some(f => f.category === 'outside-path' && f.location === '$.steps[0].changes.files[0].diff'), line);
  }
});

await test('routes, imports and regex literals in a diff are source code, not paths', async () => {
  for (const line of source) {
    assert.deepEqual(auditAndScrubText(diff([line]), {}, true), { text: diff([line]), findings: [] }, line);
    assert.deepEqual(scanTraceForLeaks(await withDiff(diff([line]))), [], line);
  }
  const report = newReport(), kept = createRedactor({}, report).code(diff(source));
  assert.equal(kept, diff(source));
});

await test('the publisher scrubs the whole private path from a diff and never leaves a home-relative tail', async () => {
  const report = newReport(), r = createRedactor({}, report), clean = r.code(diff([...leaks, ...source]));
  r.finish();
  assert.doesNotMatch(clean, /riley|Documents|unlisted-brief|quarter-plan|budget|keys\.txt|~\//);
  assert.equal(clean.split('\n').length, 2 + leaks.length + source.length);
  assert.deepEqual(clean.split('\n').slice(2).map(line => line[0]), [...leaks, ...source].map(line => line[0]));
  for (const line of source) assert.ok(clean.includes(line), line);
  assert.ok(clean.includes('+const brief = "[OUTSIDE_WORKSPACE]";'));
  assert.ok(report.replaced.some(rule => rule.rule === 'outside-path' && rule.count >= leaks.length));
  assert.deepEqual(scanTraceForLeaks(await withDiff(clean)), []);

  const bundle = redactBundle(await withDiff(diff(leaks)), {});
  assert.doesNotMatch(JSON.stringify(bundle), /riley|unlisted-brief|quarter-plan|budget|keys\.txt/);
  const inside = createRedactor({ repoRoot: `${mac}/code/app` }, newReport()).code(diff([`+import x from "${mac}/code/app/src/retry.ts";`, `+const other = "${mac}/code/other/secret.ts";`]));
  assert.ok(inside.includes('+import x from "./src/retry.ts";') && inside.includes('+const other = "[OUTSIDE_WORKSPACE]";'));
});

await test('Markdown prints a dash for a count the log left out, never a zero', async () => {
  const { session, steps } = await parseAnySession(aiderHistory, { filename: '.aider.chat.history.md', timestamp: at });
  assert.deepEqual(session.unreportedUsage, ['calls', 'freshInputTokens', 'reasoningTokens', 'cacheReadTokens']);
  const bundle = { schemaVersion: 'rungist.v1', title: 'Aider run', summary: 'A run', sessions: [session], steps, assets: [], redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(steps) } };
  const row = renderMarkdown(bundle).split('\n').find(line => line.startsWith('| 1 | aider |'));
  assert.deepEqual(row.split('|').slice(5, 10).map(cell => cell.trim()), ['—', '—', '—', String(session.usage.outputTokens), '—']);
  const partial = { ...bundle, sessions: [{ ...session, unreportedUsage: ['freshInputTokens'], inputTokens: 1000, usage: { ...session.usage, calls: 3, cacheReadTokens: 850 } }] };
  assert.deepEqual(renderMarkdown(partial).split('\n').find(line => line.startsWith('| 1 | aider |')).split('|').slice(5, 10).map(cell => cell.trim()), ['3', '150', '850', String(session.usage.outputTokens), '0']);
  const full = { ...bundle, sessions: [{ ...session, unreportedUsage: undefined, usage: { calls: 2, freshInputTokens: 10, cacheReadTokens: 90, outputTokens: 5, reasoningTokens: 1 } }] };
  assert.deepEqual(renderMarkdown(full).split('\n').find(line => line.startsWith('| 1 | aider |')).split('|').slice(5, 10).map(cell => cell.trim()), ['2', '10', '90', '5', '1']);
});
