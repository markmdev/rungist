import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import initSqlJs from 'sql.js';
import { handleRequest } from '@rungist/worker';
import type { Env } from '@rungist/worker';
import type { BindParams, Statement as SqlStatement } from 'sql.js';

export const SQL = await initSqlJs();
export const migration = await readFile(new URL('../../migrations/0001_init.sql', import.meta.url), 'utf8');
export const boardsMigration = await readFile(new URL('../../migrations/0003_boards.sql', import.meta.url), 'utf8');
export const SHELL = '<!doctype html>\n<html lang="en">\n<head>\n<title>HowICooked</title>\n<!-- RUNGIST_METADATA -->\n</head>\n<body>\n<div id="root"><!-- RUNGIST_STATIC_CONTENT --></div>\n</body>\n</html>\n';
type D1 = Env['DB'];
type Metadata = NonNullable<Awaited<ReturnType<Env['BUCKET']['head']>>>;
type Assets = Env['ASSETS']['fetch'];
const shellOnly: Assets = async req => new URL(req.url).pathname === '/index.html' ? new Response(SHELL) : new Response(null, { status: 404 });

export function memory(assets: Assets = shellOnly) {
  const db = new SQL.Database(); db.run(migration); db.run(boardsMigration); db.run('PRAGMA foreign_keys = ON');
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
      async get(key, options) {
        const obj = objects.get(key);
        if (!obj) return null;
        const res = new Response(options ? obj.bytes.slice(options.range.offset, options.range.offset + options.range.length) : obj.bytes);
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
    ASSETS: { fetch: assets },
  };
  return { env, objects, db, writes, prepare };
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
export function staticAssets(directory: URL): Assets {
  return async req => {
    const path = new URL(req.url).pathname;
    if (path.includes('..')) return new Response(null, { status: 404 });
    try { return new Response(await readFile(new URL(`.${path}`, directory)), { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' } }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EISDIR') return new Response(null, { status: 404 }); throw error; }
  };
}

export async function listen(env: Env): Promise<{ origin: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      void handleRequest(new Request(`http://${req.headers.host}${req.url}`, { method: req.method!, headers, ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}) }), env).then(response => {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) Readable.fromWeb(response.body as import('node:stream/web').ReadableStream).pipe(res); else res.end();
      });
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()); }) };
}
