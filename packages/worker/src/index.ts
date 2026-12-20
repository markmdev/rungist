import { canonicalJson, detectMediaMeta, isSitePage, isVideo, makeTraceId, MAX_BUNDLE_BYTES, MAX_GLOBAL_R2_BYTES, MAX_VIDEO_BYTES, maxAssetBytes, renderMarkdown, scanTraceForLeaks, sha256, SITE, SITE_PAGES, traceFacts, validateBundle } from '@rungist/core';
import type { Asset, RunGistBundle } from '@rungist/core';
import { AGENT_LINKS, agentRoute, boardMarkdown, boardRuns, llmsText, markdown, missingMarkdown, pageMarkdown, siteFacts, staticMain, structuredData, wantsMarkdown } from './agents.js';
import type { StaticPage } from './agents.js';
import { attachStatement, BOARD_SLUG, boardApi, boardCard, factColumns, publishTarget, TRACE_COLUMNS } from './boards.js';
import { admin, allowed, byteRange, checkLength, decodeJson, equalHashes, fail, json, readBytes, RequestError, SAFE_HEADERS } from './http.js';
import { INSTALL_SCRIPT } from './install.js';
import type { Env, ObjectMetadata } from './platform.js';
import { renderBoardOgSvg, renderIconSvg, renderTraceBadgeSvg, renderTraceOgSvg, traceCardFromRow } from './share-card.js';
import type { TraceCardRow } from './share-card.js';
export type { Env } from './platform.js';

const HASH = '[a-f0-9]{64}';
const ID = '[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{16}';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self' https://api.github.com; font-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'";
const readHeaders = (type: string) => ({ ...SAFE_HEADERS, 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex' });
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MEDIA_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox" };
const createOnly = () => new Headers({ 'If-None-Match': '*' });
// WHY: an SVG opened directly is a document, so it gets its own locked-down policy; the short cache lets a deleted run's card expire.
const svg = (method: string, body: string): Response => new Response(method === 'HEAD' ? null : body, { headers: { ...readHeaders('image/svg+xml; charset=utf-8'), 'Cache-Control': 'public, max-age=300', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
const purging = (key: string) => `purging/${key}`;

interface TraceRow { id: string; title: string; summary: string; primary_asset: string | null; listed: number }
interface PageMeta { title: string; description: string; image?: string; indexed: boolean; home?: true }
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
function matchesAsset(asset: Asset, stored: ObjectMetadata): boolean {
  return stored.size === asset.bytes && stored.httpMetadata?.contentType === asset.mediaType && stored.customMetadata?.sha256 === asset.sha256 && stored.customMetadata.width === String(asset.width) && stored.customMetadata.height === String(asset.height) && stored.customMetadata.durationMs === (asset.durationMs === undefined ? undefined : String(asset.durationMs));
}
async function uploadAsset(request: Request, env: Env, hash: string): Promise<Response> {
  checkLength(request, MAX_VIDEO_BYTES);
  const limited = await allowed(request, env, 'asset');
  if (limited) return limited;
  const bytes = await readBytes(request, MAX_VIDEO_BYTES);
  const meta = detectMediaMeta(bytes);
  if (!meta) return fail(415, 'UNSUPPORTED_MEDIA');
  if (bytes.length > maxAssetBytes(meta.mediaType)) return fail(413, 'TOO_LARGE');
  if (await sha256(bytes) !== hash) return fail(400, 'HASH_MISMATCH');
  const key = `assets/${hash}`;
  const asset: Asset = { ...meta, sha256: hash, bytes: bytes.length };
  const existing = await env.BUCKET.head(key);
  if (existing && await env.DB.prepare('SELECT object_key FROM storage_objects WHERE object_key = ?').bind(key).first()) {
    return matchesAsset(asset, existing) ? new Response(null, { status: 204 }) : fail(409, 'ASSET_CONFLICT');
  }
  await claim(env, key, bytes.length);
  const written = await env.BUCKET.put(key, bytes, { onlyIf: createOnly(), httpMetadata: { contentType: meta.mediaType }, customMetadata: { sha256: hash, width: String(meta.width), height: String(meta.height), ...(meta.durationMs === undefined ? {} : { durationMs: String(meta.durationMs) }) } });
  if (!written) return fail(409, 'ASSET_CONFLICT');
  return json(asset, 201);
}
async function publish(request: Request, url: URL, env: Env): Promise<Response> {
  checkLength(request, MAX_BUNDLE_BYTES);
  const limited = await allowed(request, env, 'trace');
  if (limited) return limited;
  const board = await publishTarget(request, env);
  const checked = await validateBundle(decodeJson(await readBytes(request, MAX_BUNDLE_BYTES)));
  if (!checked.ok) return fail(checked.error === 'BUNDLE_TOO_LARGE' ? 413 : 422, checked.error);
  const b = checked.bundle, leaks = scanTraceForLeaks(b);
  if (leaks.length) return json({ error: 'UNSCRUBBED_CONTENT', findings: leaks.slice(0, 20).map(({ category, severity, location }) => ({ category, severity, location })), total: leaks.length }, 422);
  const facts = traceFacts(b), { usage } = facts, totals = [usage.freshInputTokens, usage.cacheReadTokens, usage.outputTokens];
  if (!totals.every(Number.isSafeInteger)) return fail(422, 'INVALID_USAGE');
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
    manage_token_hash, received_at, secrets_scrubbed, values_scrubbed, outputs_withheld, nexus_fresh_input_tokens, nexus_cache_read_tokens)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${assetsPresent} RETURNING id`)
    .bind(id, rootHash, b.title, b.summary, canonicalJson(b.sessions), b.sessions.find(s => s.repo)?.repo?.url ?? null,
      facts.steps, b.steps.filter(s => s.checkpoint || s.kind === 'checkpoint').length, facts.commits, ...totals,
      b.steps.findLast(s => s.checkpoint?.asset)?.checkpoint?.asset ?? b.assets.find(asset => !isVideo(asset))?.sha256 ?? null, listed, manageHash, new Date().toISOString(), ...factColumns(facts), ...assetKeys);
  const references = b.assets.map(({ sha256: hash }) => env.DB.prepare(`INSERT INTO trace_assets (trace_id, asset_sha256)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM traces WHERE id = ? AND manage_token_hash = ?)`).bind(id, hash, id, manageHash));
  const results = await env.DB.batch([trace, ...references, ...(board ? [attachStatement(env, board, id)] : [])]);
  if (results.some(result => !result.success)) throw new RequestError(503, 'TRACE_STORE_UNAVAILABLE');
  if (!results[0].results.length) {
    await env.BUCKET.delete(key);
    await release(env, key);
    return fail(422, 'ASSET_MISSING');
  }
  const base = `${url.origin}/t/${id}`;
  const onBoard = board && results.at(-1)!.results.length ? { board: { slug: board.slug, url: `${url.origin}/b/${board.slug}` } } : {};
  return json({ id, url: base, jsonUrl: `${base}.json`, mdUrl: `${base}.md`, rootHash, manageToken, ...onBoard }, 201);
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
async function media(request: Request, env: Env, id: string, hash: string): Promise<Response> {
  const live = await env.DB.prepare('SELECT 1 AS found FROM traces WHERE id = ? AND deleted_at IS NULL').bind(id).first();
  const owned = live && await env.DB.prepare('SELECT 1 AS found FROM trace_assets WHERE trace_id = ? AND asset_sha256 = ?').bind(id, hash).first();
  const key = `assets/${hash}`, stored = owned ? await env.BUCKET.head(key) : null, type = stored?.httpMetadata?.contentType;
  if (!stored || !type || !(imageTypes.has(type) || type === 'video/mp4')) return fail(404, 'NOT_FOUND');
  const headers = { ...MEDIA_HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes' }, range = byteRange(request.headers.get('Range'), stored.size);
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stored.size}` } });
  const part = range ?? { offset: 0, length: stored.size }, object = request.method === 'HEAD' ? undefined : await env.BUCKET.get(key, range ? { range } : undefined);
  if (request.method !== 'HEAD' && !object) return fail(404, 'NOT_FOUND');
  return new Response(object?.body ?? null, { status: range ? 206 : 200, headers: { ...headers, 'Content-Length': String(part.length), ...(range ? { 'Content-Range': `bytes ${part.offset}-${part.offset + part.length - 1}/${stored.size}` } : {}) } });
}
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
function traceMeta(trace: TraceRow, url: URL): PageMeta {
  const image = trace.primary_asset && new RegExp(`^${HASH}$`).test(trace.primary_asset) ? `${url.origin}/a/${trace.primary_asset}` : undefined;
  return { title: trace.title, description: trace.summary, ...(image ? { image } : {}), indexed: trace.listed === 1 };
}
async function page(request: Request, url: URL, env: Env, view: StaticPage, meta?: PageMeta, status = 200): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { method: 'GET' }));
  if (!asset.ok) return fail(503, 'PAGE_UNAVAILABLE');
  let html = await asset.text();
  if (meta) {
    const title = escapeHtml(meta.title), summary = escapeHtml(meta.description), image = meta.image ? escapeHtml(meta.image) : '';
    const tags = [
      `<meta property="og:title" content="${title}">`, `<meta property="og:description" content="${summary}">`,
      ...(image ? [`<meta property="og:image" content="${image}">`] : []),
      `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
      `<meta name="twitter:title" content="${title}">`, `<meta name="twitter:description" content="${summary}">`,
      ...(image ? [`<meta name="twitter:image" content="${image}">`] : []),
      ...(meta.indexed ? [`<link rel="canonical" href="${escapeHtml(url.origin + url.pathname)}">`] : ['<meta name="robots" content="noindex">']),
      ...(meta.home ? ['<meta property="og:type" content="website">', `<meta property="og:url" content="${escapeHtml(url.origin)}/">`, `<meta property="og:site_name" content="${SITE.name}">`, '<meta name="is-agentic-site-type" content="app">', structuredData(url.origin)] : []),
    ].join('\n');
    html = html.replace(/<title>[^<]*<\/title>/i, () => `<title>${title}</title>`);
    html = html.includes('<!-- RUNGIST_METADATA -->') ? html.replace('<!-- RUNGIST_METADATA -->', () => tags) : html.replace(/<\/head>/i, () => `${tags}\n</head>`);
  }
  const content = staticMain(await siteFacts(env, url.origin), view);
  html = html.replace('<!-- RUNGIST_STATIC_CONTENT -->', () => content);
  return new Response(request.method === 'HEAD' ? null : html, { status, headers: { ...SAFE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', Vary: 'Accept', Link: AGENT_LINKS, ...(meta?.indexed === false || status === 404 ? { 'X-Robots-Tag': 'noindex' } : {}) } });
}
const missing = (request: Request, url: URL, env: Env): Response | Promise<Response> => wantsMarkdown(request) ? markdown(request.method, missingMarkdown(url.origin, url.pathname), 404, { 'X-Robots-Tag': 'noindex' }) : page(request, url, env, { kind: 'missing' }, undefined, 404);
async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const get = method === 'GET' || method === 'HEAD';
  if (path === '/api/health' && method === 'GET') {
    await Promise.all([env.DB.prepare('SELECT 1 AS healthy').first(), env.BUCKET.list({ limit: 1 })]);
    return json({ ok: true });
  }
  if (path === '/api/traces') {
    if (method === 'GET') {
      const { results } = await env.DB.prepare(`SELECT ${TRACE_COLUMNS.join(', ')} FROM traces WHERE listed = 1 AND deleted_at IS NULL ORDER BY received_at DESC, id LIMIT 50`).all();
      return json({ traces: results });
    }
    if (method === 'POST') return publish(request, url, env);
    return fail(405, 'METHOD_NOT_ALLOWED');
  }
  const agent = await agentRoute(request, url, env);
  if (agent) return agent;
  const apiTrace = path.match(new RegExp(`^/api/traces/(${ID})$`));
  if (apiTrace) return method === 'DELETE' ? deleteTrace(request, env, apiTrace[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const boards = await boardApi(request, url, env, ID);
  if (boards) return boards;
  const apiAsset = path.match(new RegExp(`^/api/assets/(${HASH})$`));
  if (apiAsset) return method === 'PUT' ? uploadAsset(request, env, apiAsset[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const asset = path.match(new RegExp(`^/a/(${HASH})$`));
  if (asset && get) {
    const obj = await env.BUCKET.get(`assets/${asset[1]}`), kind = obj?.httpMetadata?.contentType;
    if (!obj || !kind || !imageTypes.has(kind)) return fail(404, 'NOT_FOUND');
    return new Response(method === 'HEAD' ? null : obj.body, { headers: { ...MEDIA_HEADERS, 'Content-Type': kind } });
  }
  const clip = get && path.match(new RegExp(`^/t/(${ID})/media/(${HASH})$`));
  if (clip) return media(request, env, clip[1], clip[2]);
  if (get && path === '/favicon.svg') return svg(method, renderIconSvg());
  const art = get && path.match(new RegExp(`^/t/(${ID})/(card|badge)\\.svg$`));
  if (art) {
    const row = await env.DB.prepare('SELECT title, root_hash, step_count, checkpoint_count, commit_count, fresh_input_tokens, cache_read_tokens, sessions_json FROM traces WHERE id = ? AND deleted_at IS NULL').bind(art[1]).first<TraceCardRow>();
    if (!row) return fail(404, 'NOT_FOUND');
    const card = traceCardFromRow(row);
    return svg(method, art[2] === 'card' ? renderTraceOgSvg(card, { host: url.host }) : renderTraceBadgeSvg(card));
  }
  const boardArt = get && path.match(new RegExp(`^/b/(${BOARD_SLUG})/card\\.svg$`));
  if (boardArt) {
    const card = await boardCard(env, boardArt[1]);
    return card ? svg(method, renderBoardOgSvg(card, { host: url.host })) : fail(404, 'NOT_FOUND');
  }
  const trace = path.match(new RegExp(`^/t/(${ID})(?:\\.(json|md)|/)?$`));
  if (trace && get) {
    const [, id, extension] = trace;
    const metadata = await env.DB.prepare('SELECT id, title, summary, primary_asset, listed FROM traces WHERE id = ? AND deleted_at IS NULL').bind(id).first<TraceRow>();
    if (!metadata) return extension ? fail(404, 'NOT_FOUND') : missing(request, url, env);
    const negotiated = !extension && wantsMarkdown(request);
    if (!extension && !negotiated) return page(request, url, env, { kind: 'trace', id, title: metadata.title, summary: metadata.summary }, traceMeta(metadata, url));
    const obj = await env.BUCKET.get(`traces/${id}.json`);
    if (!obj) return fail(404, 'NOT_FOUND');
    if (extension === 'json') return new Response(method === 'HEAD' ? null : obj.body, { headers: readHeaders('application/json') });
    const playbook = renderMarkdown(JSON.parse(await obj.text()) as RunGistBundle);
    return negotiated ? markdown(method, playbook, 200, metadata.listed === 1 ? {} : { 'X-Robots-Tag': 'noindex' }) : new Response(method === 'HEAD' ? null : playbook, { headers: readHeaders('text/markdown; charset=utf-8') });
  }
  if (path === '/install.sh' && get) return new Response(method === 'HEAD' ? null : INSTALL_SCRIPT, { headers: { ...SAFE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
  if (path === '/' && get) return wantsMarkdown(request) ? markdown(method, llmsText(await siteFacts(env, url.origin))) : page(request, url, env, { kind: 'home' }, { title: SITE.title, description: SITE.pitch, image: `${url.origin}/og-home.png`, indexed: true, home: true });
  if (path === '/boards' && get) return page(request, url, env, { kind: 'boards' });
  const doc = get && path.match(/^\/([a-z]+)\/?$/)?.[1];
  if (doc && isSitePage(doc)) {
    const about = SITE_PAGES[doc];
    return wantsMarkdown(request) ? markdown(method, pageMarkdown(url.origin, about)) : page(request, url, env, { kind: 'doc', page: about }, { title: `${about.title} · ${SITE.name}`, description: about.lead, indexed: true });
  }
  const boardPage = path.match(new RegExp(`^/b/(${BOARD_SLUG})/?$`));
  if (boardPage && get) {
    const board = await boardRuns(env, boardPage[1]);
    if (!board) return missing(request, url, env);
    return wantsMarkdown(request) ? markdown(method, boardMarkdown(url.origin, board), 200, { 'X-Robots-Tag': 'noindex' })
      : page(request, url, env, { kind: 'board', board }, { title: `${board.name} · HowICooked proof board`, description: board.description || 'Coding-agent runs on one page, each re-verified in your browser.', indexed: false });
  }
  if (get && /^\/[tb]\/[^/.]+\/?$/.test(path)) return missing(request, url, env);
  if (/^\/(?:api|t|a|b)(?:\/|$)/.test(path)) return fail(404, 'NOT_FOUND');
  const found = await env.ASSETS.fetch(request);
  return found.status === 404 && get ? missing(request, url, env) : found;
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
