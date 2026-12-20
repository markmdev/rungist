import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalJson, installCommand, makeTraceId, publishCommand, renderMarkdown, sha256 } from '@rungist/core';
import { listen, memory } from '../../worker/dist/tests/harness.js';

const run = promisify(execFile);
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const png = fileURLToPath(new URL('../../core/tests/fixtures/tiny.png', import.meta.url));
const mp4 = fileURLToPath(new URL('../../core/tests/fixtures/tiny.mp4', import.meta.url));
const blue = fileURLToPath(new URL('../../core/tests/fixtures/tiny-blue.mp4', import.meta.url));
const seed = fileURLToPath(new URL('../../../scripts/seed-showcase.mjs', import.meta.url));
const invoke = (repo, ...args) => run(process.execPath, [bin, ...args], { cwd: repo });
async function worker(t) {
  const { env, objects, db } = memory(), server = await listen(env);
  t.after(async () => { await server.close(); db.close(); });
  return { origin: server.origin, objects, env };
}
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const jsonl = (path, rows) => writeFile(path, rows.map(x => JSON.stringify(x)).join('\n'));
async function setup(t) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'rungist-test-')));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const repo = join(temp, 'repo'); git(temp, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'publisher@example.test'); git(repo, 'config', 'user.name', 'Publisher');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/example/demo.git');
  await writeFile(join(repo, 'app.txt'), 'before\n');
  git(repo, 'add', 'app.txt'); git(repo, 'commit', '-qm', 'base');
  const startCommit = git(repo, 'rev-parse', 'HEAD');
  await writeFile(join(repo, 'app.txt'), 'after\n'); git(repo, 'commit', '-qam', 'improve app');
  const sha = git(repo, 'rev-parse', 'HEAD');
  const stamp = n => `2025-12-01T12:00:${String(n).padStart(2,'0')}Z`;
  const code = join(repo, 'rollout-codex.jsonl'), claude = join(repo, 'claude.jsonl');
  const event = (n, type, payload) => ({ timestamp: stamp(n), type, payload });
  const call = (n, id, cmd) => event(n, 'response_item', { type: 'function_call', name: 'exec_command', call_id: id, arguments: JSON.stringify({ cmd, workdir: repo }) });
  const output = (n, id, value) => event(n, 'response_item', { type: 'function_call_output', call_id: id, output: value });
  await writeFile(join(temp, 'private.txt'), 'private test data');
  await symlink(join(temp, 'private.txt'), join(repo, 'link.txt'));
  await writeFile(join(repo, '.env'), 'LAUNCH_CODE="river signal"\n');
  await jsonl(code, [
    event(0, 'session_meta', { cwd: repo, provider: 'fireworks', git: { repository_url: 'https://github.com/example/demo.git', branch: 'main', commit_hash: startCommit } }),
    event(1, 'turn_context', { model: 'nexus-auto' }),
    event(2, 'response_item', { type: 'message', role: 'user', content: 'private original prompt' }),
    call(3, 'outside', `cat ${join(temp, 'private.txt')}`), output(4, 'outside', 'hidden outside evidence'),
    call(5, 'link', 'cat link.txt'), output(6, 'link', 'hidden symlink evidence'),
    event(7, 'response_item', { type: 'message', role: 'assistant', content: 'river signal publisher@example.test custom-private' }),
    call(8, 'git', 'git commit -m improve'), output(9, 'git', `[main ${sha.slice(0, 8)}] improve app`),
  ]);
  await jsonl(claude, [
    { type: 'user', uuid: 'u', timestamp: stamp(10), cwd: repo, message: { content: 'another private prompt' } },
    { type: 'assistant', uuid: 'a', parentUuid: 'u', timestamp: stamp(11), cwd: repo, message: { model: 'claude-example', content: [{ type: 'text', text: 'Completed.' }] } },
  ]);
  return { repo, code, claude, sha };
}

await test('checkpoint, chronological dry-run merge, Git diffs, redaction, verify and tamper rejection', async t => {
  const { repo, code, claude, sha } = await setup(t);
  const out = join(repo, 'bundle.json');
  await invoke(repo, 'checkpoint', 'Verified image', '--image', png, '--tests', 'pass', '--test-summary', '2 checks');
  const result = await invoke(repo, 'publish', claude, code, '--title', 'Evolution', '--dry-run', '--out', out, '--public-prompt', 'Public request', '--redact-literal', 'custom-private');
  assert.match(result.stdout, /2 sessions.*1 assets/); assert.match(result.stdout, /2 outputs withheld/);
  assert.match(result.stdout, /Dry run/);
  const bytes = await readFile(out, 'utf8'), b = JSON.parse(bytes);
  assert.equal(bytes, canonicalJson(b));
  assert.deepEqual(b.sessions.map(s => s.agent), ['codex', 'claude-code']);
  assert.equal(b.sessions[0].rawSha256, await sha256(await readFile(code)));
  const commit = b.steps.find(s => s.changes?.source === 'git');
  assert.equal(commit.commit.sha, sha);
  assert.equal(commit.title, 'Commit: improve app');
  assert.match(commit.changes.files[0].diff, /-before\n\+after/);
  assert.equal(b.steps[0].prompt, 'Public request'); assert.equal(b.steps[0].promptEdited, true);
  assert.doesNotMatch(bytes, /river signal|publisher@example\.test|custom-private|private (?:original|prompt)|hidden (?:outside|symlink) evidence/);
  const withheld = b.steps.flatMap(s => s.tools).filter(tool => tool.withheld === 'outside-workspace');
  assert.equal(withheld.length, 2);
  for (const tool of withheld) {
    assert.equal(tool.input, '[command withheld: named a path outside the workspace]');
    assert.equal(tool.output, undefined);
  }
  assert.doesNotMatch(bytes, /private\.txt|link\.txt/);
  assert.deepEqual(b.steps.at(-1).checkpoint.tests, { status: 'pass', summary: '2 checks' });
  assert.equal(b.steps.at(-1).checkpoint.asset, b.assets[0].sha256);
  assert.match((await invoke(repo, 'verify', out)).stdout, /Verified/);
  await writeFile(out, bytes.replace('Public request','Public requesT'));
  await assert.rejects(invoke(repo, 'verify', out), { code: 1 });
  await writeFile(out, bytes.replace('Evolution', 'EvolutioN'));
  await assert.rejects(invoke(repo, 'verify', out), { code: 1 });
  await writeFile(out, bytes);
  const backfill = join(repo, 'backfill.json');
  await invoke(repo, 'backfill', '--repo', repo, '--bundle', out, '--screenshots', `${sha}:${png}`, '--out', backfill);
  const filled = JSON.parse(await readFile(backfill));
  assert.equal(filled.steps.find(s => s.changes?.source === 'git').checkpoint.capturedBy, 'backfill');
  assert.notDeepEqual(filled.provenance.stepHashes, b.provenance.stepHashes);
  await invoke(repo, 'verify', backfill);
});

await test('publish redacts participant emails across a dry-run bundle and preserves Git SSH remotes', async t => {
  const { repo, code, sha } = await setup(t);
  const email = 'jane.doetest@example.com', remote = 'git@github.com:octocat/demo.git';
  const evidence = `${email} ${remote}`;
  await writeFile(join(repo, 'app.txt'), `${evidence}\n`);
  git(repo, 'commit', '-qam', `Credit ${email}`);
  const commit = git(repo, 'rev-parse', 'HEAD');
  const notes = ['', 'Users', 'alice', 'notes'].join('/');
  const row = (type, payload) => ({ timestamp: '2025-12-01T12:00:00Z', type, payload });
  const event = payload => row('response_item', payload);
  const call = (id, cmd) => event({ type: 'function_call', name: 'exec_command', call_id: id, arguments: { cmd } });
  const output = (id, text) => event({ type: 'function_call_output', call_id: id, output: text });
  await jsonl(code, [
    row('session_meta', { cwd: repo, git: { repository_url: 'https://github.com/octocat/demo', branch: 'main', commit_hash: sha } }),
    event({ type: 'message', role: 'user', content: evidence }),
    event({ type: 'message', role: 'assistant', content: evidence }),
    call('contact', `printf '%s' '${evidence}'`), output('contact', evidence),
    call('outside', `cat ${notes}/'Private Roadmap.md' "${notes}/My Plan.md"`), output('outside', 'Outside text from Private Roadmap.md and My Plan.md'),
    call('commit', `git commit -m 'Credit ${email}'`), output('commit', `[main ${commit.slice(0, 8)}] Credit ${email}`),
  ]);
  const out = join(repo, 'bundle.json');
  await invoke(repo, 'publish', code, '--dry-run', '--out', out);
  const bytes = await readFile(out, 'utf8'), bundle = JSON.parse(bytes);
  const [prompt, change] = bundle.steps;
  const expected = `[REDACTED] ${remote}`;
  assert.equal(prompt.prompt, expected);
  assert.deepEqual(prompt.messages, [expected]);
  assert.equal(prompt.tools[0].input, `printf '%s' '${expected}'`);
  assert.equal(prompt.tools[0].output, expected);
  assert.equal(prompt.tools[1].input, '[command withheld: named a path outside the workspace]');
  assert.equal(prompt.tools[1].output, undefined);
  assert.equal(change.title, 'Commit: Credit [REDACTED]');
  assert.ok(change.changes.files[0].diff.includes(`+${expected}`));
  assert.equal(bundle.redaction.replaced.find(r => r.rule === 'email-address').count, 8);
  for (const published of [bytes, renderMarkdown(bundle)]) {
    assert.doesNotMatch(published, /jane\.doetest@example\.com|alice|Private Roadmap|My Plan|Outside text/);
    assert.ok(published.includes(remote));
  }
  await invoke(repo, 'verify', out);
});

await test('publish uploads exact bytes, verify checks URL hash, delete uses manage token and trailer preserves HEAD', async t => {
  const { repo, code, sha } = await setup(t);
  const uploads = new Map();
  const token = 'manage_test_xxxxxxxxxx';
  let stored, traceId, deleted = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method === 'PUT') { uploads.set(req.url.split('/').at(-1), body); res.writeHead(201).end(); }
    else if (req.method === 'POST') {
      stored = body.toString();
      const rootHash = await sha256(body); traceId = makeTraceId(JSON.parse(stored).title, rootHash);
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: traceId, rootHash, manageToken: token }));
    } else if (req.method === 'GET' && req.url.startsWith('/a/')) {
      const asset = uploads.get(req.url.slice(3));
      res.writeHead(asset ? 200 : 404).end(asset);
    } else if (req.method === 'GET' && !deleted) res.writeHead(200, { 'Content-Type': 'application/json' }).end(stored);
    else if (req.method === 'DELETE' && req.url === `/api/traces/${traceId}` && req.headers.authorization === `Bearer ${token}`) { deleted = true; res.writeHead(204).end(); }
    else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  await invoke(repo, 'checkpoint', 'Image', '--image', png);
  const result = await invoke(repo, 'publish', code, '--endpoint', endpoint, '--write-trailer');
  assert.match(result.stdout, new RegExp(token));
  const b = JSON.parse(stored); assert.equal(stored, canonicalJson(b));
  assert.deepEqual(uploads.get(b.assets[0].sha256), await readFile(png));
  assert.equal(git(repo, 'rev-parse', 'HEAD'), sha);
  assert.match(git(repo, 'notes', '--ref=rungist', 'show'), /RunGist:/);
  const trace = `${endpoint}/t/${traceId}.md`;
  await invoke(repo, 'verify', trace);
  uploads.set(b.assets[0].sha256, Buffer.alloc(b.assets[0].bytes));
  await assert.rejects(invoke(repo, 'verify', trace), { code: 1, stderr: /INVALID_ASSET/ });
  uploads.delete(b.assets[0].sha256);
  await assert.rejects(invoke(repo, 'verify', trace), { code: 1, stderr: /INVALID_ASSET/ });
  await assert.rejects(invoke(repo, 'verify', `${endpoint}/t/bad-${'0'.repeat(16)}`), { code: 1 });
  await invoke(repo, 'delete', `${endpoint}/t/${traceId}`, '--token', token);
  assert.equal(deleted, true);
});

await test('verify --github rejects a matching commit outside the claiming session, including a duplicate claim', async t => {
  const { repo, code } = await setup(t);
  const file = join(repo, 'published.json');
  await invoke(repo, 'publish', code, '--dry-run', '--out', file);
  const b = JSON.parse(await readFile(file));
  const { computeStepHashes } = await import('@rungist/core');
  const step = b.steps.find(s => s.commit);
  step.commit.committedAt = '2012-04-01T12:00:00.000Z';
  const mock = join(repo, 'mock-github.mjs');
  await writeFile(mock, `globalThis.fetch = async url => {
    if (String(url) !== 'https://api.github.com/repos/example/demo/commits/${step.commit.sha}') throw new Error('Unexpected URL');
    return Response.json(${JSON.stringify({ sha: step.commit.sha, commit: { committer: { date: step.commit.committedAt } } })});
  };`);
  const verify = () => run(process.execPath, ['--import', mock, bin, 'verify', file, '--github'], { cwd: repo });
  await rm(`${file}.sha256`);
  const invalid = { ...b.sessions[0] };
  b.sessions[0].startedAt = b.sessions[0].endedAt = step.commit.committedAt;
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  await writeFile(file, canonicalJson(b));
  assert.match((await verify()).stdout, /Verified/);
  b.sessions.push(invalid);
  b.steps.push({ ...step, index: b.steps.length, session: 1 });
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  await writeFile(file, canonicalJson(b));
  await assert.rejects(verify(), { code: 1, stderr: /outside-session/ });
});

async function disappearingBoard(t) {
  const { origin, env } = await worker(t);
  const made = await fetch(origin + '/api/boards', { method: 'POST', body: JSON.stringify({ name: 'Launch week' }) });
  assert.equal(made.status, 201);
  const { slug, publishToken } = await made.json(), path = origin + '/api/boards/' + slug;
  const put = env.BUCKET.put;
  env.BUCKET.put = async (key, ...args) => {
    const stored = await put(key, ...args);
    if (key.startsWith('traces/')) {
      const deleted = await fetch(path, { method: 'DELETE', headers: { 'X-Board-Token': publishToken } });
      assert.equal(deleted.status, 204);
    }
    return stored;
  };
  return { origin, path, args: ['--endpoint', origin, '--board', slug], options: { env: { ...process.env, RUNGIST_ADMIN_TOKEN: '', RUNGIST_BOARD_KEY: publishToken } } };
}

await test('when the board disappears during publish the CLI still prints a working link and management token', async t => {
  const { repo, code } = await setup(t), { origin, path, args, options } = await disappearingBoard(t);
  const result = await run(process.execPath, [bin, 'publish', code, ...args], { ...options, cwd: repo }).catch(error => error);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /published.*did not add it to the board/);
  assert.equal((await fetch(path)).status, 404);
  const token = result.stdout.match(/manageToken \(shown once\): (\S+)/)?.[1];
  assert.ok(token, 'published trace has no management token in CLI output');
  assert.ok(!result.stdout.includes('Board:') && !result.stderr.includes(token));
  const url = result.stdout.split('\n').find(line => line.startsWith(origin + '/t/'));
  assert.ok(url);
  assert.equal((await fetch(url + '.json')).status, 200);
  const removed = await fetch(origin + '/api/traces/' + url.split('/').at(-1), { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
  assert.equal(removed.status, 204);
  assert.equal((await fetch(url + '.json')).status, 404);
});

await test('when the board disappears during seeding the showcase reports only the published trace', async t => {
  const { origin, path, args, options } = await disappearingBoard(t);
  const result = await run(process.execPath, [seed, ...args], options).catch(error => error);
  assert.equal((await fetch(path)).status, 404);
  const url = result.stdout.split('\n').find(line => line.startsWith(origin + '/t/'));
  assert.equal((await fetch(url + '.json')).status, 200);
  assert.ok(!result.stdout.includes('On board'), 'claimed membership on a deleted board');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /published.*did not add it to the board/);
});

await test('seeding an existing trace onto a board confirms membership, including on retry', async t => {
  const { origin } = await worker(t);
  const { slug, publishToken } = await (await fetch(origin + '/api/boards', { method: 'POST', body: JSON.stringify({ name: 'Launch week' }) })).json();
  const args = [seed, '--endpoint', origin];
  const first = await run(process.execPath, args);
  const url = first.stdout.split('\n').find(line => line.startsWith(origin + '/t/'));
  for (let i = 0; i < 2; i++) {
    const result = await run(process.execPath, [...args, '--board', slug], { env: { ...process.env, RUNGIST_BOARD_KEY: publishToken } });
    const { traces } = await (await fetch(origin + '/api/boards/' + slug)).json();
    assert.deepEqual(traces.map(row => row.id), [url.split('/').at(-1)]);
    assert.ok(result.stdout.includes('On board ' + slug));
  }
});

await test('publish --board sends the board slug and key, accepts the key from the environment and refuses half a target', async t => {
  const { repo, code } = await setup(t);
  const key = ['rgb', 'c'.repeat(64)].join('_');
  const seen = [];
  let attach = true;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks), rootHash = await sha256(body), id = makeTraceId(JSON.parse(body.toString()).title, rootHash);
    seen.push({ slug: req.headers['x-board-slug'], key: req.headers['x-board-token'] });
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id, rootHash, manageToken: 'manage_test_xxxxxxxxxx', ...(attach && req.headers['x-board-slug'] ? { board: { slug: req.headers['x-board-slug'] } } : {}) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const publish = (title, args, env = {}) => run(process.execPath, [bin, 'publish', code, '--endpoint', endpoint, '--title', title, ...args], { cwd: repo, env: { ...process.env, RUNGIST_BOARD_KEY: '', ...env } });
  const first = await publish('On a board', ['--board', 'launch-week', '--board-key', key]);
  assert.match(first.stdout, new RegExp(`Board: ${endpoint}/b/launch-week`)); assert.ok(!first.stdout.includes(key));
  await publish('From the environment', ['--board', 'launch-week'], { RUNGIST_BOARD_KEY: key });
  await publish('No board', [], { RUNGIST_BOARD_KEY: key });
  assert.deepEqual(seen, [{ slug: 'launch-week', key }, { slug: 'launch-week', key }, { slug: undefined, key: undefined }]);
  for (const args of [['--board', 'launch-week'], ['--board-key', key], ['--board', 'Launch Week', '--board-key', key], ['--board', 'launch-week', '--board-key', 'not-a-key']]) {
    await assert.rejects(publish('Refused', args), { code: 1, stderr: /needs --board <slug> and its key/ });
  }
  assert.equal(seen.length, 3);
  attach = false;
  await assert.rejects(publish('Not attached', ['--board', 'launch-week', '--board-key', key]), { code: 1, stderr: /did not add it to the board/ });
});

await test('pr-comment renders a receipt for a file or a live URL, matches a pull request and rejects a foreign link', async t => {
  const { repo, code, sha } = await setup(t);
  const file = join(repo, 'run.json'), out = join(repo, 'receipt.md');
  await invoke(repo, 'publish', code, '--title', 'Receipt run', '--dry-run', '--out', file);
  const stored = await readFile(file, 'utf8'), id = makeTraceId('Receipt run', await sha256(stored));
  const local = await invoke(repo, 'pr-comment', file);
  assert.ok(local.stdout.startsWith('<!-- rungist-receipt -->\n### HowICooked receipt · Unaltered\n'));
  assert.match(local.stdout, /\| Commits \| 1 recorded \|/); assert.match(local.stdout, new RegExp(`\\| 2 \\| \`${sha.slice(0, 7)}\` \\| improve app \\|`));
  assert.match(local.stdout, /outside-workspace outputs withheld/); assert.doesNotMatch(local.stdout, /Replay Agent Run|river signal|publisher@example\.test/);
  const linked = await invoke(repo, 'pr-comment', file, '--url', `https://rungist.example.test/t/${id}`, '--out', out);
  assert.match(linked.stdout, /Wrote the receipt to receipt\.md/);
  assert.ok((await readFile(out, 'utf8')).includes(`**[Replay Agent Run](https://rungist.example.test/t/${id})**`));
  await assert.rejects(invoke(repo, 'pr-comment', file, '--url', `https://rungist.example.test/t/other-${'0'.repeat(16)}`), { code: 1, stderr: /does not link to this run/ });
  await assert.rejects(invoke(repo, 'pr-comment', file, '--pr', 'https://example.test/pull/1'), { code: 1, stderr: /pull request URL like/ });

  const server = createServer((req, res) => req.url === `/t/${id}.json` ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(stored) : res.writeHead(404).end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const live = `http://127.0.0.1:${server.address().port}/t/${id}`;
  const mock = join(repo, 'mock-github.mjs'), committedAt = JSON.parse(stored).steps.find(s => s.commit).commit.committedAt;
  await writeFile(mock, `const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (!target.startsWith('https://api.github.com/')) return real(url, init);
    if (init?.headers?.Authorization !== 'Bearer test-token') throw new Error('Missing GitHub token');
    if (target === 'https://api.github.com/repos/example/demo/commits/${sha}') return Response.json(${JSON.stringify({ sha, commit: { committer: { date: committedAt } } })});
    if (target === 'https://api.github.com/repos/example/demo/pulls/7/commits?per_page=100') return Response.json([{ sha: '${sha}', commit: { message: 'improve app' } }, { sha: '${'9'.repeat(40)}', commit: { message: 'manual tweak' } }]);
    throw new Error('Unexpected URL');
  };`);
  const comment = (...flags) => run(process.execPath, ['--import', mock, bin, 'pr-comment', `${live}.md`, '--pr', 'https://github.com/example/demo/pull/7', ...flags], { cwd: repo, env: { ...process.env, GH_TOKEN: 'test-token' } });
  const receipt = await comment();
  assert.match(receipt.stdout, /and the root matches the link/);
  assert.match(receipt.stdout, /\| Pull request \| 1 of 2 commits in example\/demo#7 are recorded in this run \|/);
  await assert.rejects(comment('--github'), { code: 1, stdout: '', stderr: /outside-session/ });
  assert.match(receipt.stdout, /\| `9999999` \| manual tweak \| No \|/);
  assert.ok(receipt.stdout.includes(`**[Replay Agent Run](${live})**`));
  await writeFile(file, stored.replace('Receipt run', 'Receipt ruN'));
  await assert.rejects(invoke(repo, 'pr-comment', file), { code: 1 });
});

await test('publish reads an Aider history and a Gemini session, and refuses a file that is neither', async t => {
  const { repo } = await setup(t);
  const fixture = name => fileURLToPath(new URL(`../../core/tests/fixtures/${name}`, import.meta.url));
  const history = join(repo, '.aider.chat.history.md'), out = join(repo, 'aider.json');
  await writeFile(history, (await import('../../core/tests/fixtures/session-aider.mjs')).default);
  const aider = await invoke(repo, 'publish', history, '--dry-run', '--out', out);
  assert.match(aider.stdout, /1 sessions · \d+ steps/);
  const bundle = JSON.parse(await readFile(out, 'utf8'));
  assert.deepEqual([bundle.sessions[0].agent, bundle.sessions[0].timeSource, bundle.sessions[0].cliVersion], ['aider', 'local-clock', '0.86.0']);
  assert.ok(bundle.sessions[0].unreportedUsage.includes('cacheReadTokens'));
  assert.equal(bundle.steps.find(s => s.prompt).prompt, 'Add bounded retries\nLeave the timeout alone.');
  await invoke(repo, 'verify', out);
  const gemini = join(repo, 'gemini-out.json');
  await invoke(repo, 'publish', fixture('session-gemini.json'), '--dry-run', '--out', gemini);
  assert.equal(JSON.parse(await readFile(gemini, 'utf8')).sessions[0].agent, 'gemini');
  const notes = join(repo, 'notes.txt');
  await writeFile(notes, 'just some notes\n');
  await assert.rejects(invoke(repo, 'publish', notes, '--dry-run'), error => /notes\.txt is not a session this build can read/.test(error.stderr) && !/at .*\.js/.test(error.stderr));
});

await test('a clip checkpoint travels with its poster, prompts are replaced in order, and a reviewed account name can stay', async t => {
  const { repo, code, claude, sha } = await setup(t);
  const out = join(repo, 'film.json'), still = await sha256(await readFile(png)), clip = await sha256(await readFile(mp4));
  await assert.rejects(invoke(repo, 'checkpoint', 'Cut', '--video', mp4), error => error.code === 1 && /needs --image/.test(error.stderr));
  await assert.rejects(invoke(repo, 'checkpoint', 'Cut', '--image', png, '--video', png), { code: 1 });
  await invoke(repo, 'checkpoint', 'First cut', '--image', png, '--video', mp4);
  const publish = (...extra) => invoke(repo, 'publish', claude, code, '--title', 'Film', '--dry-run', '--out', out, ...extra);
  await assert.rejects(publish('--public-prompt', 'One', '--public-prompt', 'Two', '--public-prompt', 'Three'), error => error.code === 1 && /Only 2 prompts/.test(error.stderr));
  assert.match((await publish('--public-prompt', 'First public', '--public-prompt', 'Second public')).stdout, /2 assets/);
  const b = JSON.parse(await readFile(out, 'utf8'));
  assert.deepEqual(b.steps.filter(s => s.prompt).map(s => [s.prompt, s.promptEdited]), [['First public', true], ['Second public', true]]);
  assert.deepEqual([b.steps.at(-1).checkpoint.asset, b.steps.at(-1).checkpoint.video], [still, clip]);
  assert.deepEqual(b.assets.find(a => a.sha256 === clip), { sha256: clip, mediaType: 'video/mp4', bytes: (await readFile(mp4)).length, width: 64, height: 36, durationMs: 1000 });
  assert.equal(b.assets.find(a => a.sha256 === still).durationMs, undefined);
  assert.match((await invoke(repo, 'verify', out)).stdout, /Verified/);

  const plain = join(repo, 'plain.json'), filled = join(repo, 'filled.json');
  await rm(join(repo, '.rungist'), { recursive: true, force: true });
  await invoke(repo, 'publish', code, '--title', 'Plain', '--dry-run', '--out', plain);
  await assert.rejects(invoke(repo, 'backfill', '--repo', repo, '--bundle', plain, '--videos', `${sha}:${mp4}`, '--out', filled), error => error.code === 1 && /already has a screenshot/.test(error.stderr));
  await invoke(repo, 'backfill', '--repo', repo, '--bundle', plain, '--screenshots', `${sha}:${png}`, '--videos', `${sha}:${mp4}`, '--out', filled);
  const f = JSON.parse(await readFile(filled, 'utf8')), cut = f.steps.find(s => s.commit?.sha === sha).checkpoint;
  assert.deepEqual([cut.capturedBy, cut.asset, cut.video], ['backfill', still, clip]);
  assert.deepEqual(f.assets.map(a => a.mediaType).sort(), ['image/png', 'video/mp4']);
  assert.match(f.steps.find(s => s.commit?.sha === sha).changes.files[0].diff, /-before\n\+after/);
  await invoke(repo, 'verify', filled);
  await invoke(repo, 'backfill', '--repo', repo, '--bundle', plain, '--screenshots', `${sha}:${png}`, '--redact-literal', 'after', '--out', filled);
  assert.match(JSON.parse(await readFile(filled, 'utf8')).steps.find(s => s.commit?.sha === sha).changes.files[0].diff, /-before\n\+\[REDACTED\]/);

  const name = userInfo().username, said = join(repo, 'said.jsonl'), kept = join(repo, 'kept.json');
  const row = (n, type, payload) => ({ timestamp: `2025-12-01T12:01:0${n}Z`, type, payload });
  await jsonl(said, [row(0, 'session_meta', { cwd: repo, provider: 'fireworks' }), row(1, 'turn_context', { model: 'nexus-auto' }), row(2, 'response_item', { type: 'message', role: 'user', content: `Please ${name} the frame` })]);
  await invoke(repo, 'publish', said, '--title', 'Said', '--dry-run', '--out', kept);
  assert.equal(JSON.parse(await readFile(kept, 'utf8')).steps[0].prompt, 'Please [REDACTED] the frame');
  await invoke(repo, 'publish', said, '--title', 'Said', '--dry-run', '--out', kept, '--keep-literal', name);
  assert.equal(JSON.parse(await readFile(kept, 'utf8')).steps[0].prompt, `Please ${name} the frame`);
  await invoke(repo, 'publish', said, '--title', 'Said', '--dry-run', '--out', kept, '--keep-literal', name, '--redact-literal', name);
  assert.equal(JSON.parse(await readFile(kept, 'utf8')).steps[0].prompt, 'Please [REDACTED] the frame');
});

await test('backfill drops a replaced clip from the bundle unless another step still plays it, so the old cut is never uploaded', async t => {
  const { repo, code, sha } = await setup(t);
  await writeFile(join(repo, 'app.txt'), 'recut\n'); git(repo, 'commit', '-qam', 'recut the scene');
  const second = git(repo, 'rev-parse', 'HEAD');
  const still = await sha256(await readFile(png)), old = await sha256(await readFile(mp4)), recut = await sha256(await readFile(blue));
  const plain = join(repo, 'plain.json'), shared = join(repo, 'shared.json'), half = join(repo, 'half.json'), done = join(repo, 'done.json');
  const read = async path => { const b = JSON.parse(await readFile(path, 'utf8')); return { assets: b.assets.map(a => a.sha256).sort(), cuts: b.steps.filter(s => s.checkpoint).map(s => [s.commit.sha, s.checkpoint.asset, s.checkpoint.video]) }; };
  const backfill = (from, to, ...flags) => invoke(repo, 'backfill', '--repo', repo, '--bundle', from, '--out', to, ...flags);
  await invoke(repo, 'publish', code, '--title', 'Recut', '--dry-run', '--out', plain);
  await backfill(plain, shared, '--screenshots', `${sha}:${png},${second}:${png}`, '--videos', `${sha}:${mp4},${second}:${mp4}`);
  assert.deepEqual(await read(shared), { assets: [still, old].sort(), cuts: [[sha, still, old], [second, still, old]] });

  await backfill(shared, half, '--videos', `${sha}:${blue}`);
  assert.deepEqual(await read(half), { assets: [still, old, recut].sort(), cuts: [[sha, still, recut], [second, still, old]] });
  await backfill(half, done, '--videos', `${second}:${blue}`);
  assert.deepEqual(await read(done), { assets: [still, recut].sort(), cuts: [[sha, still, recut], [second, still, recut]] });
  assert.match((await invoke(repo, 'verify', done)).stdout, /Verified/);

  const fixture = join(repo, 'fixture'), { origin, objects } = await worker(t);
  await mkdir(join(fixture, 'media'), { recursive: true });
  await copyFile(done, join(fixture, 'bundle.json'));
  for (const [name, path] of [['poster.png', png], ['first-cut.mp4', mp4], ['recut.mp4', blue]]) await copyFile(path, join(fixture, 'media', name));
  const seeded = await run(process.execPath, [seed, '--endpoint', origin, '--fixture', fixture]);
  assert.match(seeded.stdout, /2 media files/); assert.doesNotMatch(seeded.stdout, /first-cut/);
  assert.deepEqual([...objects.keys()].filter(key => key.startsWith('assets/')).sort(), [still, recut].sort().map(hash => `assets/${hash}`));
  const url = seeded.stdout.match(/^http:\/\/127\.0\.0\.1:\d+\/t\/[a-z0-9-]+$/m)[0];
  assert.deepEqual(await Promise.all([recut, old].map(async hash => (await fetch(`${url}/media/${hash}`)).status)), [200, 404]);
  assert.match((await invoke(repo, 'verify', url)).stdout, /^Verified \d+ steps\nrootHash: [a-f0-9]{64}\n$/);
});

await test('verify and pr-comment recompute a published run whose checkpoints are clips, and catch a clip that was swapped', async t => {
  const { repo } = await setup(t), { origin, objects } = await worker(t);
  const seeded = await run(process.execPath, [seed, '--endpoint', origin]);
  assert.match(seeded.stdout, /6 steps · 6 media files/);
  const url = seeded.stdout.match(/^http:\/\/127\.0\.0\.1:\d+\/t\/[a-z0-9-]+$/m)[0];
  const verified = await invoke(repo, 'verify', url);
  assert.match(verified.stdout, /^Verified 6 steps\nrootHash: [a-f0-9]{64}\n$/);
  assert.match((await invoke(repo, 'verify', `${url}.json`)).stdout, /^Verified 6 steps\n/);
  const receipt = await invoke(repo, 'pr-comment', url);
  assert.ok(receipt.stdout.startsWith('<!-- rungist-receipt -->\n### HowICooked receipt · Unaltered\n'));
  assert.ok(receipt.stdout.includes(`**[Replay Agent Run](${url})**`));
  assert.match(receipt.stdout, /and the root matches the link/);

  const film = [...objects.entries()].find(([, object]) => object.httpMetadata.contentType === 'video/mp4');
  objects.set(film[0], { ...film[1], bytes: film[1].bytes.map((byte, i) => i === film[1].bytes.length - 1 ? byte ^ 1 : byte) });
  for (const command of ['verify', 'pr-comment']) await assert.rejects(invoke(repo, command, url), { code: 1, stdout: '', stderr: /Remote bundle verification failed: INVALID_ASSET/ });
});

await test('the package installs the same command as howicooked and rungist, and publish runs under both names', async t => {
  const { repo, code } = await setup(t);
  const { bin: names } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(names, { rungist: './dist/bin.js', howicooked: './dist/bin.js' });
  const bundles = [];
  for (const name of Object.keys(names)) {
    const link = join(repo, '..', name), out = join(repo, '..', `${name}.json`);
    await symlink(bin, link);
    const result = await run(process.execPath, [link, 'publish', code, '--title', 'Same command', '--dry-run', '--out', out], { cwd: repo });
    assert.match(result.stdout, /Dry run/);
    bundles.push(await readFile(out, 'utf8'));
  }
  assert.equal(bundles[0], bundles[1]);
  assert.match((await run(process.execPath, [join(repo, '..', 'howicooked'), '--help'])).stdout, /^Usage: howicooked </);
});

await test('the two first-run lines the site prints install and publish in a shell that has never had ~/.local/bin on PATH', async t => {
  const { repo, code } = await setup(t), { origin } = await worker(t);
  const home = join(repo, '..', 'home'), tools = join(repo, '..', 'tools'), sessions = join(home, '.codex', 'sessions', '2025', '12', '01');
  await mkdir(sessions, { recursive: true }); await mkdir(tools);
  await copyFile(code, join(sessions, 'rollout-first-run.jsonl'));
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  // WHY: the installer clones and builds from GitHub; here clone lays down this build so the test needs no network.
  await writeFile(join(tools, 'git'), `#!/bin/sh
if [ "$1" != clone ]; then exec "${realGit}" "$@"; fi
for dest; do :; done
mkdir -p "$dest/packages/cli/dist"
printf '%s\n' '#!/usr/bin/env node' 'import ${JSON.stringify(new URL('../dist/bin.js', import.meta.url).href)};' > "$dest/packages/cli/dist/bin.js"
`);
  await writeFile(join(tools, 'npm'), '#!/bin/sh\nexit 0\n');
  await chmod(join(tools, 'git'), 0o755); await chmod(join(tools, 'npm'), 0o755);
  await symlink(process.execPath, join(tools, 'node'));
  const fresh = { cwd: repo, env: { HOME: home, PATH: `${tools}:/usr/bin:/bin` } };
  assert.ok(!fresh.env.PATH.includes('.local/bin'));
  const lines = [installCommand(origin), publishCommand(origin)];
  assert.equal(lines[1], `"$HOME/.local/bin/howicooked" publish --endpoint ${origin}`);

  const pasted = await run('/bin/sh', ['-c', lines.join('\n')], fresh);
  assert.match(pasted.stdout, new RegExp(`Installed github:markmdev/rungist as ${home}/\\.local/bin/howicooked`));
  const url = pasted.stdout.match(new RegExp(`^${origin}/t/[a-z0-9-]+$`, 'm'))?.[0];
  assert.ok(url, pasted.stdout);
  const published = await fetch(`${url}.json`);
  assert.equal(published.status, 200);
  assert.equal((await published.json()).steps.length > 0, true);
  assert.match((await run('/bin/sh', ['-c', '"$HOME/.local/bin/howicooked" --help'], fresh)).stdout, /^Usage: howicooked </);
  await assert.rejects(run('/bin/sh', ['-c', `howicooked publish --endpoint ${origin}`], fresh), { code: 127 });
});
