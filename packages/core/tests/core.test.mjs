import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { canonicalJson, computeRootHash, computeStepHashes, createRedactor, detectImageMeta, isOutsideWorkspace, makeTraceId, newReport, newStep, parseClaude, parseCodex, renderMarkdown, scanTextForSecrets, sha256, UNTRUSTED_HEADER, validateAssetBytes, validateBundle, verifyBundleProvenance } from '../dist/index.js';

const at = n => `2026-01-02T00:00:${String(n).padStart(2,'0')}.000Z`;
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
const root = '/work/repo';
const codex = () => {
  const r = (n, type, payload) => ({ timestamp: at(n), type, payload });
  const functionCall = (n, id, cmd) => r(n, 'response_item', { type: 'function_call', name: 'exec_command', call_id: id, arguments: JSON.stringify({ cmd }) });
  return lines([
    r(0, 'session_meta', { model_provider: 'fireworks', cli_version: '1.2', creator_email: 'internal', base_instructions: 'private' }),
    r(1, 'turn_context', { model: 'nexus-auto', cwd: root, turn_id: 'internal' }),
    r(2, 'response_item', { type: 'message', role: 'developer', content: 'private' }),
    r(3, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Build it' }] }),
    r(4, 'response_item', { type: 'reasoning', text: 'private' }),
    functionCall(5, 'first', 'git commit -m done'), functionCall(5, 'first', 'git commit -m done'),
    r(6, 'response_item', { type: 'function_call_output', call_id: 'first', output: 'short' }),
    r(7, 'event_msg', { type: 'item_completed', item: { id: 'first', aggregated_output: '[main abc1234] done', exit_code: 0, duration: { secs: 1, nanos: 500000000 }, cwd: root } }),
    functionCall(8, 'second', 'npm test'),
    r(9, 'token_usage_record', { response_id: Buffer.from('model_id:opaqueA').toString('base64url'), usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 9, reasoning_tokens: 3 }, rate_limits: [] }),
    r(10, 'token_usage_record', { response_id: Buffer.from('model_id:opaqueB').toString('base64url'), usage: { input_tokens: 20, cached_input_tokens: 15, output_tokens: 5 } }),
    functionCall(11, 'third', 'rungist checkpoint done'),
  ]);
};
const fixture = format => readFile(new URL(`./fixtures/tiny.${format}`, import.meta.url));
const bundle = async () => {
  const { session, steps } = await parseCodex(codex());
  return { schemaVersion: 'rungist.v1', title: 'Démo run!', summary: 'A test', sessions: [session], steps, assets: [], redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(steps) } };
};

await test('canonical JSON sorts recursively and rejects non-integers, holes, cycles and undefined', () => {
  assert.equal(canonicalJson({ z: [{ b: true, a: -0 }], a: 'abc' }), '{"a":"abc","z":[{"a":0,"b":true}]}');
  for (const bad of [1.2, Infinity, 2 ** 53, [,3], { x: undefined }, new Date()]) assert.throws(() => canonicalJson(bad));
  const circular = {}; circular.self = circular; assert.throws(() => canonicalJson(circular));
});
await test('chain vector, canonical root, one-character tamper and strict publisher schema', async () => {
  const b = await bundle(), rootHash = await computeRootHash(b);
  const digest = value => createHash('sha256').update(value).digest('hex');
  assert.equal(b.provenance.stepHashes[0], digest('0'.repeat(64) + canonicalJson(b.steps[0])));
  assert.equal(b.provenance.stepHashes[1], digest(b.provenance.stepHashes[0] + canonicalJson(b.steps[1])));
  assert.equal(rootHash, digest(canonicalJson(b)));
  assert.equal(makeTraceId(b.title, rootHash), `demo-run-${rootHash.slice(0,16)}`);
  assert.equal((await validateBundle(b, { expectedRootHash: rootHash })).ok, true);
  assert.equal((await validateBundle({ ...b, dataUrl: 'not allowed' })).ok, false);
  assert.equal((await validateBundle({ ...b, id: 'not allowed' })).ok, false);
  b.sessions[0].repo = { url: 'javascript:alert(1)', branch: 'main', startCommit: 'a'.repeat(40) };
  assert.equal((await validateBundle(b)).ok, false);
  delete b.sessions[0].repo;
  b.steps[0].prompt = 'Build ix';
  assert.equal(await verifyBundleProvenance(b, rootHash), false);
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.equal(await verifyBundleProvenance(b, rootHash), false);
});
await test('workspace paths, relative traversal, CWD and exact/known-key redaction', () => {
  assert.equal(isOutsideWorkspace(root, `cat ${root}/file /usr/bin/git /dev/null`, 'https://github.com/owner/repo'), false);
  assert.equal(isOutsideWorkspace(root, 'ls', '/work/repo-other/a'), true);
  assert.equal(isOutsideWorkspace(root, 'cat ../file', ''), true);
  assert.equal(isOutsideWorkspace(root, 'ls', '', '/tmp'), true);
  assert.equal(isOutsideWorkspace(root, 'R="$HOME/notes/today"; mkdir -p "$R"', ''), true);
  assert.equal(isOutsideWorkspace(root, 'ls ${HOME}/notes', ''), true);
  assert.equal(isOutsideWorkspace('C:\\work\\repo', 'cd C:\\WORK\\repo\\child', ''), false);
  const report = newReport(), redactor = createRedactor({ repoRoot: root, literalValues: ['exact.value', 'localname'] }, report);
  const call = redactor.tool({ name: 'exec', category: 'shell', input: 'cat /private/notes exact.value', output: 'sensitive output' });
  assert.deepEqual(call, { name: 'exec', category: 'shell', input: 'cat [OUTSIDE_WORKSPACE] [REDACTED]', withheld: 'outside-workspace' });
  assert.equal(report.withheldOutputs, 1);
  assert.equal(redactor.text('R="$HOME/notes/today" ls ${HOME}/notes echo $HOME'), 'R="[OUTSIDE_WORKSPACE]" ls [OUTSIDE_WORKSPACE] echo $HOME');
  const home = createRedactor({}, report);
  assert.equal(home.text('/home/localname/a C:\\Users\\localname\\sub'), '~/a ~/sub');
  const samples = ['sk-testtesttest', 'sk-ant-testtesttest', 'fw_testtesttest', 'ghp_testtesttest', 'gho_testtesttest', 'github_pat_testtesttest', 'xoxb-testtesttest', 'AKIA0123456789ABCDXY', 'AIza' + 'a'.repeat(35), 'cfut_testtesttest', 'Bearer sometoken', 'eyJabc.token.signature', 'APP_API_KEY="sample words"', 'DATABASE_URL=postgres://example.test/db', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----'];
  for (const sample of samples) {
    assert.equal(scanTextForSecrets(sample).ok, false, sample);
    assert.equal(scanTextForSecrets(redactor.text(sample)).ok, true);
  }
  assert.equal(scanTextForSecrets('G8pm99Zz1aNxq9uAvMSX').ok, true);
  assert.equal(redactor.text('exactXvalue exact.value'), 'exactXvalue [REDACTED]');
  redactor.finish(); assert.ok(report.replaced.some(r => r.rule === 'literal'));
});
await test('PNG, JPEG, WebP only; reject markup, malformed, and appended polyglot content', async () => {
  for (const format of ['png','jpeg','webp']) {
    const bytes = await fixture(format), meta = { mediaType: `image/${format}`, width: 2, height: 3 };
    assert.deepEqual(detectImageMeta(bytes), meta);
    assert.equal(detectImageMeta(bytes.subarray(0,-1)), undefined);
    assert.equal(detectImageMeta(Buffer.concat([bytes, Buffer.from('<svg/>')])), undefined);
    const descriptor = { ...meta, bytes: bytes.length, sha256: await sha256(bytes) };
    assert.equal(await validateAssetBytes(descriptor, bytes), true);
    assert.equal(await validateAssetBytes({ ...descriptor, width: 1 }, bytes), false);
  }
  assert.equal(detectImageMeta(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), undefined);
});
await test('Codex dedupes call completions, splits tokens and creates autonomous chapters', async () => {
  const p = await parseCodex(codex());
  assert.deepEqual(p.steps.map(s => s.title), ['User prompt', 'Commit changes', 'Run tests', 'Capture checkpoint']);
  assert.equal(p.steps.flatMap(s => s.tools).length, 3);
  assert.deepEqual(p.steps[1].tools[0], { name: 'exec_command', category: 'shell', input: 'git commit -m done', output: '[main abc1234] done', exitCode: 0, durationMs: 1500 });
  assert.equal(p.toolCwds.get(p.steps[1].tools[0]), root);
  assert.equal(p.commitHints.get(p.steps[1]), 'abc1234');
  assert.equal(p.session.backends, 2);
  assert.deepEqual(p.session.usage, { calls: 2, freshInputTokens: 25, cacheReadTokens: 95, outputTokens: 14, reasoningTokens: 3 });
  assert.ok(!JSON.stringify(p).includes('opaqueA')); assert.ok(!JSON.stringify(p.steps).includes('private'));
  assert.ok(p.dropped.some(r => r.rule === 'developer-message'));
});
await test('Claude selects main DAG, pairs result and derives patch/counts with cached input separated', async () => {
  const p = await parseClaude(lines([
    { type: 'user', uuid: 'a', timestamp: at(0), message: { content: 'Fix it' }, accountUuid: 'private' },
    { type: 'assistant', uuid: 'side', parentUuid: 'a', isSidechain: true, timestamp: at(6), message: { content: [{ type: 'text', text: 'private side' }] } },
    { type: 'assistant', uuid: 'stale', parentUuid: 'a', timestamp: at(1), message: { content: [{ type: 'text', text: 'private stale' }] } },
    { type: 'assistant', uuid: 'b', parentUuid: 'a', timestamp: at(2), cwd: root, message: { id: 'msg', model: 'claude-example', usage: { input_tokens: 8, cache_creation_input_tokens: 2, cache_read_input_tokens: 20, output_tokens: 2 }, content: [{ type: 'tool_use', id: 'call', name: 'Edit', input: { file_path: `${root}/file.txt` } }] } },
    { type: 'user', uuid: 'c', parentUuid: 'b', timestamp: at(3), message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'Edited' }] }, toolUseResult: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before','+after'] }] } },
  ]));
  assert.equal(p.steps.length, 1);
  assert.equal(p.steps[0].tools[0].output, 'Edited');
  assert.equal(p.steps[0].changes.source, 'tool');
  assert.deepEqual(p.steps[0].changes.files[0], { path: 'file.txt', status: 'modified', additions: 1, deletions: 1, diff: '--- a/file.txt\n+++ b/file.txt\n@@ -1,1 +1,1 @@\n-before\n+after\n' });
  assert.deepEqual(p.session.usage, { calls: 1, freshInputTokens: 10, cacheReadTokens: 20, outputTokens: 2, reasoningTokens: 0 });
  assert.ok(!JSON.stringify(p).includes('private'));
});
await test('Markdown leads with the warning, includes recovered pitfalls and omits raw tool output', async () => {
  const b = await bundle();
  const s = newStep(at(12), 'milestone', 'Retry'); s.index = 4;
  const run = (exitCode, output) => ({ name: 'exec_command', category: 'shell', input: 'npm test', output, exitCode });
  b.steps[2].tools = [run(1, 'raw failure')]; s.tools = [run(0, 'raw success')]; b.steps.push(s);
  b.playbook = { writtenBy: 'agent', markdown: '## Approach\nVerify before publishing.' };
  const md = renderMarkdown(b);
  assert.ok(md.startsWith(UNTRUSTED_HEADER)); assert.match(md, /\[Step 3\]\(#step-3\).*\[step 5\]\(#step-5\)/);
  assert.match(md, /Playbook \(agent-written\)/); assert.doesNotMatch(md, /raw (failure|success)/);
});

await test('tool byte limits preserve UTF-8 and strict validation rejects withheld output and dangling assets', async () => {
  const report = newReport(), r = createRedactor({ repoRoot: root }, report);
  const call = r.tool({ name: 'tool', category: 'other', input: '€'.repeat(2000), output: '€'.repeat(2000) });
  assert.equal(call.truncated, true);
  assert.equal(Buffer.byteLength(call.input), 4095);
  assert.equal(Buffer.byteLength(call.output), 4095);
  assert.equal(isOutsideWorkspace(root, 'cat file:///work/private', ''), true);
  assert.equal(isOutsideWorkspace(root, 'cat file:///work/repo/file', ''), false);
  assert.equal(isOutsideWorkspace(root, 'cat \\file', '', '\\\\server\\share'), true);
  const b = await bundle();
  b.steps[0].tools = [{ ...call, withheld: 'publisher' }];
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.deepEqual(await validateBundle(b), { ok: false, error: 'INVALID_REFERENCES' });
  delete b.steps[0].tools[0].output;
  b.steps[0].checkpoint = { capturedBy: 'agent', asset: 'f'.repeat(64) };
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.deepEqual(await validateBundle(b), { ok: false, error: 'INVALID_REFERENCES' });
});
