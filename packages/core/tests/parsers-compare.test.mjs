import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import aiderHistory from './fixtures/session-aider.mjs';
import { computeStepHashes, newReport, redactBundle, UNTRUSTED_HEADER, validateBundle } from '../dist/index.js';
import { detectSessionFormat, parseAnySession, SessionParseError } from '../dist/parsers/auto.js';
import { compareTraces, renderComparisonMarkdown, summarizeNexusTelemetry } from '../dist/compare.js';
import { auditAndScrubText, referencesOutsidePath, scanTraceForLeaks, scrubForPublisher } from '../dist/privacy-audit.js';

const load = async name => name === 'aider.md' ? aiderHistory : readFile(new URL('./fixtures/session-' + name, import.meta.url), 'utf8');
const fixture = name => load(name).then(raw => parseAnySession(raw));
const at = '2026-03-04T10:00:00Z';
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
const trace = (...sessions) => ({
  sessions: sessions.map(p => p.session),
  steps: sessions.flatMap((p, session) => p.steps.map(s => ({ ...s, session }))).map((s, index) => ({ ...s, index })),
});
const imported = (value, options) => parseAnySession(JSON.stringify(value), options);
const shell = { id: 'cmd', name: 'run_shell_command', args: { command: "python3 - <<'PY'\nprint('test')\nPY" } };
const completion = (id, usage) => ({ timestamp: at, request: { model: 'nexus/auto', messages: [{ role: 'user', content: 'Check it' }] },
  response: { id, choices: [{ message: { role: 'assistant', content: 'Verified' } }], usage } });

for (const [name, agent] of [['codex.jsonl', 'codex'], ['claude.jsonl', 'claude-code'], ['aider.md', 'aider'],
  ['gemini.json', 'gemini'], ['nexus.jsonl', 'generic-jsonl']]) {
  test('detects ' + agent + ' by content and preserves source bytes, order and step types', async () => {
    const raw = await load(name), session = await parseAnySession(raw, { filename: 'misleading.jsonl' });
    assert.equal(detectSessionFormat(raw), agent);
    assert.equal(session.session.agent, agent);
    assert.equal(session.session.rawSha256, createHash('sha256').update(raw).digest('hex'));
    assert.ok(session.steps.length);
    assert.match(session.steps[0].prompt, /^Add bounded retries/);
    assert.deepEqual(session.steps.map(s => s.index), session.steps.map((_, i) => i));
    assert.ok(session.steps.every(s => s.session === 0 && s.startedAt <= s.endedAt && s.title.length <= 56));
    assert.equal((await computeStepHashes(session.steps)).length, session.steps.length);
    assert.deepEqual(scanTraceForLeaks(trace(session)), []);
  });
}
test('native parsers preserve chain selection, patch evidence and single billing', async () => {
  const c = await fixture('codex.jsonl'), a = await fixture('claude.jsonl');
  assert.deepEqual(c.session.usage, { calls: 1, freshInputTokens: 50, cacheReadTokens: 150, outputTokens: 24, reasoningTokens: 4 });
  assert.equal(c.steps[1].title, 'Run tests');
  assert.equal(c.steps[1].tools[0].exitCode, 0);
  assert.deepEqual(a.steps[0].messages, ['One retry is enough.']);
  assert.equal(a.steps[0].changes.files[0].path, 'src/retry.ts');
  assert.equal(a.steps[0].changes.files[0].deletions, 1);
  assert.equal(a.session.usage.freshInputTokens, 100);
  assert.equal(a.dropped.find(d => d.rule === 'sidechain').count, 1);
});
test('Aider tracks prompt continuations, edits, commit hints and rounded display amounts without inventing calls', async () => {
  const p = await fixture('aider.md');
  const [prompt, edit, commit, final] = p.steps;
  assert.equal(p.session.cliVersion, '0.86.0');
  assert.equal(p.session.requestedModel, 'example/model');
  assert.equal(p.session.timeSource, 'local-clock');
  assert.equal(prompt.prompt, 'Add bounded retries\nLeave the timeout alone.');
  assert.deepEqual(prompt.messages, ['I will bound the retry count.']);
  assert.equal(edit.tools[0].category, 'file');
  assert.equal(JSON.parse(edit.tools[0].input).replace, 'const retries = 1;');
  assert.equal(edit.changes.files[0].path, 'src/retry.ts');
  assert.equal(edit.changes.files[0].additions, 1);
  assert.equal(edit.changes.files[0].deletions, 1);
  assert.equal(p.commitHints.get(commit), '8f113af');
  assert.equal(commit.commit, undefined);
  assert.deepEqual(final.messages, ['The test suite covers the new limit.']);
  assert.deepEqual(p.usageReports[0], { step: 1, sent: '1,300', received: '45', cacheWrite: '120', cacheHit: '850', messageCostUsd: '0.012', sessionCostUsd: '0.014' });
  assert.equal(p.usageReports[1].sent, '2.3k');
  const diff = compareTraces(trace(p), trace(p));
  assert.equal(diff.tokens.calls.a, null);
  assert.equal(diff.tokens.cacheReadTokens.a, null);
  assert.equal(diff.tokens.outputTokens.a, 64);
  assert.equal(diff.workflow.durationSeconds.a, null);
});
test('Aider retains unconfirmed changes only as proposals and accepts an explicit clock offset', async () => {
  const raw = (await load('aider.md')).replace('> Applied edit to src/retry.ts', '> Skipped edit');
  const parsed = await parseAnySession(raw, { utcOffset: '+02:00' });
  assert.equal(parsed.session.startedAt, '2026-03-04T06:41:53.000Z');
  assert.equal(parsed.steps[1].changes, undefined);
  assert.equal(parsed.steps[1].tools.length, 1);
  const short = await parseAnySession('#### Fix it\n\nAll done.', { filename: '.aider.chat.history.md', timestamp: at });
  assert.equal(short.session.timeSource, 'file');
  assert.equal(short.steps[0].messages[0], 'All done.');
});
test('Gemini CLI preserves structured tool results and ignores reasoning', async () => {
  const p = await fixture('gemini.json');
  assert.deepEqual(p.session.usage, { calls: 2, freshInputTokens: 80, cacheReadTokens: 80, outputTokens: 10, reasoningTokens: 1 });
  assert.equal(p.steps[1].title, 'Run tests');
  const call = p.steps[1].tools[0];
  assert.equal(call.output, 'All passed.');
  assert.equal(p.toolCwds.get(call), '/work/retry');
  assert.ok(!JSON.stringify(p).includes('Hidden'));
});
test('Gemini CLI append-only logs honor replacements, patches and rewinds before counting messages', async () => {
  const first = { id: 'one', timestamp: at, type: 'user', content: 'Check this' };
  const stale = { id: 'two', timestamp: at, type: 'gemini', content: 'Stale content', tokens: { input: 900, output: 600 } };
  const raw = lines([{ sessionId: 'example', projectHash: 'demo', startTime: at }, first, stale,
    { ...stale, id: 'three' }, { $rewindTo: 'three' },
    { ...stale, tokens: { input: 15, output: 5, cached: 10 }, toolCalls: [shell] },
    { $patch: { updates: [{ id: 'two', content: 'Verified', toolCalls: [{ id: 'cmd', result: 'All passed' }] }] } },
    { $set: { lastUpdated: '2026-03-04T10:00:05Z' } }]);
  const p = await parseAnySession(raw);
  assert.equal(p.session.agent, 'gemini');
  assert.equal(p.session.usage.calls, 1);
  assert.equal(p.session.usage.freshInputTokens, 5);
  assert.equal(p.session.usage.outputTokens, 5);
  assert.equal(p.session.endedAt, '2026-03-04T10:00:05.000Z');
  assert.deepEqual(p.steps[0].messages, ['Verified']);
  assert.equal(p.steps[1].tools[0].output, 'All passed');
  assert.ok(!JSON.stringify(p).includes('Stale content'));
  assert.deepEqual(p.dropped.map(d => d.rule), ['rewound-message', 'superseded-message']);
  await assert.rejects(parseAnySession(raw + '\n{"$patch":{"id":"absent","content":"private"}}'), { code: 'INVALID_RECORD' });
});
test('Antigravity-style turns, Gemini parts and native function responses retain only delivered content', async () => {
  const p = await imported({ startTime: at, turns: [
    { role: 'user', parts: [{ text: 'Run the checks' }] },
    { role: 'model', parts: [{ thought: true, text: 'Hidden' }, { functionCall: shell }],
      usageMetadata: { promptTokenCount: 10, cachedContentTokenCount: 4, candidatesTokenCount: 3, thoughtsTokenCount: 2 } },
    { role: 'user', parts: [{ functionResponse: { id: 'cmd', name: shell.name, response: { output: 'Passed' } } }] },
    { role: 'assistant', content: 'Looks good.', tool_calls: [{ id: 'file', function: { name: 'read_file', arguments: '{"path":"src/main.ts"}' } }],
      usageMetadata: { promptTokenCount: 2, cachedContentTokenCount: 0, candidatesTokenCount: 1, thoughtsTokenCount: 0 } },
  ] });
  assert.deepEqual(p.session.usage, { calls: 2, freshInputTokens: 8, cacheReadTokens: 4, outputTokens: 4, reasoningTokens: 2 });
  assert.equal(p.steps[1].title, 'Run verification script');
  assert.equal(p.steps[1].tools[0].output, 'Passed');
  assert.equal(p.steps[2].title, 'Read src/main.ts');
  assert.equal(p.steps.filter(s => s.prompt).length, 1);
  assert.ok(!JSON.stringify(p).includes('Hidden'));
});
test('Gemini transcript summary is counted once and leaves absent call counts unknown', async () => {
  const p = await imported({ timestamp: at, turns: [{ prompt: 'Run checks', response: 'Done' }],
    usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 80, candidatesTokenCount: 17 } });
  assert.equal(p.steps[0].prompt, 'Run checks');
  assert.deepEqual(p.steps[0].messages, ['Done']);
  assert.equal(p.session.usage.freshInputTokens, 20);
  assert.equal(compareTraces(trace(p), trace()).tokens.calls.a, null);
});
test('OpenAI-compatible JSONL folds repeated conversation history and pairs tool results once', async () => {
  const p = await fixture('nexus.jsonl');
  assert.deepEqual(p.session.usage, { calls: 3, freshInputTokens: 400, cacheReadTokens: 400, outputTokens: 76, reasoningTokens: 16 });
  assert.deepEqual(p.steps.flatMap(s => s.prompt ?? []), ['Add bounded retries', 'De-slop the introduction.']);
  assert.equal(p.steps.flatMap(s => s.tools).length, 1);
  assert.equal(p.steps[1].tools[0].output, '2 tests passed');
  assert.equal(p.steps[1].title, 'Run tests');
  assert.equal(p.session.provider, 'fireworks-ai');
  assert.equal(p.session.requestedModel, 'nexus/auto');
});
test('separate request and response envelopes carry native creation time and do not assume a provider', async () => {
  const raw = lines([{ type: 'request', request_id: 'one', body: { model: 'example', messages: [{ role: 'user', content: 'Check' }] } },
    { type: 'response', request_id: 'one', body: { created: 1772618400, model: 'example-actual', choices: [{ message: { content: 'Done' } }], usage: { prompt_tokens: 137, completion_tokens: 17 } } }]);
  const p = await parseAnySession(raw);
  assert.equal(p.session.provider, 'unknown');
  assert.equal(p.session.requestedModel, 'example');
  assert.deepEqual(p.session.reportedModels, ['example-actual']);
  assert.equal(p.session.startedAt, new Date(1772618400 * 1000).toISOString());
  const d = compareTraces(trace(p), trace(p));
  assert.equal(d.tokens.inputTokens.a, 137);
  assert.equal(d.tokens.freshInputTokens.a, null);
  assert.equal(d.tokens.cacheReadTokens.a, null);
  assert.equal(d.tokens.reasoningTokens.a, null);
  assert.equal(d.tokens.callsPerCommit.delta, null);
});
test('generic records dedupe duplicate IDs, leave missing components unknown across the whole run and preserve explicit zero', async () => {
  const one = completion('single', { prompt_tokens: 60, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens: 0 });
  const p = await parseAnySession(lines([one, one]));
  assert.equal(p.session.usage.calls, 1);
  assert.equal(p.dropped[0].rule, 'duplicate-response');
  const more = await imported(completion('partial', undefined));
  const d = compareTraces(trace(p), trace(p, more));
  assert.deepEqual(d.tokens.cacheReadPercent, { a: 0, b: null, delta: null });
  assert.deepEqual(d.tokens.outputTokens, { a: 0, b: null, delta: null });
  assert.equal(d.tokens.calls.delta, 1);
  assert.equal(summarizeNexusTelemetry(trace(p, more)).cacheReadTokens, null);
});
test('a response-only Nexus log carries a reported model without pretending to know its requested or routed model', async () => {
  const parsed = await imported({ model: 'nexus/auto', provider: 'fireworks-ai', created: 1772618400,
    choices: [{ message: { role: 'assistant', content: 'Verified' } }], usage: { prompt_tokens: 120, prompt_tokens_details: { cached_tokens: 115 } } });
  const summary = summarizeNexusTelemetry(trace(parsed));
  assert.deepEqual(summary.requestedModels, []);
  assert.deepEqual(summary.routedModels, []);
  assert.deepEqual(summary.reportedModels, ['nexus/auto']);
  assert.equal(summary.freshInputTokens, 5);
  assert.equal(summary.calls, 1);
  assert.equal(summary.outputTokens, null);
});
test('a mixed Nexus and direct request log must be split before attributing totals', async () => {
  const direct = completion('two', {});
  direct.request.model = 'direct-model';
  await assert.rejects(parseAnySession(lines([completion('one', {}), direct])), { code: 'INVALID_RECORD' });
});
test('UTF-8 BOM does not lose the provider, opening record or original hash', async () => {
  const raw = '\uFEFF' + await load('codex.jsonl');
  const p = await parseAnySession(raw);
  assert.equal(p.session.provider, 'fireworks-ai');
  assert.equal(p.session.rawSha256, createHash('sha256').update(raw).digest('hex'));
});
test('native incomplete telemetry has no synthetic cache, reasoning or call counts', async () => {
  const raw = (await load('codex.jsonl')).replaceAll('"cached_input_tokens":150,', '').replaceAll(',"reasoning_output_tokens":4', '');
  const a = await parseAnySession(raw), b = await imported({ type: 'user', timestamp: at, message: { content: 'task' } });
  const diff = compareTraces(trace(a), trace(b));
  assert.equal(diff.tokens.inputTokens.a, 200);
  assert.equal(diff.tokens.freshInputTokens.a, null);
  assert.equal(diff.tokens.reasoningTokens.a, null);
  assert.equal(diff.tokens.calls.b, null);
  assert.equal(diff.tokens.cacheReadPercent.delta, null);
});
test('titles never expose commands or half a word at the clipping point', async () => {
  const p = await imported({ timestamp: at, messages: [
    { role: 'model', content: 'Improve the retry test coverage across all deployment environments before enabling retries' },
    { role: 'model', toolCalls: [shell] },
  ] });
  assert.equal(p.steps[0].title, 'Improve the retry test coverage across all deployment…');
  assert.equal(p.steps[1].title, 'Run verification script');
  assert.doesNotMatch(p.steps.map(s => s.title).join(' '), /python|print|<<|poll running/i);
});

const corrupt = [
  ['empty file', ' \n', 'EMPTY_INPUT'],
  ['ordinary Markdown', '#### This is not a transcript', 'UNKNOWN_FORMAT'],
  ['unrecognized object', '{"unrelated":"data"}', 'UNKNOWN_FORMAT'],
  ['truncated JSON', '{"turns":[{"role":"user"', 'INVALID_JSON'],
  ['missing timestamp', '{"messages":[{"role":"user","content":"hi"}]}', 'MISSING_TIMESTAMP'],
  ['invalid timestamp', '{"startTime":"yesterday","messages":[{"role":"user","content":"hi"}]}', 'INVALID_TIMESTAMP'],
  ['empty Gemini turns', JSON.stringify({ turns: [], timestamp: at }), 'NO_STEPS'],
  ['empty Claude assistant', JSON.stringify({ type: 'assistant', timestamp: at, message: { content: [] } }), 'NO_STEPS'],
  ['metadata-only Codex', JSON.stringify({ type: 'session_meta', timestamp: at, payload: {} }), 'NO_STEPS'],
  ['malformed Gemini turn', JSON.stringify({ timestamp: at, turns: [{ role: 'user', content: 'Start' }, {}] }), 'INVALID_RECORD'],
  ['invalid JSONL tail', (await load('claude.jsonl')) + '\n{"sensitive":"alex.tester@example.test"', 'INVALID_JSON'],
  ['malformed Codex tool JSON', lines([{ type: 'response_item', timestamp: at, payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":' } }]), 'INVALID_JSON'],
  ['Claude and Codex mixed', (await load('claude.jsonl')) + (await load('codex.jsonl')), 'INVALID_RECORD'],
  ['invalid Markdown edit block', '# aider chat started at 2026-01-01 00:00:00\n#### edit\nfile.ts\n<<<<<<< SEARCH\nold\n=======\nnew', 'TRUNCATED_EDIT'],
  ['unclosed Markdown code', '# aider chat started at 2026-01-01 00:00:00\n#### edit\n~~~ts\nhi', 'TRUNCATED_EDIT'],
  ['missing completion response', JSON.stringify({ request: { messages: [] }, timestamp: at }), 'INCOMPLETE_CALL'],
  ['empty choice list', JSON.stringify({ response: { choices: [] }, timestamp: at }), 'INVALID_RECORD'],
  ['corrupt tool call arguments', JSON.stringify({ response: { tool_calls: [{ function: { name: 'exec_command', arguments: '{"cmd":' } }] }, timestamp: at }), 'INVALID_JSON'],
  ['missing provider records', (await load('nexus.jsonl')) + '\n{}', 'INVALID_RECORD'],
  ['cache larger than input', JSON.stringify(completion('bad', { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 11 } })), 'INVALID_USAGE'],
  ['negative usage', JSON.stringify(completion('bad', { completion_tokens: -1 })), 'INVALID_USAGE'],
  ['overflow', JSON.stringify(completion('bad', { prompt_tokens: 2 ** 55 })), 'INVALID_USAGE'],
  ['contradictory duplicate', lines([completion('same', { prompt_tokens: 90 }), completion('same', { prompt_tokens: 100 })]), 'INVALID_RECORD'],
];
for (const [name, raw, code] of corrupt) {
  test('refuses ' + name + ' with a safe diagnostic', async () => {
    await assert.rejects(parseAnySession(raw), error => {
      assert.ok(error instanceof SessionParseError);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message + JSON.stringify(error), /alex\.tester|sensitive|@example/);
      return true;
    });
  });
}

test('Nexus totals use the whole input denominator, exclude unrelated sessions and keep routing separate', async () => {
  const a = await fixture('codex.jsonl'), b = await fixture('nexus.jsonl'), other = await fixture('claude.jsonl');
  const n = summarizeNexusTelemetry(trace(a, other, b));
  assert.equal(n.sessionCount, 2);
  assert.equal(n.totalSessions, 3);
  assert.equal(n.calls, 4);
  assert.equal(n.toolCalls, 2);
  assert.deepEqual(n.perSession.map(s => [s.index, s.calls, s.cacheReadPercent]), [[0, 1, 75], [2, 3, 50]]);
  assert.equal(n.inputTokens, 1000);
  assert.equal(n.freshInputTokens, 450);
  assert.equal(n.cacheReadTokens, 550);
  assert.equal(n.outputTokens, 100);
  assert.equal(n.reasoningTokens, 20);
  assert.equal(n.cacheReadPercent, 55);
  assert.deepEqual(n.requestedModels, ['nexus/auto']);
  assert.deepEqual(n.routedModels, ['backend-test']);
  assert.deepEqual(n.perSession[0].routedModels, []);
  assert.equal('savings' in n, false);
  other.session.provider = 'fireworks-ai';
  const noNexus = summarizeNexusTelemetry(trace(other));
  assert.equal(noNexus.sessionCount, 0);
  assert.equal(noNexus.calls, null);
});
test('comparison counts distinct commits, files and tools, elapsed time, and explicit de-slop requests', async () => {
  const a = trace(await fixture('claude.jsonl')), b = trace(await fixture('codex.jsonl'), await fixture('nexus.jsonl'));
  const commit = chr => ({ sha: chr.repeat(40), committedAt: at, message: 'Add retries' });
  a.steps[0].commit = commit('a');
  b.steps[1].commit = commit('b');
  b.steps[2].commit = commit('b');
  b.steps[4].commit = commit('c');
  const file = path => ({ path, status: 'modified', additions: 1, deletions: 0 });
  b.steps[2].changes = { source: 'git', files: [file('b.ts'), file('a.ts')] };
  b.steps[4].changes = { source: 'git', files: [file('a.ts')] };
  const before = JSON.stringify([a,b]), d = compareTraces(a, b);
  assert.equal(JSON.stringify([a,b]), before);
  assert.deepEqual(d, compareTraces(structuredClone(a), structuredClone(b)));
  assert.deepEqual(d.tokens.freshInputTokens, { a: 100, b: 450, delta: 350 });
  assert.deepEqual(d.tokens.cacheReadTokens, { a: 100, b: 550, delta: 450 });
  assert.deepEqual(d.tokens.cacheReadPercent, { a: 50, b: 55, delta: 5 });
  assert.deepEqual(d.tokens.outputTokens, { a: 30, b: 100, delta: 70 });
  assert.deepEqual(d.tokens.reasoningTokens, { a: 0, b: 20, delta: 20 });
  assert.deepEqual(d.tokens.callsPerCommit, { a: 1, b: 2, delta: 1 });
  assert.deepEqual(d.workflow.durationSeconds, { a: 20, b: 68, delta: 48 });
  assert.deepEqual(d.workflow.steps, { a: 1, b: 5, delta: 4 });
  assert.deepEqual(d.workflow.commits, { a: 1, b: 2, delta: 1 });
  assert.deepEqual(d.workflow.filesTouched, { a: 1, b: 2, delta: 1 });
  assert.deepEqual(d.workflow.filesAdded, ['a.ts', 'b.ts']);
  assert.deepEqual(d.workflow.filesRemoved, ['src/retry.ts']);
  assert.deepEqual(d.workflow.toolsRemoved, ['Edit']);
  assert.deepEqual(d.workflow.toolsAdded, ['exec_command']);
  assert.equal(d.workflow.uniqueTools.b, 1);
  assert.equal(d.prompts.sameFirst, true);
  assert.equal(d.prompts.shared, 1);
  assert.equal(d.prompts.overlapPercent, 50);
  assert.equal(d.prompts.count.delta, 2);
  assert.equal(d.prompts.deSlopIterations.delta, 1);
  const md = renderComparisonMarkdown(d);
  assert.ok(md.startsWith(UNTRUSTED_HEADER));
  assert.match(md, /Cache share of input \| 50% \| 55% \| \+5 pp/);
  assert.match(md, /Files only in B\n\n- a.ts\n- b.ts/);
});
test('counts a recorded read once and ignores unconfirmed, withheld and failed file operations', async () => {
  const p = await imported({ timestamp: at, messages: [{ role: 'model', toolCalls: [
    { name: 'read_file', args: { path: 'src/index.ts' }, result: 'file contents' },
    { name: 'read_file', args: { path: 'src/index.ts' }, result: 'same file' },
    { name: 'edit_file', args: { path: 'unconfirmed.ts' } },
    { name: 'read_file', args: { path: 'unreadable.ts' }, exitCode: 1, result: 'failed' },
    { name: 'read_file', args: { path: '/private/outside.txt' }, result: 'withheld' },
  ] }] });
  const d = compareTraces(trace(), trace(p));
  assert.deepEqual(d.workflow.filesAdded, ['src/index.ts']);
  assert.equal(d.workflow.filesTouched.b, 1);
});
test('Markdown protects readers against raw markup, controls and unredacted prompts', async () => {
  const a = trace(await fixture('claude.jsonl'));
  a.steps[0].prompt = 'alex.tester@example.test | text\n# Spoofed heading <img> \x1b[31m';
  const d = compareTraces(a, trace());
  assert.equal(d.prompts.sameFirst, null);
  assert.equal(d.tokens.calls.delta, null);
  const md = renderComparisonMarkdown(d);
  assert.doesNotMatch(md, /\n# Spoofed|<img>|\x1b|alex\.tester|NaN|Infinity/);
});

const home = ['', 'Users', 'sampledev'].join('/');
const options = { repoRoot: home + '/repo', sensitiveFilenames: ['Private Playbook.md', 'How we review an entry.md'], literalValues: ['private.team[2]', 'sensitive string'] };
const fake = 'FAKE_TEST_OnlySyntheticLetters000';
const entropy = 'A2fRxM7nDsYbC19' + 'QZ5t8WLVzwxNBpaH';
const untrusted = [
  ['plain email', 'alex.tester@example.test', 'alex.tester'],
  ['plus address', 'Reply to <dev+app@example.org>', 'dev+app'],
  ['apostrophe', "o'connor@team.example", 'connor'],
  ['RFC quoted name', '"alex tester"@example.test', 'alex tester'],
  ['RFC punctuation', 'team!#$%&*+=@example.test', 'team!'],
  ['IP address literal', 'team@[192.0.2.1]', '192.0.2.1'],
  ['Unicode mail', 'prénom+bot@équipe.example', 'prénom'],
  ['mailto', 'mailto:alex.tester@EXAMPLE.TEST?subject=report', 'alex.tester'],
  ['noreply', 'bot@users.noreply.github.com', 'users.noreply'],
  ...['fw_', 'sk-', 'sk_', 'sk-ant-', 'ghp_', 'github_pat_', 'xoxb-', 'gho_', 'cfut_', 'rgm_'].map(prefix => [prefix + ' token', 'value ' + prefix + fake, fake]),
  ['AWS style', 'AKIA' + 'FAKETESTONLY0000', 'FAKETEST'],
  ['Google style', 'AIza' + 'Z'.repeat(35), 'ZZZZ'],
  ['JWT', 'eyJfake.part_2.signature_FAKE_TEST', 'signature_FAKE'],
  ['bearer', 'Authorization: bEaReR x.y-Fake123', 'Fake123'],
  ['HTTP basic', 'Authorization: Basic RkFLRTpURVNU', 'RkFLR'],
  ['URL password', 'https://alex:private%40test@host.test/path', 'private%40test', 'alex'],
  ['JSON property', '{"access_token":"test-only"}', 'test-only'],
  ['secret assignment', "DATABASE_URL='postgres://alex:sample@internal/db'", 'sample', 'alex'],
  ['PEM', '-----BEGIN PRIVATE KEY-----\nsyntheticdata\n-----END PRIVATE KEY-----', 'syntheticdata'],
  ['entropy', 'Opaque value ' + entropy, entropy],
  ['Mac home', home + '/Documents/Private.md', 'sampledev', 'Private.md'],
  ['Linux home', '/home/sampledev/Secrets/Notes.txt', 'sampledev', 'Notes.txt'],
  ['Windows home', String.raw`C:\Users\sampledev\Files\milestones.txt`, 'sampledev', 'milestones.txt'],
  ['Windows quoted', String.raw`type "C:\Users\sampledev\Other Notes.md"`, 'sampledev', 'Notes.md'],
  ['escaped Windows', JSON.stringify({ path: String.raw`C:\Users\sampledev\Desktop\File.txt` }), 'sampledev', 'File.txt'],
  ['home shorthand', 'cat ~/notes/One.md', 'One.md'],
  ['environment', 'cat "$HOME/notes/Team Report.md"', 'Report.md'],
  ['URI', 'file:///home/sampledev/Files/Hidden%20Memo.md', 'Memo.md'],
  ['parent directory', 'cat ../Private/Minutes.txt', 'Minutes.txt'],
  ['normalized escape', 'cat ' + home + '/repo/../private/First.md', 'First.md'],
  ['sibling prefix', home + '/repo-elsewhere/external.ts', 'external.ts'],
  ['non-home absolute', '/srv/business/Secret.txt', 'Secret.txt'],
  ['quoted segment', "cat /srv/guides/'Our Winning Notes (Example).md'", 'Winning', 'Example'],
  ['unquoted prose', 'Read /srv/guides/An Outside Team Review.md, then reply', 'Review.md', 'Outside Team'],
  ['escaped path', String.raw`cat /srv/notes/Very\ Private\ Notes.md`, 'Notes.md', 'Very'],
  ['double quoted list', 'cat "/srv/private/First File.md" "/home/sampledev/Second File.md"', 'File.md', 'sampledev'],
  ['directory and filename quoted separately', 'cat "/srv/docs"/"Standalone Report.md"', 'Standalone', 'Report.md'],
  ['nested traversal', 'cat src/../../../private/Talk.pdf', 'Talk.pdf'],
  ['directory with index', '/srv/revisions[3]/Report.pdf', 'Report.pdf'],
  ['unquoted space in directory', '/home/guest/Other Folder/Company Minutes.txt', 'Folder', 'Minutes.txt'],
  ['quoted apostrophe in prose', "Read /srv/guest/Writer's Draft.txt", 'Draft.txt'],
  ['basename echoed in same output', 'read /srv/team/Private Review.txt\nOpened Private Review.txt', 'Review.txt'],
  ['unsafe basename', 'Read Private Playbook.md after upload', 'Playbook.md'],
  ['case-insensitive filename', 'see HOW WE REVIEW AN ENTRY.MD', 'ENTRY.MD'],
  ['encoded filename', 'Private%20Playbook.md', 'Playbook.md'],
  ['literal punctuation', 'private.team[2] only', 'team[2]'],
  ['literal with spaces', 'a sensitive string', 'sensitive string'],
];
for (const [label, original, ...residual] of untrusted) {
  test('privacy corpus clears ' + label + ' and produces safe findings', () => {
    const findings = scanTraceForLeaks({ steps: [{ tools: [{ input: original }] }] }, options);
    const clean = auditAndScrubText(original, options);
    assert.ok(findings.length && clean.findings.length);
    for (const hit of findings) {
      assert.match(hit.severity, /^(high|medium)$/);
      assert.equal(hit.location, '$.steps[0].tools[0].input');
      assert.equal(hit.redactedPreview, '[REDACTED:' + hit.category + ']');
    }
    for (const needle of residual) assert.equal(JSON.stringify([clean, findings]).includes(needle), false);
    assert.deepEqual(scanTraceForLeaks({ steps: [{ tools: [{ input: clean.text }] }] }, options), []);
    assert.equal(auditAndScrubText(clean.text, options).text, clean.text);
  });
}
test('the opt-in email exception is limited to reserved suffixes and email redaction is exact', () => {
  const text = 'alex@example.test owner@sub.example other@example.org';
  const hidden = '[REDACTED:email]';
  assert.equal(auditAndScrubText(text).text, [hidden,hidden,hidden].join(' '));
  assert.equal(auditAndScrubText(text, { allowSyntheticEmails: true }).text, 'alex@example.test owner@sub.example ' + hidden);
  assert.equal(auditAndScrubText('test@my.test.evil', { allowSyntheticEmails: true }).text, hidden);
  assert.equal(auditAndScrubText(home + '/Confidential Notes.md').text, '[REDACTED:outside-path]');
});
test('safe paths, provenance hashes, Git remotes and ordinary instructions stay readable', () => {
  const allowed = ['git@github.com:octocat/demo.git', 'ssh://git@github.com/octocat/demo', 'https://host.test/home/test/details',
    'Basic tutorial for building a tool', 'Basic usage of task-manager and ask-Albert', 'src/scripts/task-manager-1234567890/README.md', '--- /dev/null',
    createHash('sha256').update('demo').digest('hex'), createHash('sha1').update('demo').digest('hex')];
  for (const text of allowed) assert.deepEqual(auditAndScrubText(text), { text, findings: [] });
  assert.equal(auditAndScrubText(home + '/repo/src/retry.ts', options).text, './src/retry.ts');
  assert.equal(auditAndScrubText(String.raw`C:\Dev\Repo\src\main.ts`, { repoRoot: 'c:/dev/repo' }).text, './src/main.ts');
});
test('route declarations, regex literals and diff markers survive the publishing pass', () => {
  const publicCode = '+fetch("/api/traces");\n+route("/benchmarks");\n+const pattern = /[$,]/g;\n+Web Crypto / Node; a / b';
  assert.deepEqual(auditAndScrubText(publicCode, options), { text: publicCode, findings: [] });
  const diff = '@@ -1 +1 @@\n-alex@example.test\n+sam@example.test';
  assert.equal(auditAndScrubText(diff, options).text, '@@ -1 +1 @@\n-[REDACTED:email]\n+[REDACTED:email]');
  assert.equal(auditAndScrubText('fetch("/home/sampledev/secret")').text.includes('sampledev'), false);
});
test('scans arbitrary keys and all text surfaces without echoing private property names', () => {
  const mail = 'private@example.test';
  const sample = { [mail]: { prompt: mail }, sessions: [{ repo: { branch: mail } }],
    playbook: { markdown: mail }, steps: [{ changes: { files: [{ diff: mail }] }, checkpoint: { tests: { summary: mail } }, title: mail }] };
  const findings = scanTraceForLeaks(sample);
  assert.equal(findings.length, 7);
  assert.ok(!JSON.stringify(findings).includes('private'));
  assert.ok(findings.some(f => f.location === '$.steps[0].changes.files[0].diff'));
});
test('publisher hook keeps the original marker convention and identifies tools that require withholding', () => {
  const replacements = [];
  const input = 'cat /srv/private/Quiet.txt && echo sample@example.test';
  assert.equal(referencesOutsidePath(input, options.repoRoot), true);
  assert.equal(referencesOutsidePath('cat ' + options.repoRoot + '/file.ts', options.repoRoot), false);
  const result = scrubForPublisher(input, options, (rule, marker) => { replacements.push(rule); return marker; });
  assert.equal(result, 'cat [OUTSIDE_WORKSPACE] && echo [REDACTED]');
  assert.deepEqual(replacements, ['outside-path', 'email-address']);
});
test('generic object credential fields trigger the gate even for short values', () => {
  const input = { apiKey: 'short', password: 'simple', tokenCount: '100' };
  const hits = scanTraceForLeaks(input);
  assert.equal(hits.length, 2);
  assert.equal(JSON.stringify(hits).includes('simple'), false);
  assert.deepEqual(scanTraceForLeaks({ apiKey: '[REDACTED:credential]' }), []);
});
test('native session still seals and validates after the shared CLI/browser redaction plus pre-publish scan', async () => {
  const parsed = await fixture('codex.jsonl');
  const b = { schemaVersion: 'rungist.v1', title: 'Retry changes', summary: '', ...trace(parsed), assets: [], redaction: newReport(),
    provenance: { algorithm: 'sha256-chain-v1', stepHashes: [] } };
  b.steps[0].messages.push('alex.tester@example.test');
  b.steps[1].tools[0].input = "cat " + home + "/notes/'Private Playbook.md'";
  const before = JSON.stringify(b);
  assert.ok(scanTraceForLeaks(b, options).length >= 2);
  const clean = redactBundle(b, options);
  clean.provenance.stepHashes = await computeStepHashes(clean.steps);
  assert.deepEqual(scanTraceForLeaks(clean, options), []);
  assert.equal(clean.steps[1].tools[0].withheld, 'outside-workspace');
  assert.equal((await validateBundle(clean)).ok, true);
  assert.equal(JSON.stringify(b), before);
});
