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
const html = '<!doctype html>\n<html lang="en">\n<head>\n<title>RunGist</title>\n<!-- RUNGIST_METADATA -->\n</head>\n<body>\n<noscript><!-- RUNGIST_TRACE_LINKS --></noscript>\n</body>\n</html>\n';
const png = await readFile(new URL('../../../core/tests/fixtures/tiny.png', import.meta.url));
const jpg = await readFile(new URL('../../../core/tests/fixtures/tiny.jpeg', import.meta.url));
const at = '2025-12-16T01:00:00.000Z';
const origin = 'https://rungist.example.test';
type D1 = Env['DB'];
type Metadata = NonNullable<Awaited<ReturnType<Env['BUCKET']['head']>>>;
type Call = (path: string, options?: RequestInit) => Promise<Response>;
const init = (t: TestContext) => {
  const db = new SQL.Database(); t.after(() => db.close()); db.run(migration);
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
