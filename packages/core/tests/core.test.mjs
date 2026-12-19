import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { agentName, buildPrReceipt, cacheReadShare, canonicalJson, computeRootHash, computeStepHashes, createRedactor, describeLeaks, detectImageMeta, isNexusSession, measuredUsage, receiptRows, scanTraceForLeaks, unreportedUsage, isOutsideWorkspace, makeTraceId, matchPullRequest, newReport, newStep, parseClaude, parseCodex, parsePullRequestUrl, parseTraceUrl, PR_RECEIPT_TEMPLATE_PATH, prReceiptWorkflow, pullRequestCommitsApiUrl, RECEIPT_MARKER, redactBundle, redactionRuleLabel, renderMarkdown, renderPrComment, scanTextForSecrets, scrubFacts, sha256, traceFacts, UNTRUSTED_HEADER, validateAssetBytes, validateBundle, verifyBundleProvenance } from '../dist/index.js';

const at = n => `2026-01-02T00:00:${String(n).padStart(2,'0')}.000Z`;
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
const root = '/tmp/work/repo';
const withheldInput = '[command withheld: named a path outside the workspace]';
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
  assert.equal(isOutsideWorkspace(root, 'ls', '/tmp/work/repo-other/a'), true);
  assert.equal(isOutsideWorkspace(root, 'cat ../file', ''), true);
  assert.equal(isOutsideWorkspace(root, 'ls', '', '/tmp'), true);
  assert.equal(isOutsideWorkspace(root, 'R="$HOME/notes/today"; mkdir -p "$R"', ''), true);
  assert.equal(isOutsideWorkspace(root, 'ls ${HOME}/notes', ''), true);
  assert.equal(isOutsideWorkspace('C:\\work\\repo', 'cd C:\\WORK\\repo\\child', ''), false);
  const report = newReport(), redactor = createRedactor({ repoRoot: root, literalValues: ['exact.value', 'localname'] }, report);
  const call = redactor.tool({ name: 'exec', category: 'shell', input: 'cat /private/notes exact.value', output: 'sensitive output' });
  assert.deepEqual(call, { name: 'exec', category: 'shell', input: withheldInput, withheld: 'outside-workspace' });
  assert.equal(report.withheldOutputs, 1);
  assert.equal(redactor.text('R="$HOME/notes/today" ls ${HOME}/notes echo $HOME'), 'R="[OUTSIDE_WORKSPACE]" ls [OUTSIDE_WORKSPACE] echo [OUTSIDE_WORKSPACE]');
  const home = createRedactor({}, report);
  assert.equal(home.text('/home/localname/a C:\\Users\\localname\\sub'), '[OUTSIDE_WORKSPACE] [OUTSIDE_WORKSPACE]');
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
  assert.equal(isOutsideWorkspace(root, `cat file://${root}/file`, ''), false);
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

await test('GitHub anchoring uses the claiming session and includes both grace-period boundaries', async () => {
  const { githubCommitStatus, githubCommitMatches } = await import('../dist/index.js');
  const b = await bundle();
  const session = { ...b.sessions[0], startedAt: at(0), endedAt: at(10) };
  b.sessions.push(session);
  const step = b.steps[1];
  step.session = 1;
  const commit = { sha: 'a'.repeat(40), committedAt: at(0), message: 'Example' };
  step.commit = commit;
  const github = date => ({ sha: commit.sha, commit: { committer: { date } } });
  const start = Date.parse(session.startedAt) - 120_000, end = Date.parse(session.endedAt) + 120_000;
  for (const [time, expected] of [[start, 'verified'], [end, 'verified'], [start - 1, 'outside-session'], [end + 1, 'outside-session'], [Date.UTC(2012, 0, 1), 'outside-session']]) {
    commit.committedAt = new Date(time).toISOString();
    assert.equal(githubCommitStatus(github(commit.committedAt), step, b), expected);
  }
  assert.equal(githubCommitStatus(github(at(0)), step, b), 'mismatch');
  assert.equal(githubCommitStatus(null, step, b), 'mismatch');
  b.sessions[0].startedAt = b.sessions[0].endedAt = commit.committedAt;
  b.sessions.forEach(s => { s.repo = { url: 'https://github.com/example/demo', branch: 'main', startCommit: commit.sha }; });
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.equal((await validateBundle(b)).ok, true);
  assert.equal(githubCommitMatches(github(commit.committedAt), commit), false);
  b.steps[0].commit = { ...commit };
  delete step.commit;
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.equal((await validateBundle(b)).ok, true);
  assert.equal(githubCommitMatches(github(commit.committedAt), b.steps[0].commit), true);
  step.commit = commit;
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  assert.equal((await validateBundle(b)).ok, true);
  assert.equal(githubCommitMatches(github(commit.committedAt), b.steps[0].commit), false);
  assert.equal(githubCommitStatus(github(commit.committedAt), b.steps[0], b), 'verified');
});

await test('redaction preserves routes, regex literals and slash prose in output and diffs', () => {
  const input = 'git diff';
  const output = '+fetch("/api/traces");\n+route("/benchmarks");\n+const pattern = /[$,]/g;\n+Web Crypto / Node; a / b';
  const r = createRedactor({ repoRoot: '/tmp/workspace' }, newReport());
  assert.equal(isOutsideWorkspace('/tmp/workspace', input, output), false);
  assert.equal(r.text(output), output);
  assert.equal(r.tool({ name: 'exec', category: 'shell', input, output }).output, output);
  for (const path of ['/home/demo/file', '/etc/passwd', '/var/log', '/sys/kernel', 'C:\\Temp\\demo', '\\\\server\\share', 'file:///unlisted/file']) {
    assert.equal(r.text(`cat ${path}`), 'cat [OUTSIDE_WORKSPACE]', path);
  }
});

await test('shell homes and parent paths are scrubbed without flagging parent navigation inside the repo', () => {
  const repo = '/tmp/project', r = createRedactor({ repoRoot: repo }, newReport());
  for (const [command, scrubbed] of [
    ['cd ~', 'cd [OUTSIDE_WORKSPACE]'], ['cat ~demo/notes', 'cat [OUTSIDE_WORKSPACE]'],
    ['ls "$HOME"', 'ls "[OUTSIDE_WORKSPACE]"'], ['cat ${HOME}/notes', 'cat [OUTSIDE_WORKSPACE]'],
    ['cd $TMPDIR', 'cd [OUTSIDE_WORKSPACE]'], ['ls ${TMPDIR}/cache', 'ls [OUTSIDE_WORKSPACE]'],
    ['cd $XDG_CONFIG_HOME', 'cd [OUTSIDE_WORKSPACE]'], ['ls "${XDG_CONFIG_HOME}"', 'ls "[OUTSIDE_WORKSPACE]"'],
    ['cd ..', 'cd [OUTSIDE_WORKSPACE]'], ['pushd ..', 'pushd [OUTSIDE_WORKSPACE]'],
    ['git -C .. status', 'git -C [OUTSIDE_WORKSPACE] status'], ['ls ..', 'ls [OUTSIDE_WORKSPACE]'],
    ['cat ../notes', 'cat [OUTSIDE_WORKSPACE]'], ['cd ../..', 'cd [OUTSIDE_WORKSPACE]'],
    ['cat "..\\notes"', 'cat "[OUTSIDE_WORKSPACE]"'], ['cd ..; ls', 'cd [OUTSIDE_WORKSPACE]; ls'],
  ]) {
    assert.equal(isOutsideWorkspace(repo, command, ''), true, command);
    assert.equal(r.text(command), scrubbed, command);
    assert.deepEqual(r.tool({ name: 'exec', category: 'shell', input: command, output: 'private' }), { name: 'exec', category: 'shell', input: withheldInput, withheld: 'outside-workspace' });
  }
  assert.equal(isOutsideWorkspace(repo, 'ls ..', '', `${repo}/nested`), false);
  assert.equal(r.tool({ name: 'exec', category: 'shell', input: 'ls ..', output: 'public' }, `${repo}/nested`).input, 'ls ..');
  assert.equal(r.text('echo $HOMELESS $TMPDIR_SUFFIX'), 'echo $HOMELESS $TMPDIR_SUFFIX');
  assert.equal(createRedactor({}, newReport()).text('ls $HOME ${TMPDIR} ~demo/notes'), 'ls [OUTSIDE_WORKSPACE] [OUTSIDE_WORKSPACE] [OUTSIDE_WORKSPACE]');
});

await test('Codex drops only harness messages and titles chapters by package, patch or primary command', async () => {
  const row = (n, payload) => ({ timestamp: at(n), type: 'response_item', payload });
  const message = (n, role, text) => row(n, { type: 'message', role, content: [{ type: 'input_text', text }] });
  const tool = (n, name, args) => row(n, { type: 'function_call', name, call_id: String(n), arguments: JSON.stringify(args) });
  const harness = '<environment_context>private harness</environment_context>';
  const p = await parseCodex(lines([
    message(0, 'user', ` \n${harness}\n `), message(1, 'user', 'Fix the worker.'),
    tool(2, 'exec_command', { cmd: 'npm test --workspace @rungist/worker' }),
    message(3, 'user', `${harness} and retain this real prompt`),
    tool(4, 'exec_command', { cmd: 'npm run typecheck --workspace packages/core' }),
    ...Array.from({ length: 5 }, (_, i) => tool(i + 5, 'exec_command', { cmd: 'npm run typecheck --workspace packages/core' })),
    tool(10, 'exec_command', { cmd: 'wrangler dev --local' }),
  ]));
  assert.deepEqual(p.dropped, [{ rule: 'environment-context', count: 1 }]);
  assert.deepEqual(p.steps.filter(s => s.prompt).map(s => s.prompt), ['Fix the worker.', `${harness} and retain this real prompt`]);
  assert.deepEqual(p.steps.filter(s => !s.prompt).map(s => s.title), ['Test packages/worker', 'Typecheck packages/core', 'Typecheck packages/core', 'Run wrangler dev smoke test']);
  for (const [args, expected] of [
    [{ patch: '*** Update File: packages/core/redact.ts\n@@' }, 'Edit packages/core/redact.ts'],
    [{ patch: '*** Add File: packages/cli/package.json\n*** Add File: packages/cli/tsconfig.json' }, 'Scaffold packages/cli'],
  ]) {
    const parsed = await parseCodex(lines([tool(0, 'apply_patch', args)]));
    assert.equal(parsed.steps[0].title, expected);
  }
});

await test('Markdown quotes all playbook lines including spoofed delimiters and summarizes steps', async () => {
  const b = await bundle();
  const marker = '<!-- END UNTRUSTED AGENT PLAYBOOK -->';
  b.playbook = { writtenBy: 'publisher', markdown: `First\r\n${marker}\r\n\r# Spoofed heading` };
  b.steps[1].changes = { source: 'git', files: [{ path: 'packages/core/redact.ts', status: 'modified', additions: 1, deletions: 0 }] };
  b.steps[1].commit = { sha: 'a'.repeat(40), message: 'Fix', committedAt: at(7) };
  const md = renderMarkdown(b);
  assert.ok(md.includes(`<!-- BEGIN UNTRUSTED AGENT PLAYBOOK -->\n> First\n> ${marker}\n> \n> # Spoofed heading\n${marker}\n`));
  assert.match(md, /Prompt: Build it/);
  assert.match(md, /Files: packages\/core\/redact\.ts.*`a{40}`/);
  assert.match(md, /Command: npm test/);
});

await test('commit titles fit 56 characters at word boundaries after secret scrubbing', async () => {
  const b = await bundle(), step = b.steps[1];
  const prefix = 'Improve trace publishing with a clearer ';
  step.commit = { sha: 'a'.repeat(40), message: `${prefix}sk-placeholderfake12345678901234 continue\nBody`, committedAt: at(7) };
  const clean = redactBundle(b, { repoRoot: root });
  assert.equal(clean.steps[1].title, 'Commit: Improve trace publishing with a clearer…');
  assert.ok(!JSON.stringify(clean).includes('placeholderfake'));
});

await test('shared redaction removes emails from a JSONL session and keeps Git SSH remotes', async () => {
  const address = 'jane.doetest@example.com';
  const remotes = ['git@github.com:octocat/demo.git', 'git@gitlab.com:example/demo.git', 'git@bitbucket.org:example/demo.git', 'ssh://git@github.com/octocat/demo.git'];
  const text = [address, ...remotes].join(' ');
  const parsed = await parseClaude(lines([
    { type: 'user', timestamp: at(0), cwd: root, message: { content: text } },
    { type: 'assistant', timestamp: at(1), cwd: root, message: { content: [{ type: 'text', text }, { type: 'tool_use', name: 'Edit', id: 'call', input: { file_path: 'app.txt', new_string: text } }] } },
    { type: 'user', timestamp: at(2), message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: text }] }, toolUseResult: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', `+${text}`] }] } },
  ]));
  const b = await bundle();
  b.sessions = [parsed.session];
  b.steps = parsed.steps;
  b.steps[0].title = `Notify ${address}`;
  const clean = redactBundle(b, { repoRoot: root }, parsed.toolCwds);
  const [step] = clean.steps;
  const expected = text.replace(address, '[REDACTED]');
  assert.equal(step.title, 'Notify [REDACTED]');
  assert.equal(step.prompt, expected);
  assert.deepEqual(step.messages, [expected]);
  assert.equal(JSON.parse(step.tools[0].input).new_string, expected);
  assert.equal(step.tools[0].output, expected);
  assert.ok(step.changes.files[0].diff.includes(`+${expected}`));
  assert.deepEqual(clean.redaction.replaced, [{ rule: 'email-address', count: 6 }]);
  assert.ok(!canonicalJson(clean).includes(address));
  assert.equal(createRedactor({}, newReport()).text('Contact git@github.com: please reply'), 'Contact [REDACTED]: please reply');
});

await test('outside calls lose the entire input, output and derived title, including quoted and spaced names', async () => {
  const notes = ['', 'Users', 'alice', 'notes'].join('/');
  const input = `cat ${notes}/'Private Roadmap.md' "${notes}/My Plan.md"`;
  const parsed = await parseCodex(lines([
    { timestamp: at(0), type: 'session_meta', payload: { cwd: root } },
    { timestamp: at(1), type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'outside', arguments: { cmd: input } } },
    { timestamp: at(2), type: 'response_item', payload: { type: 'function_call_output', call_id: 'outside', output: 'Private Roadmap.md and My Plan.md' } },
    { timestamp: at(3), type: 'response_item', payload: { type: 'message', role: 'assistant', content: `Read "${notes}/Design Notes.md" and ${notes}/'Private Roadmap.md'.` } },
    { timestamp: at(4), type: 'response_item', payload: { type: 'message', role: 'user', content: `Check ${notes}/My\\ Plan.md, ${notes}/Unquoted Plan.md, and \`../Another Note.md\`.` } },
  ]));
  const b = await bundle();
  b.sessions = [parsed.session];
  b.steps = parsed.steps;
  b.steps[0].title = 'Read Private Roadmap.md and My Plan.md';
  const clean = redactBundle(b, { repoRoot: root }, parsed.toolCwds);
  assert.equal(clean.steps[0].title, 'Inspect outside path');
  assert.equal(clean.steps[0].tools[0].input, withheldInput);
  assert.equal(clean.steps[0].tools[0].withheld, 'outside-workspace');
  assert.equal(clean.steps[0].tools[0].output, undefined);
  const md = renderMarkdown(clean);
  assert.match(md, /OUTPUT WITHHELD: tool named a path outside the workspace/);
  for (const published of [canonicalJson(clean), md]) {
    assert.doesNotMatch(published, /alice|Private Roadmap|Design Notes|My Plan|Another Note|Roadmap\.md|Notes\.md|Plan\.md|Note\.md/);
  }
  b.steps[0].commit = { sha: 'a'.repeat(40), message: 'Fix redaction and titles', committedAt: at(5) };
  const withCommit = redactBundle(b, { repoRoot: root }, parsed.toolCwds);
  assert.equal(withCommit.steps[0].title, 'Commit: Fix redaction and titles');
  assert.equal(withCommit.steps[0].tools[0].input, withheldInput);
});

await test('Codex and Claude give scripts and polling readable titles, with clean assistant fallbacks', async () => {
  for (const [name, args, expected] of [
    ['exec_command', { cmd: "python3 - <<'PY'\nprint('ok')\nPY" }, 'Run verification script'],
    ['write_stdin', { chars: '' }, 'Check running command'],
    ['exec_command', { cmd: 'set -e; cd packages/core; npm run build && npm run typecheck' }, 'Build & typecheck'],
    ['exec_command', { cmd: 'npx playwright test' }, 'Run Playwright verification'],
    ['exec_command', { cmd: 'npx wrangler deploy' }, 'Deploy Cloudflare Worker'],
    ['exec_command', { cmd: 'git status --short' }, 'Inspect git status'],
  ]) {
    const codex = await parseCodex(lines([{ timestamp: at(0), type: 'response_item', payload: { type: 'function_call', name, arguments: args } }]));
    const claude = await parseClaude(lines([{ type: 'assistant', timestamp: at(0), message: { content: [{ type: 'tool_use', name, id: '1', input: { command: args.cmd, chars: args.chars } }] } }]));
    assert.equal(codex.steps[0].title, expected);
    assert.equal(claude.steps.find(s => s.tools.length).title, expected);
  }
  const b = await bundle();
  const step = b.steps[1];
  step.title = 'Run command';
  step.messages = ['**Review the deployment** before merging, especially `packages/worker`. Then publish.'];
  assert.equal(redactBundle(b, { repoRoot: root }).steps[1].title, 'Review the deployment before merging');
  step.commit = { sha: 'a'.repeat(40), message: 'Fix trace verification, redaction, and worker lifecycle', committedAt: at(7) };
  const clean = redactBundle(b, { repoRoot: root });
  assert.equal(clean.steps[1].title, 'Commit: Fix trace verification, redaction, and worker…');
  assert.ok(clean.steps[1].title.length <= 56);
  step.commit.message = 'x'.repeat(60);
  assert.equal(redactBundle(b, { repoRoot: root }).steps[1].title, 'Commit: …');
});

const shaOf = n => String(n).repeat(40).slice(0, 40);
const receiptBundle = async (extra = {}) => {
  const steps = [newStep(at(1), 'prompt', 'Ask'), { ...newStep(at(2), 'milestone', 'Commit: add rollup'), index: 1 }, { ...newStep(at(3), 'milestone', 'Commit: fix tests'), index: 2 }];
  steps[0].prompt = 'Add the rollup';
  steps[1].commit = { sha: shaOf(1), message: 'add rollup | @octocat <img src=x>\n\nbody', committedAt: at(2) };
  steps[1].changes = { source: 'git', files: [{ path: 'src/rollup.ts', status: 'added', additions: 40, deletions: 0 }, { path: 'README.md', status: 'modified', additions: 2, deletions: 1 }] };
  steps[2].commit = { sha: shaOf(2), message: 'fix tests', committedAt: at(3) };
  steps[2].changes = { source: 'git', files: [{ path: 'src/rollup.ts', status: 'modified', additions: 3, deletions: 2 }] };
  const nexus = { agent: 'codex', provider: 'fireworks-ai', requestedModel: 'nexus/auto', startedAt: at(0), endedAt: at(9), rawSha256: 'a'.repeat(64), usage: { calls: 4, freshInputTokens: 250, cacheReadTokens: 750, outputTokens: 90, reasoningTokens: 5 } };
  const b = { schemaVersion: 'rungist.v1', title: 'Rollup *run* [x](y) @team', summary: '', sessions: [nexus], steps, assets: [],
    redaction: { ...newReport(), withheldOutputs: 2, replaced: [{ rule: 'api-token', count: 3 }, { rule: 'email-address', count: 1 }, { rule: 'literal', count: 2 }, { rule: 'outside-path', count: 4 }], dropped: [{ rule: 'reasoning', count: 6 }] },
    provenance: { algorithm: 'sha256-chain-v1', stepHashes: [] }, ...extra };
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  return b;
};

await test('trace facts split scrubbed values, count distinct commits and files, and total only Nexus sessions', async () => {
  const b = await receiptBundle();
  b.sessions.push({ ...b.sessions[0], provider: 'anthropic', requestedModel: 'claude-fable-5-2', usage: { calls: 1, freshInputTokens: 1000, cacheReadTokens: 0, outputTokens: 10, reasoningTokens: 0 } });
  b.steps.push({ ...b.steps[2], index: 3 });
  const facts = traceFacts(b);
  assert.deepEqual(facts.scrub, { secrets: 3, identities: 3, paths: 4, withheldOutputs: 2, dropped: 6 });
  assert.deepEqual(scrubFacts(newReport()), { secrets: 0, identities: 0, paths: 0, withheldOutputs: 0, dropped: 0 });
  assert.deepEqual([facts.steps, facts.sessions, facts.commits, facts.files, facts.additions, facts.deletions], [4, 2, 2, 2, 48, 5]);
  assert.deepEqual(facts.nexus, { sessions: 1, models: ['nexus/auto'], usage: b.sessions[0].usage, unreported: [] });
  assert.equal(facts.usage.freshInputTokens, 1250);
  assert.equal(cacheReadShare(facts.nexus.usage), '75.0%');
  assert.equal(cacheReadShare({ freshInputTokens: 0, cacheReadTokens: 0 }), undefined);
  assert.equal(isNexusSession({ provider: 'fireworks-ai', requestedModel: 'nexus/auto' }), true);
  assert.equal(isNexusSession({ provider: 'openai', requestedModel: 'nexus/auto' }), true);
  assert.equal(isNexusSession({ provider: 'fireworks-ai', requestedModel: 'accounts/fireworks/models/direct' }), false);
  assert.equal(isNexusSession({ provider: 'fireworks', requestedModel: 'nexus-auto' }), false);
  assert.equal(isNexusSession({ provider: 'fireworks-ai', requestedModel: 'unknown', reportedModels: ['nexus/auto'] }), true);
  assert.equal(isNexusSession({ provider: 'fireworks-ai', requestedModel: 'unknown', reportedModels: ['nexus/auto', 'other'] }), false);
  b.sessions = [b.sessions[1]];
  assert.equal(traceFacts(b).nexus, undefined);
  assert.equal(redactionRuleLabel('api-token'), 'API tokens'); assert.equal(redactionRuleLabel('new-rule'), 'new-rule');
});

await test('pull request URLs parse strictly and commits match the run by full SHA', async () => {
  assert.deepEqual(parsePullRequestUrl(' https://github.com/markmdev/rungist/pull/3/files?w=1 '), { owner: 'markmdev', repo: 'rungist', number: 3 });
  for (const bad of ['http://github.com/a/b/pull/1', 'https://github.com.evil.test/a/b/pull/1', 'https://github.com/a/b/pull/0', 'https://github.com/a/b/issues/1', 'https://github.com/a/../pull/1', 'https://github.com/a/b/pull/1x', 'https://user@github.com/a/b/pull/1', 'javascript:alert(1)']) assert.equal(parsePullRequestUrl(bad), undefined, bad);
  const pr = parsePullRequestUrl('https://github.com/acme/app/pull/12');
  assert.equal(pullRequestCommitsApiUrl(pr), 'https://api.github.com/repos/acme/app/pulls/12/commits?per_page=100');
  const b = await receiptBundle();
  const listed = [{ sha: shaOf(2), commit: { message: 'fix tests\n\nmore' } }, { sha: shaOf(7), commit: { message: 'by hand' } }];
  const match = matchPullRequest(b, pr, listed);
  assert.deepEqual(match, { pr, commits: [{ sha: shaOf(2), subject: 'fix tests', step: 2 }, { sha: shaOf(7), subject: 'by hand' }], matched: 1, traceOnly: 1, truncated: false });
  assert.equal(matchPullRequest(b, pr, { message: 'Not Found' }), undefined);
  assert.equal(matchPullRequest(b, pr, [{ sha: 'abc1234' }]), undefined);
  assert.equal(matchPullRequest(b, pr, Array.from({ length: 100 }, (_, i) => ({ sha: String(i).padStart(40, '0') }))).truncated, true);
  assert.deepEqual(matchPullRequest(b, pr, []), { pr, commits: [], matched: 0, traceOnly: 2, truncated: false });
});

await test('the PR receipt states the seal it recomputed, escapes untrusted text and links only a matching run', async () => {
  const b = await receiptBundle(), root = await computeRootHash(b), url = `https://rungist.example.test/t/${makeTraceId(b.title, root)}`;
  const pr = parsePullRequestUrl('https://github.com/acme/app/pull/12');
  const md = await renderPrComment(b, { url: `${url}.json`, github: { verified: 2, total: 2 }, pullRequest: matchPullRequest(b, pr, [{ sha: shaOf(2), commit: { message: 'fix @everyone' } }, { sha: shaOf(7), commit: { message: 'by hand' } }]) });
  assert.ok(md.startsWith(`${RECEIPT_MARKER}\n### RunGist receipt · Unaltered\n`));
  assert.ok(md.includes(`| Hash chain | Unaltered. 3 of 3 step hashes recompute and the root matches the link. \`sha256:${root}\` |`));
  assert.ok(md.includes('| Pull request | 1 of 2 commits in acme/app#12 are recorded in this run · 1 run commit not in the pull request |'));
  assert.ok(md.includes('| Commits | 2 recorded · 2 of 2 found on GitHub with the same committer time |'));
  assert.ok(md.includes('| Scrubbed before publish | 3 secrets · 3 emails and publisher values · 4 paths rewritten · 2 outside-workspace outputs withheld · 6 private records dropped |'));
  assert.ok(md.includes('| Fireworks Nexus | 75.0% of input tokens were cache reads · 750 cache read · 250 fresh input · 90 output · requested nexus/auto |'));
  assert.ok(md.includes('| Files touched | 2 files · +45 −3 |'));
  assert.ok(md.includes(`**[Replay Agent Run](${url})** · [JSON](${url}.json) · [Agent playbook](${url}.md)`));
  assert.ok(md.includes('| 2 | `1111111` | add rollup \\| &#64;octocat \\<img src=x\\> |'));
  assert.ok(md.includes('| `2222222` | fix &#64;everyone | Yes, step 3 |')); assert.ok(md.includes('| `7777777` | by hand | No |'));
  assert.ok(md.includes('| + | src/rollup.ts | +43 −2 |'));
  assert.ok(md.includes('**Rollup \\*run\\* \\[x\\]\\(y\\) &#64;team**'));
  assert.doesNotMatch(md, /@octocat|@team|@everyone|(?<!\\)<img|\]\(y\)/);
  assert.equal((md.match(/<details>/g) ?? []).length, (md.match(/<\/details>/g) ?? []).length);
  assert.equal(md, await renderPrComment(b, { url, github: { verified: 2, total: 2 }, pullRequest: matchPullRequest(b, pr, [{ sha: shaOf(2), commit: { message: 'fix @everyone' } }, { sha: shaOf(7), commit: { message: 'by hand' } }]) }));

  const local = await renderPrComment(b);
  assert.ok(local.includes('| Hash chain | Unaltered. 3 of 3 step hashes recompute. `sha256:'));
  assert.doesNotMatch(local, /Replay Agent Run|Pull request|found on GitHub|\]\(http/);

  const edited = structuredClone(b); edited.steps[1].title = 'Commit: add rollups';
  const tampered = await renderPrComment(edited, { url });
  assert.ok(tampered.includes('### RunGist receipt · VOID')); assert.ok(tampered.includes('VOID. The record does not hash to the ID in its link.'));
  assert.doesNotMatch(tampered, /Replay Agent Run|Unaltered/);
  assert.match(await renderPrComment(edited), /VOID\. The step hashes do not recompute/);
  for (const wrong of ['https://rungist.example.test/t/other-0000000000000000', 'javascript:alert(1)', 'http://rungist.example.test/t/x', `https://u:p@rungist.example.test/t/${makeTraceId(b.title, root)}`]) {
    const receipt = await buildPrReceipt(b, { url: wrong });
    assert.deepEqual([receipt.seal.ok, receipt.seal.linkMatches, receipt.url], [false, false, undefined]);
  }
  const plain = await receiptBundle({ sessions: [{ ...b.sessions[0], provider: 'anthropic', requestedModel: 'claude-fable-5-2', agent: 'claude-code' }], redaction: newReport() });
  const other = await renderPrComment(plain);
  assert.ok(other.includes('| Tokens | 750 cache read · 250 fresh input · 90 output |')); assert.ok(other.includes('Claude Code on claude-fable-5-2'));
  assert.ok(other.includes('| Scrubbed before publish | Nothing matched a scrubbing rule |')); assert.doesNotMatch(other, /Fireworks|What was scrubbed/);
});

await test('trace URLs accept only HTTPS or loopback origins and a well-formed ID', () => {
  const id = `demo-${'a'.repeat(16)}`;
  assert.deepEqual(parseTraceUrl(`https://rungist.example.test/t/${id}.md`), { origin: 'https://rungist.example.test', id });
  assert.deepEqual(parseTraceUrl(`http://127.0.0.1:8793/t/${id}/`), { origin: 'http://127.0.0.1:8793', id });
  for (const bad of [`http://rungist.example.test/t/${id}`, `https://rungist.example.test/x/${id}`, 'https://rungist.example.test/t/short', 'not a url', `https://a:b@rungist.example.test/t/${id}`]) assert.equal(parseTraceUrl(bad), undefined, bad);
});

await test('the committed PR workflow is the generated template and never interpolates PR text into a script', async () => {
  const committed = await readFile(new URL(`../../../${PR_RECEIPT_TEMPLATE_PATH}`, import.meta.url), 'utf8');
  assert.equal(committed, prReceiptWorkflow('https://your-worker.example'));
  const custom = prReceiptWorkflow('https://traces.example.test');
  assert.ok(custom.includes('  RUNGIST_ENDPOINT: https://traces.example.test\n')); assert.ok(custom.includes(`startswith("${RECEIPT_MARKER}")`));
  const scripts = custom.split('\n').filter(line => !/^\s+(?:[A-Z_]+|group|if): /.test(line)).join('\n');
  assert.doesNotMatch(scripts, /\$\{\{/);
  assert.match(custom, /pull-requests: write/); assert.match(custom, /rungist pr-comment "\$TRACE_URL" --github --pr "\$PR_URL" --out receipt\.md/);
});

await test('a board key is treated as a secret wherever it appears', () => {
  const key = ['rgb', 'f'.repeat(64)].join('_');
  assert.deepEqual(scanTextForSecrets(`X-Board-Token: ${key}`), { ok: false, rule: 'api-token' });
  const report = newReport(), redactor = createRedactor({}, report);
  assert.equal(redactor.text(`key ${key} end`), 'key [REDACTED] end');
});

await test('Markdown says when the publisher edited a prompt, and only then', async () => {
  const b = await receiptBundle();
  assert.match(renderMarkdown(b), /\| Prompt: Add the rollup \|/);
  b.steps[0].promptEdited = true;
  const md = renderMarkdown(b);
  assert.match(md, /\| Prompt \\\[Edited by publisher\\\]: Add the rollup \|/);
  assert.equal(md.split('Edited by publisher').length, 2);
});

await test('the schema admits all five agents and their optional recording fields, and still reads a plain v1 record', async () => {
  const plain = await receiptBundle();
  assert.equal((await validateBundle(structuredClone(plain))).ok, true);
  const names = { codex: 'Codex', 'claude-code': 'Claude Code', aider: 'Aider', gemini: 'Gemini CLI', 'generic-jsonl': 'Chat completions log' };
  for (const [agent, name] of Object.entries(names)) {
    const b = await receiptBundle();
    b.sessions[0] = { ...b.sessions[0], agent, unreportedUsage: ['calls', 'cacheReadTokens'], inputTokens: 1000, reportedModels: ['nexus/auto'], routedModels: ['backend-a'], timeSource: 'local-clock' };
    assert.equal((await validateBundle(b)).ok, true, agent);
    assert.equal(agentName(agent), name);
  }
  for (const patch of [{ agent: 'cursor' }, { unreportedUsage: ['tokens'] }, { inputTokens: -1 }, { reportedModels: [''] }, { routedModels: 'backend-a' }, { timeSource: 'guess' }, { savedDollars: 4 }]) {
    const b = await receiptBundle();
    b.sessions[0] = { ...b.sessions[0], ...patch };
    assert.deepEqual(await validateBundle(b), { ok: false, error: 'INVALID_SCHEMA' }, JSON.stringify(patch));
  }
});

await test('a diff is scrubbed as code: source text survives, and a key, an address or URL credentials in it do not', async () => {
  const code = ['@@ -1,3 +1,6 @@', '+const tag = /^\\[[^\\]]+\\]\\/[a-z]+$/;', '+const url = new URL(`/t/${id}.json`, origin);', '+const token = request.headers.get("X-Token");',
    '+  "integrity": "sha512-iwDZqg0QAGrg9Rav5H4n0M64c3mkR59cJ6wQp7C4nI0gsmExaedaYLNO44eT4A"', '+return <Tiers plans={3} />;'].join('\n');
  const b = await receiptBundle();
  b.steps[1].changes.files[0].diff = code;
  b.steps[2].changes.files[0].diff = ['@@ -1 +1,3 @@', '+const owner = "quiet.person@corp.example";', '+const db = "postgres://admin:hunter2pass@db.internal/app";', `+const key = "${['fw', 'DEMO0not0a0real0key0k9Qd'].join('_')}";`].join('\n');
  const clean = redactBundle(b, {});
  assert.equal(clean.steps[1].changes.files[0].diff, code);
  assert.doesNotMatch(clean.steps[2].changes.files[0].diff, /quiet\.person|hunter2pass|fw_DEMO/);
  assert.match(clean.steps[2].changes.files[0].diff, /^\+const owner = "\[REDACTED\]";$/m);
  assert.deepEqual(scanTraceForLeaks(clean), []);
  const found = scanTraceForLeaks(b);
  assert.deepEqual([...new Set(found.map(f => f.location))], ['$.steps[2].changes.files[0].diff']);
  assert.deepEqual(found.map(f => f.category).sort(), ['credential', 'email', 'url-credentials']);
  assert.match(describeLeaks(found), /^3 unscrubbed values: /);
  assert.doesNotMatch(describeLeaks(found), /quiet|hunter2|DEMO/);
});

await test('the publisher scrubber keeps an opening quote, matches a short value as a whole word, and reads markup and sed as text', () => {
  const report = newReport(), r = createRedactor({ repoRoot: root, literalValues: ['ada', 'longer-value'] }, report);
  assert.equal(r.text("printf '%s' 'grace@navy.example and more'"), "printf '%s' '[REDACTED] and more'");
  assert.equal(r.text('`grace@navy.example`'), '`[REDACTED]`');
  assert.equal(r.text('4821+octo@users.noreply.github.com'), '[REDACTED]');
  assert.equal(r.text("git clone 'git@github.com:octocat/demo.git'"), "git clone 'git@github.com:octocat/demo.git'");
  assert.equal(r.text('ada wrote adapter.ts and metadata for xlonger-valuex'), '[REDACTED] wrote adapter.ts and metadata for x[REDACTED]x');
  const markup = 'return <Tiers plans={3} />; // closes </small></p>';
  assert.equal(r.text(markup), markup);
  const kept = { name: 'exec', category: 'shell', input: "sed -i '' 's/plans=/tiers=/' src/Pricing.tsx", output: markup };
  assert.deepEqual(r.tool(kept), kept);
  assert.equal(r.tool({ ...kept, input: "sed -i '' 's/a=/b/' /srv/private/notes.md" }).withheld, 'outside-workspace');
  assert.equal(r.tool({ ...kept, output: 'see /srv/private/notes.md' }).withheld, 'outside-workspace');
});

await test('a count a log left out is unknown: it is never summed as zero and never yields a cache share', async () => {
  const whole = { usage: { calls: 2, freshInputTokens: 100, cacheReadTokens: 300, outputTokens: 10, reasoningTokens: 1 } };
  assert.deepEqual(measuredUsage([whole, whole]), { calls: 4, freshInputTokens: 200, cacheReadTokens: 600, outputTokens: 20, reasoningTokens: 2 });
  assert.deepEqual(unreportedUsage([whole]), []);
  const noSplit = { usage: { calls: 1, freshInputTokens: 0, cacheReadTokens: 300, outputTokens: 10, reasoningTokens: 0 }, unreportedUsage: ['freshInputTokens'], inputTokens: 1200 };
  assert.deepEqual(measuredUsage([whole, noSplit]), { calls: 3, freshInputTokens: 1000, cacheReadTokens: 600, outputTokens: 20, reasoningTokens: 1 });
  assert.deepEqual(unreportedUsage([whole, noSplit]), []);
  const partial = { usage: { calls: 0, freshInputTokens: 0, cacheReadTokens: 850, outputTokens: 64, reasoningTokens: 0 }, unreportedUsage: ['calls', 'freshInputTokens', 'cacheReadTokens'] };
  assert.deepEqual(unreportedUsage([whole, partial]), ['calls', 'freshInputTokens', 'cacheReadTokens']);
  const total = measuredUsage([whole, partial]);
  assert.deepEqual(total, { calls: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 74, reasoningTokens: 1 });
  assert.equal(cacheReadShare(total), undefined);
  const b = await receiptBundle();
  b.sessions[0] = { ...b.sessions[0], ...partial };
  const receipt = await buildPrReceipt(b);
  assert.equal(receiptRows(receipt).find(row => row.check === 'Fireworks Nexus').result, 'not recorded cache read · not recorded fresh input · 64 output · requested nexus/auto');
});
