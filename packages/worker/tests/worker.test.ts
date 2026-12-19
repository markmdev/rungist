import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import initSqlJs from 'sql.js';
import { canonicalJson, computeStepHashes, detectImageMeta, MAX_BUNDLE_BYTES, MAX_GLOBAL_R2_BYTES, newReport, newStep, sha256, UNTRUSTED_HEADER, zeroUsage } from '@rungist/core';
import type { Asset, RunGistBundle } from '@rungist/core';
import { handleRequest } from '@rungist/worker';
import type { Env } from '@rungist/worker';
import type { BindParams, Statement as SqlStatement } from 'sql.js';

const SQL = await initSqlJs();
const migration = await readFile(new URL('../../migrations/0001_init.sql', import.meta.url), 'utf8');
const boardsMigration = await readFile(new URL('../../migrations/0003_boards.sql', import.meta.url), 'utf8');
const html = '<!doctype html>\n<html lang="en">\n<head>\n<title>RunGist</title>\n<!-- RUNGIST_METADATA -->\n</head>\n<body>\n<noscript><!-- RUNGIST_TRACE_LINKS --></noscript>\n</body>\n</html>\n';
const png = await readFile(new URL('../../../core/tests/fixtures/tiny.png', import.meta.url));
const jpg = await readFile(new URL('../../../core/tests/fixtures/tiny.jpeg', import.meta.url));
const at = '2025-12-16T01:00:00.000Z';
const origin = 'https://rungist.example.test';
type D1 = Env['DB'];
type Metadata = NonNullable<Awaited<ReturnType<Env['BUCKET']['head']>>>;
type Call = (path: string, options?: RequestInit) => Promise<Response>;
const init = (t: TestContext) => {
  const db = new SQL.Database(); t.after(() => db.close()); db.run(migration); db.run(boardsMigration); db.run('PRAGMA foreign_keys = ON');
  const objects = new Map<string, Metadata & { bytes: Uint8Array<ArrayBuffer> }>(), writes: string[] = [];
  const readAll = new WeakMap<ReturnType<D1['prepare']>, () => { results: unknown[] }>();
  function prepare(sql: string, params: BindParams = []): ReturnType<D1['prepare']> {
    const statement = <T>(callback: (stmt: SqlStatement) => T): T => {
      if (/^\s*(?:INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql);
      const stmt = db.prepare(sql);
      try { stmt.bind(params); return callback(stmt); } finally { stmt.free(); }
    };
    const all = <T>() => statement(s => { const results: T[] = []; while (s.step()) results.push(s.getAsObject() as T); return { results }; });
    const prepared: ReturnType<D1['prepare']> = {
      bind(...args) { return prepare(sql, args); },
      async first<T>() { return statement(s => s.step() ? s.getAsObject() as T : null); },
      async all<T>() { return all<T>(); },
      async run() { return statement(s => { s.step(); return { success: true }; }); },
    };
    readAll.set(prepared, all);
    return prepared;
  }
  const env: Env & { ADMIN_TOKEN: string } = {
    ADMIN_TOKEN: 'admin_test', IP_HASH_SALT: 'per-deployment test salt', DB: { prepare, async batch<T>(statements: ReturnType<D1['prepare']>[]) {
      db.run('BEGIN');
      try {
        const results = statements.map(stmt => ({ success: true, results: readAll.get(stmt)!().results as T[] }));
        db.run('COMMIT');
        return results;
      } catch (error) { db.run('ROLLBACK'); throw error; }
    } },
    BUCKET: {
      async head(key) { return objects.get(key) ?? null; },
      async get(key) {
        const obj = objects.get(key);
        if (!obj) return null;
        const res = new Response(obj.bytes);
        return { ...obj, body: res.body!, text: () => res.text() };
      },
      async put(key, contents, options) {
        if (objects.has(key) && options.onlyIf.get('If-None-Match') === '*') return null;
        const bytes = typeof contents === 'string' ? new TextEncoder().encode(contents) : new Uint8Array(contents);
        const obj = { bytes, size: bytes.length, httpMetadata: options.httpMetadata, ...(options.customMetadata ? { customMetadata: options.customMetadata } : {}) };
        objects.set(key, obj);
        return obj;
      },
      async delete(key) { objects.delete(key); },
      async list() { return { objects: [...objects.keys()] }; },
    },
    ASSETS: { async fetch(req) { return new URL(req.url).pathname === '/index.html' ? new Response(html) : new Response(null, { status: 404 }); } },
  };
  function call(path: string, options: RequestInit = {}) { return handleRequest(new Request(origin + path, options), env); }
  return { env, call, objects, db, writes, async usage() { return (await prepare('SELECT total_bytes FROM storage_usage WHERE id = 1').first<{ total_bytes: number }>())!.total_bytes; } };
};

async function bundle(extra: Partial<RunGistBundle> = {}, asset?: Asset): Promise<RunGistBundle> {
  const first = newStep(at, 'prompt', 'Build it');
  const steps: RunGistBundle['steps'] = asset ? [first, { ...newStep(at, 'checkpoint', 'Done'), index: 1, checkpoint: { capturedBy: 'agent', asset: asset.sha256 } }] : [first];
  return { schemaVersion: 'rungist.v1', title: 'Build demo', summary: 'A sample', sessions: [{ agent: 'codex', requestedModel: 'nexus-auto', provider: 'fireworks', startedAt: at, endedAt: at, usage: zeroUsage(), rawSha256: 'a'.repeat(64) }], steps, assets: asset ? [asset] : [], redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(steps) }, ...extra };
}
const post = (call: Call, b: unknown, headers?: HeadersInit) => call('/api/traces', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), ...(headers ? { headers } : {}) });
const put = (call: Call, hash: string, bytes: BodyInit) => call(`/api/assets/${hash}`, { method: 'PUT', headers: { 'Content-Type': 'image/svg+xml' }, body: bytes });

await test('asset magic bytes, hash check, idempotency, canonical HTTP headers and quota', async t => {
  const { call, usage, db } = init(t);
  const hash = await sha256(png);
  assert.equal((await put(call, '0'.repeat(64), png)).status, 400);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  assert.equal((await put(call, await sha256(svg), svg)).status, 415);
  const bad = Buffer.concat([png, Buffer.from('<html>not an image</html>')]);
  assert.equal((await put(call, await sha256(bad), bad)).status, 415);
  assert.equal(await usage(), 0);
  const res = await put(call, hash, png);
  assert.equal(res.status, 201); assert.deepEqual(await res.json(), { ...detectImageMeta(png)!, sha256: hash, bytes: png.length });
  assert.equal((await put(call, hash, png)).status, 204);
  assert.equal(await usage(), png.length);
  const asset = await call(`/a/${hash}`);
  assert.equal(asset.headers.get('Content-Type'), 'image/png');
  assert.equal(asset.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(asset.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), png);
  db.run('UPDATE storage_usage SET total_bytes = ? WHERE id = 1', [MAX_GLOBAL_R2_BYTES]);
  assert.equal((await put(call, await sha256(jpg), jpg)).status, 507);
});

await test('aggregate R2 limit is enforced atomically across concurrent requests', async t => {
  const { call, usage, db } = init(t);
  const budget = Math.max(png.length, jpg.length), start = MAX_GLOBAL_R2_BYTES - budget;
  db.run('UPDATE storage_usage SET total_bytes = ? WHERE id = 1', [start]);
  const [a, b] = await Promise.all([sha256(png), sha256(jpg)]);
  const replies = await Promise.all([put(call, a, png), put(call, b, jpg)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [201, 507]);
  assert.equal(await usage(), start + (replies[0].status === 201 ? png.length : jpg.length));
});

await test('trace publication, public exact bytes, Markdown warning, escaped OG and noindex', async t => {
  const { call, writes, env } = init(t);
  const meta = { ...detectImageMeta(png)!, sha256: await sha256(png), bytes: png.length };
  const b = await bundle({ title: '<script>demo & "quoted"</script>', summary: '\"><img src=x> $&' }, meta);
  assert.equal((await post(call, b)).status, 422);
  await put(call, meta.sha256, png);
  assert.equal((await post(call, { ...b, assets: [{ ...meta, height: 1 }] })).status, 422);
  const published = await post(call, b);
  assert.equal(published.status, 201);
  const p = await published.json();
  assert.equal(p.url, `${origin}/t/${p.id}`);
  assert.equal((await post(call, b, { 'X-Admin-Token': env.ADMIN_TOKEN })).status, 409);
  assert.equal(p.rootHash, await sha256(canonicalJson(b)));
  assert.equal(p.id.slice(-16), p.rootHash.slice(0, 16));
  const snapshot = writes.length;
  const response = await call(`/t/${p.id}.json`);
  assert.equal(response.headers.get('Content-Type'), 'application/json');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const stored = await response.text(); assert.equal(stored, canonicalJson(b)); assert.equal(await sha256(stored), p.rootHash);
  const md = await call(`/t/${p.id}.md`);
  assert.equal(md.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  assert.ok((await md.text()).startsWith(UNTRUSTED_HEADER));
  const page = await call(`/t/${p.id}`);
  assert.match(page.headers.get('Content-Security-Policy') ?? '', /default-src 'none'.*frame-ancestors 'none'/);
  const markup = await page.text();
  assert.match(markup, /<title>&lt;script&gt;demo &amp; &quot;quoted&quot;&lt;\/script&gt;<\/title>/);
  assert.match(markup, /og:description" content="&quot;&gt;&lt;img src=x&gt; \$&amp;"/);
  assert.ok(markup.includes(`property="og:image" content="${origin}/a/${meta.sha256}"`));
  assert.match(markup, /name="robots" content="noindex"/); assert.doesNotMatch(markup, /<(?:script|img)[\s>]/);
  assert.deepEqual(await (await call('/api/traces')).json(), { traces: [] });
  assert.equal(writes.length, snapshot);
  const featured = await post(call, await bundle({ title: 'Listed' }), { 'X-Admin-Token': env.ADMIN_TOKEN });
  const listed = await featured.json();
  assert.equal(featured.status, 201);
  const cards = await (await call('/api/traces')).json();
  assert.deepEqual(cards.traces.map((r: { id: string }) => r.id), [listed.id]);
  assert.ok(!Object.hasOwn(cards.traces[0], 'manage_token_hash'));
  assert.doesNotMatch(await (await call(`/t/${listed.id}`)).text(), /noindex/);
});

await test('secret detection never echoes values, including escaped JSON; oversized bodies are rejected', async t => {
  const { call, writes } = init(t);
  const secret = 'sk-placeholderfake123456';
  const b = await bundle({ summary: secret });
  for (const text of [JSON.stringify(b), JSON.stringify(b).replace('sk-', '\\u0073k-')]) {
    const res = await post(call, text);
    assert.equal(res.status, 422);
    const body = await res.text(); assert.equal(body, '{"error":"SECRET_DETECTED"}'); assert.ok(!body.includes(secret));
  }
  const before = writes.length;
  assert.equal((await post(call, '{}', { 'Content-Length': String(MAX_BUNDLE_BYTES + 1) })).status, 413);
  assert.equal(writes.length, before);
  assert.equal((await post(call, ' '.repeat(MAX_BUNDLE_BYTES + 1))).status, 413);
  assert.equal((await post(call, '{')).status, 400);
  assert.equal((await post(call, { ...await bundle(), dataUrl: 'omitted' })).status, 422);
});

await test('trace asset migration works for clean installs and existing databases', async t => {
  const { db } = init(t);
  assert.ok(db.exec('SELECT name FROM sqlite_master WHERE name = \'trace_assets\'').length);
  const upgrade = await readFile(new URL('../../migrations/0002_trace_assets.sql', import.meta.url), 'utf8');
  db.run(upgrade);
  db.run('DROP TABLE trace_assets');
  db.run(upgrade);
  db.run("INSERT INTO trace_assets VALUES ('trace', 'asset')");
  assert.throws(() => db.run("INSERT INTO trace_assets VALUES ('trace', 'asset')"), /UNIQUE/);
});

await test('delete authenticates, purges rows and objects, preserves shared assets and allows republish', async t => {
  const { call, env, db, objects, usage } = init(t);
  const shared = { ...detectImageMeta(png)!, sha256: await sha256(png), bytes: png.length };
  const unique = { ...detectImageMeta(jpg)!, sha256: await sha256(jpg), bytes: jpg.length };
  await put(call, shared.sha256, png);
  await put(call, unique.sha256, jpg);
  const b = await bundle({ assets: [shared, unique] }, shared), other = await bundle({ title: 'Other trace' }, shared);
  const p = await (await post(call, b)).json(), q = await (await post(call, other)).json();
  const stored = db.exec('SELECT manage_token_hash FROM traces WHERE id = ?', [p.id])[0].values[0][0];
  assert.equal(stored, await sha256(p.manageToken));
  assert.notEqual(stored, p.manageToken);
  const refs = (id: string) => db.exec('SELECT asset_sha256 FROM trace_assets WHERE trace_id = ? ORDER BY asset_sha256', [id])[0]?.values.flat() ?? [];
  assert.deepEqual(refs(p.id), [shared.sha256, unique.sha256].sort());
  assert.deepEqual(refs(q.id), [shared.sha256]);
  const del = (id: string, headers: HeadersInit) => call(`/api/traces/${id}`, { method: 'DELETE', headers });
  assert.equal((await del(p.id, { Authorization: 'Bearer incorrect_token000' })).status, 403);
  assert.equal((await call(`/t/${p.id}.json`)).status, 200);
  assert.equal((await del(p.id, { Authorization: `Bearer ${p.manageToken}` })).status, 204);
  assert.equal((await del(p.id, { 'X-Admin-Token': env.ADMIN_TOKEN })).status, 404);
  assert.deepEqual(db.exec('SELECT title, summary, sessions_json FROM traces WHERE id = ?', [p.id]), []);
  assert.deepEqual(refs(p.id), []);
  for (const suffix of ['', '/', '.json', '.md']) assert.equal((await call(`/t/${p.id}${suffix}`)).status, 404);
  const gone = await call(`/t/${p.id}`), cut = await call('/t/copied-short');
  for (const res of [gone, cut]) { assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/); assert.equal(res.headers.get('X-Robots-Tag'), 'noindex'); assert.match(res.headers.get('Content-Security-Policy') ?? '', /script-src 'self'/); }
  assert.equal(cut.status, 404); assert.deepEqual(await (await call(`/t/${p.id}.json`)).json(), { error: 'NOT_FOUND' });
  assert.equal(objects.has(`traces/${p.id}.json`), false);
  assert.equal(await usage(), shared.bytes + objects.get(`traces/${q.id}.json`)!.size);
  assert.equal((await call(`/a/${shared.sha256}`)).status, 200);
  assert.equal((await call(`/a/${unique.sha256}`)).status, 404);
  assert.equal((await del(q.id, { 'X-Admin-Token': env.ADMIN_TOKEN })).status, 204);
  assert.equal((await call(`/a/${shared.sha256}`)).status, 404);
  assert.equal(await usage(), 0);
  assert.equal(objects.size, 0);
  await put(call, shared.sha256, png);
  await put(call, unique.sha256, jpg);
  const republished = await post(call, b);
  assert.equal(republished.status, 201);
  assert.equal((await republished.json()).id, p.id);
});

await test('trailing slash serves the trace SPA with escaped Twitter and latest checkpoint OG metadata', async t => {
  const { call, db } = init(t);
  const first = { ...detectImageMeta(png)!, sha256: await sha256(png), bytes: png.length };
  const latest = { ...detectImageMeta(jpg)!, sha256: await sha256(jpg), bytes: jpg.length };
  await put(call, first.sha256, png);
  await put(call, latest.sha256, jpg);
  const b = await bundle({ title: 'First & last', summary: '<demo>', assets: [first, latest] }, first);
  b.steps.push({ ...newStep(at, 'checkpoint', 'Latest shot'), index: 2, checkpoint: { capturedBy: 'agent', asset: latest.sha256 } });
  b.steps.push({ ...newStep(at, 'checkpoint', 'Without shot'), index: 3, checkpoint: { capturedBy: 'agent' } });
  b.provenance.stepHashes = await computeStepHashes(b.steps);
  const res = await post(call, b);
  assert.equal(res.status, 201);
  const { id } = await res.json();
  assert.equal(db.exec('SELECT primary_asset FROM traces')[0].values[0][0], latest.sha256);
  const page = await call(`/t/${id}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Type') ?? '', /^text\/html/);
  const markup = await page.text(), image = `${origin}/a/${latest.sha256}`;
  for (const tag of [
    `<meta property="og:image" content="${image}">`, '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="First &amp; last">', '<meta name="twitter:description" content="&lt;demo&gt;">',
    `<meta name="twitter:image" content="${image}">`,
  ]) assert.ok(markup.includes(tag), tag);
  assert.ok(!markup.includes(first.sha256));
});

await test('rate limiting returns 429 before validation; health and installer routes are available', async t => {
  t.mock.method(Date, 'now', () => 1_750_000_030_000);
  const { call, db, writes } = init(t);
  assert.deepEqual(await (await call('/api/health')).json(), { ok: true });
  const installer = await call('/install.sh');
  assert.equal(installer.status, 200);
  const script = await installer.text(); assert.ok(script.startsWith('#!/bin/sh\n')); assert.match(script, /github:markmdev\/rungist/);
  assert.equal(spawnSync('sh', ['-n'], { input: script }).status, 0);
  assert.equal(writes.length, 0);
  const headers = { 'CF-Connecting-IP': '192.0.2.10' };
  for (let i = 0; i < 10; i++) assert.equal((await post(call, '{}', headers)).status, 422);
  const limited = await post(call, '{}', headers);
  assert.equal(limited.status, 429); assert.match(limited.headers.get('Retry-After') ?? '', /^\d+$/);
  assert.equal(db.exec('SELECT count FROM rate_limits')[0].values[0][0], 10);
  assert.equal((await post(call, await bundle(), { 'CF-Connecting-IP': '192.0.2.11' })).status, 201);
});

await test('publication cannot register a screenshot being purged after its R2 metadata was read', async t => {
  const { call, env, db, usage } = init(t);
  const image = { ...detectImageMeta(png)!, sha256: await sha256(png), bytes: png.length };
  await put(call, image.sha256, png);
  const existing = await (await post(call, await bundle({}, image))).json();
  const racing = await bundle({ title: 'Racing publication' }, image);
  const head = env.BUCKET.head.bind(env.BUCKET);
  t.mock.method(env.BUCKET, 'head', async (key: string) => {
    const stored = await head(key);
    if (key === `assets/${image.sha256}`) {
      const deletion = await call(`/api/traces/${existing.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${existing.manageToken}` } });
      assert.equal(deletion.status, 204);
    }
    return stored;
  });
  const res = await post(call, racing);
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'ASSET_MISSING' });
  assert.deepEqual(db.exec('SELECT id FROM traces'), []);
  assert.deepEqual(db.exec('SELECT trace_id FROM trace_assets'), []);
  assert.equal(await usage(), 0);
});

const boardKey = /^rgb_[a-f0-9]{64}$/;
let network = 0;
const makeBoard = async (call: Call, body: unknown, headers: HeadersInit = { 'CF-Connecting-IP': `198.51.100.${network++ % 250}` }) => call('/api/boards', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
const nexusRun = (title: string) => bundle({ title, sessions: [{ agent: 'codex', requestedModel: 'nexus/auto', provider: 'fireworks-ai', startedAt: at, endedAt: at, rawSha256: 'b'.repeat(64),
  usage: { calls: 3, freshInputTokens: 100, cacheReadTokens: 900, outputTokens: 40, reasoningTokens: 0 } }],
  redaction: { ...newReport(), withheldOutputs: 2, replaced: [{ rule: 'api-token', count: 3 }, { rule: 'email-address', count: 1 }, { rule: 'workspace-path', count: 5 }] } });

await test('board creation validates input, stores only the key hash and never lists it', async t => {
  const { call, db } = init(t);
  for (const body of [{}, { name: ' ' }, { name: 'x'.repeat(81) }, { name: 'Ok', description: 'y'.repeat(281) }, { name: 'Ok', extra: true }, { name: 'Line\nbreak' }, []]) assert.equal((await makeBoard(call, body)).status, 422);
  for (const slug of ['ab', 'Has-Caps', 'trailing-', 'a'.repeat(49), 7]) assert.deepEqual(await (await makeBoard(call, { name: 'Ok', slug })).json(), { error: 'INVALID_SLUG' });
  const leaked = await makeBoard(call, { name: 'Team', description: 'key sk-placeholderfake123456' });
  assert.equal(leaked.status, 422); assert.equal(await leaked.text(), '{"error":"SECRET_DETECTED"}');
  assert.equal((await makeBoard(call, '{')).status, 400);
  assert.equal((await makeBoard(call, ' '.repeat(5000))).status, 413);
  assert.deepEqual(db.exec('SELECT slug FROM boards'), []);

  const made = await makeBoard(call, { name: '  Platform   Team <b> ', description: 'Agent PRs for "review" & audit', ownerLabel: 'Acme', slug: 'platform-team' }, { 'CF-Connecting-IP': '192.0.2.20' });
  assert.equal(made.status, 201);
  const board = await made.json();
  assert.deepEqual(Object.keys(board).sort(), ['publishToken', 'slug', 'url']);
  assert.equal(board.url, `${origin}/b/platform-team`); assert.match(board.publishToken, boardKey);
  const [name, hash] = db.exec('SELECT name, publish_token_hash FROM boards')[0].values[0];
  assert.equal(name, 'Platform Team <b>'); assert.equal(hash, await sha256(board.publishToken));
  assert.equal((await makeBoard(call, { name: 'Other', slug: 'platform-team' }, { 'CF-Connecting-IP': '192.0.2.21' })).status, 409);
  const derived = await (await makeBoard(call, { name: 'Platform Team' }, { 'CF-Connecting-IP': '192.0.2.21' })).json();
  assert.match(derived.slug, /^platform-team-[a-f0-9]{6}$/);
  const emoji = await (await makeBoard(call, { name: '🚀' }, { 'CF-Connecting-IP': '192.0.2.21' })).json();
  assert.match(emoji.slug, /^board-[a-f0-9]{6}$/);

  const listed = await call('/api/boards');
  const text = await listed.text();
  assert.ok(!text.includes(board.publishToken) && !text.includes(String(hash)) && !text.includes('publish_token_hash'));
  const row = JSON.parse(text).boards.find((b: { slug: string }) => b.slug === 'platform-team');
  assert.deepEqual({ ...row, created_at: '', active_at: '' }, { slug: 'platform-team', name: 'Platform Team <b>', description: 'Agent PRs for "review" & audit', owner_label: 'Acme', created_at: '', active_at: '',
    run_count: 0, step_count: 0, commit_count: 0, secrets_scrubbed: 0, values_scrubbed: 0, outputs_withheld: 0, nexus_fresh_input_tokens: 0, nexus_cache_read_tokens: 0, nexus_run_count: 0 });
  assert.equal(row.active_at, row.created_at);
  const page = await call('/b/platform-team');
  const markup = await page.text();
  assert.equal(page.status, 200); assert.equal(page.headers.get('X-Robots-Tag'), 'noindex');
  assert.match(page.headers.get('Content-Security-Policy') ?? '', /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.match(markup, /<title>Platform Team &lt;b&gt; · RunGist proof board<\/title>/);
  assert.match(markup, /og:description" content="Agent PRs for &quot;review&quot; &amp; audit"/);
  assert.equal((await call('/b/no-such-board')).status, 404);
  assert.match((await call('/b/no-such-board')).headers.get('Content-Type') ?? '', /^text\/html/);
  assert.equal((await call('/boards')).status, 200);
  assert.equal((await call('/api/boards/no-such-board')).status, 404);
  assert.equal((await call('/api/boards', { method: 'PUT' })).status, 405);
});

await test('board creation is rate limited per network before validation', async t => {
  t.mock.method(Date, 'now', () => 1_750_000_030_000);
  const { call } = init(t);
  const headers = { 'CF-Connecting-IP': '192.0.2.30' };
  for (let i = 0; i < 6; i++) assert.equal((await makeBoard(call, { name: `Board ${i}` }, headers)).status, 201);
  const limited = await makeBoard(call, '{', headers);
  assert.equal(limited.status, 429); assert.match(limited.headers.get('Retry-After') ?? '', /^\d+$/);
  assert.equal((await makeBoard(call, { name: 'Other network' }, { 'CF-Connecting-IP': '192.0.2.31' })).status, 201);
});

await test('a run publishes straight onto a board with its key, and a wrong key stores nothing', async t => {
  const { call, env, db, objects } = init(t);
  const board = await (await makeBoard(call, { name: 'Launch week', slug: 'launch-week' })).json();
  const other = await (await makeBoard(call, { name: 'Other team', slug: 'other-team' })).json();
  const run = await nexusRun('Nexus run');
  const target = (token: string, slug = 'launch-week') => ({ 'X-Board-Slug': slug, 'X-Board-Token': token });
  for (const [headers, status, error] of [
    [target('rgb_' + '0'.repeat(64)), 403, 'FORBIDDEN'], [target(other.publishToken), 403, 'FORBIDDEN'], [target('not-a-key'), 403, 'FORBIDDEN'],
    [target(board.publishToken, 'missing-board'), 404, 'BOARD_NOT_FOUND'], [target(board.publishToken, 'Bad Slug'), 404, 'BOARD_NOT_FOUND'],
    [{ 'X-Board-Token': board.publishToken }, 400, 'BOARD_SLUG_REQUIRED'], [{ 'X-Board-Slug': 'launch-week' }, 403, 'FORBIDDEN'],
  ] as const) {
    const refused = await post(call, run, headers);
    assert.equal(refused.status, status); assert.deepEqual(await refused.json(), { error });
  }
  assert.deepEqual(db.exec('SELECT id FROM traces'), []); assert.equal(objects.size, 0);

  const published = await post(call, run, target(board.publishToken));
  assert.equal(published.status, 201);
  const p = await published.json();
  assert.deepEqual(p.board, { slug: 'launch-week', url: `${origin}/b/launch-week` });
  const plain = await (await post(call, await bundle({ title: 'Plain run' }))).json();
  assert.equal(plain.board, undefined);
  const byAdmin = await (await post(call, await bundle({ title: 'Admin run' }), { 'X-Board-Slug': 'launch-week', 'X-Admin-Token': env.ADMIN_TOKEN })).json();
  assert.equal(byAdmin.board.slug, 'launch-week');

  const read = await call('/api/boards/launch-week');
  const text = await read.text(), { board: rollup, traces } = JSON.parse(text);
  assert.ok(!text.includes('token_hash') && !text.includes(p.manageToken) && !text.includes(board.publishToken));
  assert.deepEqual(traces.map((row: { id: string }) => row.id).sort(), [p.id, byAdmin.id].sort());
  const row = traces.find((item: { id: string }) => item.id === p.id);
  assert.deepEqual([row.secrets_scrubbed, row.values_scrubbed, row.outputs_withheld, row.nexus_fresh_input_tokens, row.nexus_cache_read_tokens, row.root_hash], [3, 9, 2, 100, 900, p.rootHash]);
  assert.match(row.added_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([rollup.run_count, rollup.step_count, rollup.secrets_scrubbed, rollup.values_scrubbed, rollup.outputs_withheld, rollup.nexus_fresh_input_tokens, rollup.nexus_cache_read_tokens, rollup.nexus_run_count], [2, 2, 3, 9, 2, 100, 900, 1]);
  assert.equal((await (await call('/api/boards/other-team')).json()).traces.length, 0);
  assert.deepEqual((await (await call('/api/traces')).json()).traces.map((item: { id: string }) => item.id), [byAdmin.id]);
  const listed = (await (await call('/api/boards')).json()).boards;
  assert.deepEqual(listed.map((b: { slug: string }) => b.slug), ['launch-week', 'other-team']);
  assert.equal(listed[0].run_count, 2);
});

await test('attach backfills facts for an earlier trace; detach, trace delete and board delete all authenticate and cascade', async t => {
  const { call, env, db } = init(t);
  const board = await (await makeBoard(call, { name: 'Review board', slug: 'review-board' })).json();
  const second = await (await makeBoard(call, { name: 'Second board', slug: 'second-board' })).json();
  const key = { 'X-Board-Token': board.publishToken }, admin = { 'X-Admin-Token': env.ADMIN_TOKEN };
  const earlier = await (await post(call, await nexusRun('Earlier run'))).json(), plain = await (await post(call, await bundle({ title: 'Plain run' }))).json();
  db.run('UPDATE traces SET secrets_scrubbed = NULL, values_scrubbed = NULL, outputs_withheld = NULL, nexus_fresh_input_tokens = NULL, nexus_cache_read_tokens = NULL WHERE id = ?', [earlier.id]);
  const attach = (slug: string, id: unknown, headers: HeadersInit) => call(`/api/boards/${slug}/traces`, { method: 'POST', headers, body: JSON.stringify({ id }) });
  assert.equal((await attach('review-board', earlier.id, {})).status, 403);
  assert.equal((await attach('review-board', earlier.id, { 'X-Board-Token': second.publishToken })).status, 403);
  assert.equal((await attach('review-board', earlier.id, { 'X-Manage-Token': earlier.manageToken })).status, 403);
  assert.equal((await attach('missing-board', earlier.id, key)).status, 404);
  assert.deepEqual(await (await attach('review-board', 'not-an-id', key)).json(), { error: 'INVALID_TRACE_ID' });
  assert.deepEqual(await (await attach('review-board', `gone-${'0'.repeat(16)}`, key)).json(), { error: 'TRACE_NOT_FOUND' });
  assert.deepEqual(db.exec('SELECT trace_id FROM board_traces'), []);
  assert.equal((await attach('review-board', earlier.id, key)).status, 201);
  assert.equal((await attach('review-board', earlier.id, key)).status, 200);
  assert.equal((await attach('review-board', plain.id, admin)).status, 201);
  assert.equal((await attach('second-board', earlier.id, { 'X-Board-Token': second.publishToken })).status, 201);
  assert.deepEqual(db.exec('SELECT secrets_scrubbed, values_scrubbed, outputs_withheld, nexus_fresh_input_tokens, nexus_cache_read_tokens FROM traces WHERE id = ?', [earlier.id])[0].values[0], [3, 9, 2, 100, 900]);
  assert.deepEqual(db.exec('SELECT values_scrubbed, nexus_cache_read_tokens FROM traces WHERE id = ?', [plain.id])[0].values[0], [0, null]);
  const members = async (slug: string) => (await (await call(`/api/boards/${slug}`)).json()).traces.map((row: { id: string }) => row.id).sort();
  assert.deepEqual(await members('review-board'), [earlier.id, plain.id].sort());

  const detach = (slug: string, id: string, headers: HeadersInit) => call(`/api/boards/${slug}/traces/${id}`, { method: 'DELETE', headers });
  assert.equal((await detach('review-board', plain.id, {})).status, 403);
  assert.equal((await detach('review-board', plain.id, { 'X-Board-Token': second.publishToken })).status, 403);
  assert.equal((await detach('review-board', plain.id, { 'X-Manage-Token': earlier.manageToken })).status, 403);
  assert.equal((await detach('missing-board', plain.id, key)).status, 404);
  assert.equal((await detach('review-board', plain.id, { 'X-Manage-Token': plain.manageToken })).status, 204);
  assert.deepEqual(await (await detach('review-board', plain.id, key)).json(), { error: 'NOT_ON_BOARD' });
  assert.equal((await call(`/t/${plain.id}.json`)).status, 200);
  assert.equal((await attach('review-board', plain.id, key)).status, 201);
  assert.equal((await detach('review-board', plain.id, key)).status, 204);
  assert.equal((await attach('review-board', plain.id, key)).status, 201);
  assert.equal((await detach('review-board', plain.id, admin)).status, 204);
  assert.deepEqual(await members('review-board'), [earlier.id]);

  assert.equal((await call(`/api/traces/${earlier.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${earlier.manageToken}` } })).status, 204);
  assert.deepEqual(db.exec('SELECT trace_id FROM board_traces'), []);
  assert.deepEqual(await members('review-board'), []); assert.deepEqual(await members('second-board'), []);
  assert.equal((await (await call('/api/boards/review-board')).json()).board.run_count, 0);

  assert.equal((await attach('second-board', plain.id, { 'X-Board-Token': second.publishToken })).status, 201);
  const drop = (slug: string, headers: HeadersInit) => call(`/api/boards/${slug}`, { method: 'DELETE', headers });
  assert.equal((await drop('second-board', key)).status, 403); assert.equal((await drop('second-board', {})).status, 403);
  assert.equal((await drop('second-board', { 'X-Board-Token': second.publishToken })).status, 204);
  assert.equal((await drop('second-board', { 'X-Board-Token': second.publishToken })).status, 404);
  assert.deepEqual(db.exec('SELECT trace_id FROM board_traces'), []);
  assert.equal((await call(`/t/${plain.id}.json`)).status, 200);
  assert.equal((await drop('review-board', admin)).status, 204);
  assert.deepEqual(db.exec('SELECT slug FROM boards'), []);
});

await test('the boards migration upgrades a database that already holds traces', async t => {
  const db = new SQL.Database(); t.after(() => db.close());
  db.run(migration);
  db.run("INSERT INTO traces (id, root_hash, title, summary, sessions_json, step_count, checkpoint_count, commit_count, fresh_input_tokens, cache_read_tokens, output_tokens, manage_token_hash, received_at) VALUES ('old-0000000000000000', 'h', 'Old', '', '[]', 1, 0, 0, 0, 0, 0, 'm', 'now')");
  db.run(boardsMigration); db.run('PRAGMA foreign_keys = ON');
  assert.deepEqual(db.exec('SELECT title, outputs_withheld, nexus_cache_read_tokens FROM traces')[0].values, [['Old', null, null]]);
  db.run("INSERT INTO boards VALUES ('team', 'Team', '', NULL, 'hash', 'now')");
  db.run("INSERT INTO board_traces VALUES ('team', 'old-0000000000000000', 'now')");
  assert.throws(() => db.run("INSERT INTO board_traces VALUES ('team', 'missing-0000000000000000', 'now')"), /FOREIGN KEY/);
  assert.throws(() => db.run("INSERT INTO board_traces VALUES ('nobody', 'old-0000000000000000', 'now')"), /FOREIGN KEY/);
  db.run("DELETE FROM traces WHERE id = 'old-0000000000000000'");
  assert.deepEqual(db.exec('SELECT * FROM board_traces'), []);
});

await test('the server refuses a record that still holds a private-looking value and names only its category and place', async t => {
  const { call, db } = init(t);
  const clean = await bundle({ title: 'Gate check' });
  const leaky = async (patch: (step: RunGistBundle['steps'][number]) => void) => {
    const b = await bundle({ title: 'Gate check' });
    patch(b.steps[0]);
    b.provenance.stepHashes = await computeStepHashes(b.steps);
    return b;
  };
  const cases: [string, RunGistBundle, string][] = [
    ['email', await leaky(step => { step.messages = ['Ask quiet.person@corp.example about it']; }), '$.steps[0].messages[0]'],
    ['outside-path', await leaky(step => { step.prompt = 'Copy /srv/private/roadmap.md into the repo'; }), '$.steps[0].prompt'],
    ['url-credentials', await leaky(step => { step.tools = [{ name: 'exec', category: 'shell', input: 'curl https://admin:hunter2pass@db.internal/health' }]; }), '$.steps[0].tools[0].input'],
  ];
  for (const [category, b, location] of cases) {
    const refused = await post(call, b), text = await refused.text();
    assert.equal(refused.status, 422, category);
    const body = JSON.parse(text);
    assert.equal(body.error, 'UNSCRUBBED_CONTENT');
    assert.ok(body.findings.some((f: { category: string; location: string }) => f.category === category && f.location === location), `${category} at ${location}`);
    assert.ok(body.findings.every((f: object) => Object.keys(f).sort().join() === 'category,location,severity'));
    assert.doesNotMatch(text, /quiet|corp\.example|roadmap|hunter2/);
  }
  assert.equal(db.exec('SELECT count(*) FROM traces')[0].values[0][0], 0);
  assert.equal((await post(call, clean)).status, 201);
});

await test('a run serves its receipt card and badge, a board serves its card, and the page preview stays the checkpoint PNG', async t => {
  const { call } = init(t);
  const meta = { ...detectImageMeta(png)!, sha256: await sha256(png), bytes: png.length };
  await put(call, meta.sha256, png);
  const run = await bundle({ title: 'Card <run> & "quotes"', sessions: [{ agent: 'codex', requestedModel: 'nexus/auto', provider: 'fireworks-ai', startedAt: at, endedAt: at, rawSha256: 'b'.repeat(64), usage: { calls: 3, freshInputTokens: 100, cacheReadTokens: 900, outputTokens: 20, reasoningTokens: 0 } }] }, meta);
  const published = await (await post(call, run)).json();
  for (const [name, facts] of [['card', ['HOW IT WAS BUILT', '90.0% of input tokens were cache reads on Fireworks Nexus', `sha256:${published.rootHash.slice(0, 16)}`, 'rungist.example.test']], ['badge', ['RunGist verified: 2 steps · 90.0% cached']]] as const) {
    const res = await call(`/t/${published.id}/${name}.svg`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'image/svg+xml; charset=utf-8');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(res.headers.get('Content-Security-Policy')!, /default-src 'none'.*sandbox/);
    const svg = await res.text();
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    for (const fact of facts) assert.ok(svg.includes(fact), fact);
    assert.doesNotMatch(svg, /<script|<run>|onload=/);
    const head = await call(`/t/${published.id}/${name}.svg`, { method: 'HEAD' });
    assert.deepEqual([head.status, head.headers.get('Content-Type'), await head.text()], [200, 'image/svg+xml; charset=utf-8', '']);
    assert.equal((await call(`/t/${published.id}/${name}.svg`, { method: 'POST' })).status, 404);
  }
  assert.equal((await call(`/t/${published.id}/other.svg`)).status, 404);
  assert.equal((await call(`/t/missing-run-0123456789abcdef/card.svg`)).status, 404);
  const page = await (await call(`/t/${published.id}`)).text();
  assert.ok(page.includes(`property="og:image" content="${origin}/a/${meta.sha256}"`));
  assert.doesNotMatch(page, /og:image[^>]*\.svg|twitter:image[^>]*\.svg/);

  const board = await (await makeBoard(call, { name: 'Card board' })).json();
  const empty = await call(`/b/${board.slug}/card.svg`);
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /PROOF BOARD.*EMPTY/s);
  assert.equal((await call(`/api/boards/${board.slug}/traces`, { method: 'POST', body: JSON.stringify({ id: published.id }), headers: { 'X-Board-Token': board.publishToken, 'CF-Connecting-IP': '198.51.100.251' } })).status, 201);
  const full = await call(`/b/${board.slug}/card.svg`);
  assert.deepEqual([full.status, full.headers.get('Content-Type')], [200, 'image/svg+xml; charset=utf-8']);
  const boardSvg = await full.text();
  for (const fact of ['Card board', '90.0% of input tokens were cache reads across the board', '1 OF 1 RUNS']) assert.ok(boardSvg.includes(fact), fact);
  assert.equal((await call(`/b/${board.slug}/card.svg`, { method: 'HEAD' })).status, 200);
  assert.equal((await call('/b/no-such-board/card.svg')).status, 404);
  await call(`/api/traces/${published.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${published.manageToken}` } });
  assert.equal((await call(`/t/${published.id}/card.svg`)).status, 404);
  assert.match(await (await call(`/b/${board.slug}/card.svg`)).text(), /0 OF 0 RUNS/);
});
