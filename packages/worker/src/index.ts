import { canonicalJson, detectImageMeta, makeTraceId, MAX_ASSET_BYTES, MAX_BUNDLE_BYTES, MAX_GLOBAL_R2_BYTES, renderMarkdown, scanTextForSecrets, sha256, validateBundle } from '@rungist/core';
import type { Asset, RunGistBundle } from '@rungist/core';
import { INSTALL_SCRIPT } from './install.js';
import type { Env, ObjectMetadata } from './platform.js';
export type { Env } from './platform.js';

const HASH = '[a-f0-9]{64}';
const ID = '[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{16}';
const TRACE_LIMIT = 10;
const ASSET_LIMIT = 60;
const BUCKET_MS = 60_000;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' https://api.github.com; font-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'";
const SAFE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
const readHeaders = (type: string) => ({ ...SAFE_HEADERS, 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex' });
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const createOnly = () => new Headers({ 'If-None-Match': '*' });
const purging = (key: string) => `purging/${key}`;

interface TraceRow { id: string; title: string; summary: string; primary_asset: string | null; listed: number }
class RequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function json(value: unknown, status = 200, extra?: Record<string, string>): Response {
  return Response.json(value, { status, headers: { ...SAFE_HEADERS, ...extra } });
}
const fail = (status: number, error: string) => json({ error }, status);

function checkLength(request: Request, limit: number): void {
  const declared = request.headers.get('Content-Length');
  if (declared === null) return;
  if (!/^\d+$/.test(declared)) throw new RequestError(400, 'INVALID_CONTENT_LENGTH');
  if (Number(declared) > limit) throw new RequestError(413, 'TOO_LARGE');
}
async function readBytes(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const stream = request.body;
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new RequestError(413, 'TOO_LARGE'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) { body.set(chunk, cursor); cursor += chunk.length; }
  return body;
}
function decodeJson(bytes: Uint8Array): unknown {
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { if (error instanceof TypeError) throw new RequestError(400, 'INVALID_UTF8'); throw error; }
  if (!scanTextForSecrets(raw).ok) throw new RequestError(422, 'SECRET_DETECTED');
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch (error) { if (error instanceof SyntaxError) throw new RequestError(400, 'INVALID_JSON'); throw error; }
  if (raw.includes('\\')) {
    const remaining = [value];
    while (remaining.length) {
      const item = remaining.pop();
      if (typeof item === 'string' && !scanTextForSecrets(item).ok) throw new RequestError(422, 'SECRET_DETECTED');
      if (item && typeof item === 'object') for (const [key, entry] of Object.entries(item)) {
        if (!scanTextForSecrets(key).ok) throw new RequestError(422, 'SECRET_DETECTED');
        remaining.push(entry);
      }
    }
  }
  return value;
}
async function allowed(request: Request, env: Env, route: 'trace' | 'asset'): Promise<Response | undefined> {
  const now = Date.now(), bucket = Math.floor(now / BUCKET_MS), limit = route === 'trace' ? TRACE_LIMIT : ASSET_LIMIT;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const key = await sha256(`${env.IP_HASH_SALT ?? env.ADMIN_TOKEN ?? ''}\0${route}\0${ip}`);
  const row = await env.DB.prepare(`INSERT INTO rate_limits (ip_hash, bucket, count) VALUES (?, ?, 1)
    ON CONFLICT(ip_hash, bucket) DO UPDATE SET count = count + 1 WHERE count < ? RETURNING count`).bind(key, bucket, limit).first<{ count: number }>();
  if (!row) return json({ error: 'RATE_LIMITED' }, 429, { 'Retry-After': String(Math.ceil((BUCKET_MS - now % BUCKET_MS) / 1000)) });
  if (row.count === 1 && Math.random() < 0.02) await env.DB.prepare('DELETE FROM rate_limits WHERE bucket < ?').bind(bucket - 60).run();
}
async function claim(env: Env, key: string, bytes: number): Promise<void> {
  const result = await env.DB.prepare(`INSERT INTO storage_objects (object_key, bytes)
    SELECT ?, ? FROM storage_usage WHERE id = 1 AND total_bytes <= ?
      AND NOT EXISTS (SELECT 1 FROM storage_objects WHERE object_key = ?)
    ON CONFLICT(object_key) DO NOTHING RETURNING object_key`).bind(key, bytes, MAX_GLOBAL_R2_BYTES - bytes, purging(key)).first<{ object_key: string }>();
  if (result) return;
  if (await env.DB.prepare('SELECT object_key FROM storage_objects WHERE object_key IN (?, ?)').bind(key, purging(key)).first()) throw new RequestError(409, 'OBJECT_EXISTS');
  throw new RequestError(507, 'STORAGE_LIMIT');
}
async function release(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM storage_objects WHERE object_key = ?').bind(key).run();
}
function equalHashes(a: string, b: string): boolean {
  let result = a.length ^ b.length;
  for (let i = 0; i < 64; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
async function admin(request: Request, env: Env): Promise<boolean> {
  const candidate = request.headers.get('X-Admin-Token');
  if (!env.ADMIN_TOKEN || !candidate || candidate.length > 1024) return false;
  return equalHashes(await sha256(candidate), await sha256(env.ADMIN_TOKEN));
}
function matchesAsset(asset: Asset, stored: ObjectMetadata): boolean {
  return stored.size === asset.bytes && stored.httpMetadata?.contentType === asset.mediaType && stored.customMetadata?.sha256 === asset.sha256 && stored.customMetadata.width === String(asset.width) && stored.customMetadata.height === String(asset.height);
}
async function uploadAsset(request: Request, env: Env, hash: string): Promise<Response> {
  checkLength(request, MAX_ASSET_BYTES);
  const limited = await allowed(request, env, 'asset');
  if (limited) return limited;
  const bytes = await readBytes(request, MAX_ASSET_BYTES);
  const meta = detectImageMeta(bytes);
  if (!meta) return fail(415, 'UNSUPPORTED_IMAGE');
  if (await sha256(bytes) !== hash) return fail(400, 'HASH_MISMATCH');
  const key = `assets/${hash}`;
  const asset: Asset = { ...meta, sha256: hash, bytes: bytes.length };
  const existing = await env.BUCKET.head(key);
  if (existing && await env.DB.prepare('SELECT object_key FROM storage_objects WHERE object_key = ?').bind(key).first()) {
    return matchesAsset(asset, existing) ? new Response(null, { status: 204 }) : fail(409, 'ASSET_CONFLICT');
  }
  await claim(env, key, bytes.length);
  const written = await env.BUCKET.put(key, bytes, { onlyIf: createOnly(), httpMetadata: { contentType: meta.mediaType }, customMetadata: { sha256: hash, width: String(meta.width), height: String(meta.height) } });
  if (!written) return fail(409, 'ASSET_CONFLICT');
  return json(asset, 201);
}
function sumUsage(bundle: RunGistBundle, key: 'freshInputTokens' | 'cacheReadTokens' | 'outputTokens'): number {
  const n = bundle.sessions.reduce((sum, s) => sum + s.usage[key], 0);
  if (!Number.isSafeInteger(n)) throw new RequestError(422, 'INVALID_USAGE');
  return n;
}
async function publish(request: Request, url: URL, env: Env): Promise<Response> {
  checkLength(request, MAX_BUNDLE_BYTES);
  const limited = await allowed(request, env, 'trace');
  if (limited) return limited;
  const checked = await validateBundle(decodeJson(await readBytes(request, MAX_BUNDLE_BYTES)));
  if (!checked.ok) return fail(checked.error === 'BUNDLE_TOO_LARGE' ? 413 : 422, checked.error);
  const b = checked.bundle;
  const totals = [sumUsage(b, 'freshInputTokens'), sumUsage(b, 'cacheReadTokens'), sumUsage(b, 'outputTokens')];
  for (const asset of b.assets) {
    const stored = await env.BUCKET.head(`assets/${asset.sha256}`);
    if (!stored) return fail(422, 'ASSET_MISSING');
    if (!matchesAsset(asset, stored)) return fail(422, 'INVALID_ASSET');
  }
  const canonical = canonicalJson(b), bytes = new TextEncoder().encode(canonical), rootHash = await sha256(bytes);
  const id = makeTraceId(b.title, rootHash), key = `traces/${id}.json`;
  if (await env.DB.prepare('SELECT id FROM traces WHERE id = ?').bind(id).first()) return fail(409, 'TRACE_EXISTS');
  const manageToken = 'rgm_' + Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('');
  const manageHash = await sha256(manageToken), listed = await admin(request, env) ? 1 : 0;
  await claim(env, key, bytes.length);
  const written = await env.BUCKET.put(key, bytes, { onlyIf: createOnly(), httpMetadata: { contentType: 'application/json' } });
  if (!written) return fail(409, 'TRACE_EXISTS');
  const assetKeys = b.assets.map(asset => `assets/${asset.sha256}`);
  const assetsPresent = assetKeys.length ? `WHERE (SELECT count(*) FROM storage_objects
    WHERE object_key IN (${assetKeys.map(() => '?').join(', ')})) = ${assetKeys.length}` : '';
  const trace = env.DB.prepare(`INSERT INTO traces (id, root_hash, title, summary, sessions_json, repo_url, step_count,
    checkpoint_count, commit_count, fresh_input_tokens, cache_read_tokens, output_tokens, primary_asset, listed,
    manage_token_hash, received_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${assetsPresent} RETURNING id`)
    .bind(id, rootHash, b.title, b.summary, canonicalJson(b.sessions), b.sessions.find(s => s.repo)?.repo?.url ?? null,
      b.steps.length, b.steps.filter(s => s.checkpoint || s.kind === 'checkpoint').length, b.steps.filter(s => s.commit).length, ...totals,
      b.steps.findLast(s => s.checkpoint?.asset)?.checkpoint?.asset ?? b.assets[0]?.sha256 ?? null, listed, manageHash, new Date().toISOString(), ...assetKeys);
  const references = b.assets.map(({ sha256: hash }) => env.DB.prepare(`INSERT INTO trace_assets (trace_id, asset_sha256)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM traces WHERE id = ? AND manage_token_hash = ?)`).bind(id, hash, id, manageHash));
  const results = await env.DB.batch([trace, ...references]);
  if (results.some(result => !result.success)) throw new RequestError(503, 'TRACE_STORE_UNAVAILABLE');
  if (!results[0].results.length) {
    await env.BUCKET.delete(key);
    await release(env, key);
    return fail(422, 'ASSET_MISSING');
  }
  const base = `${url.origin}/t/${id}`;
  return json({ id, url: base, jsonUrl: `${base}.json`, mdUrl: `${base}.md`, rootHash, manageToken }, 201);
}
async function deleteTrace(request: Request, env: Env, id: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT manage_token_hash FROM traces WHERE id = ?').bind(id).first<{ manage_token_hash: string }>();
  if (!row) return fail(404, 'NOT_FOUND');
  const token = request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{16,256})$/i)?.[1];
  if (!(token && equalHashes(await sha256(token), row.manage_token_hash)) && !await admin(request, env)) return fail(403, 'FORBIDDEN');
  const key = `traces/${id}.json`;
  const tokenHash = row.manage_token_hash;
  const activeTrace = 'EXISTS (SELECT 1 FROM traces WHERE id = ? AND manage_token_hash = ?)';
  const [orphans, , removed] = await env.DB.batch<{ object_key: string }>([
    env.DB.prepare(`UPDATE storage_objects SET object_key = 'purging/' || object_key
      WHERE ${activeTrace} AND object_key IN (
        SELECT 'assets/' || own.asset_sha256 FROM trace_assets AS own WHERE own.trace_id = ?
        AND NOT EXISTS (SELECT 1 FROM trace_assets AS other WHERE other.asset_sha256 = own.asset_sha256 AND other.trace_id != own.trace_id)
      ) RETURNING object_key`).bind(id, tokenHash, id),
    env.DB.prepare(`DELETE FROM trace_assets WHERE trace_id = ? AND ${activeTrace}`).bind(id, id, tokenHash),
    env.DB.prepare('DELETE FROM traces WHERE id = ? AND manage_token_hash = ? RETURNING id').bind(id, tokenHash),
  ]);
  if (!removed.results.length) return fail(404, 'NOT_FOUND');
  await env.BUCKET.delete(key);
  for (const { object_key } of orphans.results) {
    await env.BUCKET.delete(object_key.slice('purging/'.length));
    await release(env, object_key);
  }
  await release(env, key);
  return new Response(null, { status: 204, headers: SAFE_HEADERS });
}
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
async function page(request: Request, url: URL, env: Env, trace?: TraceRow, status = 200): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { method: 'GET' }));
  if (!asset.ok) return fail(503, 'PAGE_UNAVAILABLE');
  let html = await asset.text();
  if (trace) {
    const title = escapeHtml(trace.title), summary = escapeHtml(trace.summary);
    const image = trace.primary_asset && new RegExp(`^${HASH}$`).test(trace.primary_asset) ? escapeHtml(`${url.origin}/a/${trace.primary_asset}`) : '';
    const meta = [
      `<meta property="og:title" content="${title}">`, `<meta property="og:description" content="${summary}">`,
      ...(image ? [`<meta property="og:image" content="${image}">`] : []),
      `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
      `<meta name="twitter:title" content="${title}">`, `<meta name="twitter:description" content="${summary}">`,
      ...(image ? [`<meta name="twitter:image" content="${image}">`] : []),
      ...(trace.listed === 0 ? ['<meta name="robots" content="noindex">'] : []),
    ].join('\n');
    html = html.replace(/<title>[^<]*<\/title>/i, () => `<title>${title}</title>`);
    html = html.includes('<!-- RUNGIST_METADATA -->') ? html.replace('<!-- RUNGIST_METADATA -->', () => meta) : html.replace(/<\/head>/i, () => `${meta}\n</head>`);
    html = html.replace('<!-- RUNGIST_TRACE_LINKS -->', () => `<p><a href="/t/${trace.id}.json">JSON</a> · <a href="/t/${trace.id}.md">Markdown</a></p>`);
  }
  return new Response(request.method === 'HEAD' ? null : html, { status, headers: { ...SAFE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', ...(trace?.listed === 0 || status === 404 ? { 'X-Robots-Tag': 'noindex' } : {}) } });
}
async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const get = method === 'GET' || method === 'HEAD';
  if (path === '/api/health' && method === 'GET') {
    await Promise.all([env.DB.prepare('SELECT 1 AS healthy').first(), env.BUCKET.list({ limit: 1 })]);
    return json({ ok: true });
  }
  if (path === '/api/traces') {
    if (method === 'GET') {
      const { results } = await env.DB.prepare(`SELECT id, root_hash, title, summary, sessions_json, repo_url, step_count, checkpoint_count,
        commit_count, fresh_input_tokens, cache_read_tokens, output_tokens, primary_asset, listed, received_at
        FROM traces WHERE listed = 1 AND deleted_at IS NULL ORDER BY received_at DESC, id LIMIT 50`).all();
      return json({ traces: results });
    }
    if (method === 'POST') return publish(request, url, env);
    return fail(405, 'METHOD_NOT_ALLOWED');
  }
  const apiTrace = path.match(new RegExp(`^/api/traces/(${ID})$`));
  if (apiTrace) return method === 'DELETE' ? deleteTrace(request, env, apiTrace[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const apiAsset = path.match(new RegExp(`^/api/assets/(${HASH})$`));
  if (apiAsset) return method === 'PUT' ? uploadAsset(request, env, apiAsset[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const asset = path.match(new RegExp(`^/a/(${HASH})$`));
  if (asset && get) {
    const obj = await env.BUCKET.get(`assets/${asset[1]}`), media = obj?.httpMetadata?.contentType;
    if (!obj || !media || !imageTypes.has(media)) return fail(404, 'NOT_FOUND');
    return new Response(method === 'HEAD' ? null : obj.body, { headers: { 'Content-Type': media, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
  }
  const trace = path.match(new RegExp(`^/t/(${ID})(?:\\.(json|md)|/)?$`));
  if (trace && get) {
    const [, id, extension] = trace;
    const metadata = await env.DB.prepare('SELECT id, title, summary, primary_asset, listed FROM traces WHERE id = ? AND deleted_at IS NULL').bind(id).first<TraceRow>();
    if (!metadata) return extension ? fail(404, 'NOT_FOUND') : page(request, url, env, undefined, 404);
    if (!extension) return page(request, url, env, metadata);
    const obj = await env.BUCKET.get(`traces/${id}.json`);
    if (!obj) return fail(404, 'NOT_FOUND');
    if (extension === 'json') return new Response(method === 'HEAD' ? null : obj.body, { headers: readHeaders('application/json') });
    return new Response(method === 'HEAD' ? null : renderMarkdown(JSON.parse(await obj.text()) as RunGistBundle), { headers: readHeaders('text/markdown; charset=utf-8') });
  }
  if (path === '/install.sh' && get) return new Response(method === 'HEAD' ? null : INSTALL_SCRIPT, { headers: { ...SAFE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
  if (path === '/' && get) return page(request, url, env);
  if (get && /^\/t\/[^/.]+\/?$/.test(path)) return page(request, url, env, undefined, 404);
  if (/^\/(?:api|t|a)(?:\/|$)/.test(path)) return fail(404, 'NOT_FOUND');
  return env.ASSETS.fetch(request);
}
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  try { return await route(request, env); }
  catch (error) {
    if (error instanceof RequestError) return fail(error.status, error.code);
    console.error('RunGist request failed', error instanceof Error ? error.name : typeof error);
    return fail(503, 'SERVICE_UNAVAILABLE');
  }
}
export default { fetch: handleRequest };
