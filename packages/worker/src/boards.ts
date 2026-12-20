import { isTraceId, scanTextForSecrets, sha256, traceFacts } from '@rungist/core';
import type { RunGistBundle, TraceFacts } from '@rungist/core';
import { admin, allowed, checkLength, decodeJson, equalHashes, fail, json, readBytes, RequestError, SAFE_HEADERS } from './http.js';
import type { Env, Statement } from './platform.js';
import type { BoardCard } from './share-card.js';

export const BOARD_SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
export const TRACE_COLUMNS = ['id', 'root_hash', 'title', 'summary', 'sessions_json', 'repo_url', 'step_count', 'checkpoint_count', 'commit_count', 'fresh_input_tokens', 'cache_read_tokens',
  'output_tokens', 'primary_asset', 'listed', 'received_at', 'secrets_scrubbed', 'values_scrubbed', 'outputs_withheld', 'nexus_fresh_input_tokens', 'nexus_cache_read_tokens'] as const;
const MAX_BOARD_BYTES = 4096, MAX_BOARDS = 5000, MAX_BOARD_TRACES = 500;
const validSlug = (slug: string): boolean => slug.length >= 3 && slug.length <= 48 && new RegExp(`^${BOARD_SLUG}$`).test(slug);
const boardToken = /^rgb_[a-f0-9]{64}$/;
const sum = (column: string): string => `coalesce(sum(t.${column}), 0) AS ${column}`;
const BOARD_ROLLUP = `SELECT b.slug, b.name, b.description, b.owner_label, b.created_at, coalesce(max(bt.added_at), b.created_at) AS active_at, count(t.id) AS run_count,
  ${['step_count', 'commit_count', 'secrets_scrubbed', 'values_scrubbed', 'outputs_withheld', 'nexus_fresh_input_tokens', 'nexus_cache_read_tokens'].map(sum).join(', ')}, count(t.nexus_cache_read_tokens) AS nexus_run_count
  FROM boards AS b LEFT JOIN board_traces AS bt ON bt.board_slug = b.slug LEFT JOIN traces AS t ON t.id = bt.trace_id AND t.deleted_at IS NULL`;

export interface BoardRow { slug: string; name: string; description: string }
export function factColumns(facts: TraceFacts): (number | null)[] {
  const { scrub, nexus } = facts;
  return [scrub.secrets, scrub.secrets + scrub.identities + scrub.paths, scrub.withheldOutputs, nexus ? nexus.usage.freshInputTokens : null, nexus ? nexus.usage.cacheReadTokens : null];
}
interface BoardTarget { slug: string; publishHash: string }
async function boardAccess(request: Request, env: Env, slug: string): Promise<BoardTarget | false | undefined> {
  const row = await env.DB.prepare('SELECT publish_token_hash FROM boards WHERE slug = ?').bind(slug).first<{ publish_token_hash: string }>();
  if (!row) return;
  const token = request.headers.get('X-Board-Token');
  if ((token && boardToken.test(token) && equalHashes(await sha256(token), row.publish_token_hash)) || await admin(request, env)) return { slug, publishHash: row.publish_token_hash };
  return false;
}
async function writableBoard(request: Request, env: Env, slug: string): Promise<BoardTarget> {
  const held = validSlug(slug) ? await boardAccess(request, env, slug) : undefined;
  if (held === undefined) throw new RequestError(404, 'BOARD_NOT_FOUND');
  if (!held) throw new RequestError(403, 'FORBIDDEN');
  return held;
}
export async function publishTarget(request: Request, env: Env): Promise<BoardTarget | undefined> {
  const slug = request.headers.get('X-Board-Slug');
  if (slug === null) {
    if (request.headers.has('X-Board-Token')) throw new RequestError(400, 'BOARD_SLUG_REQUIRED');
    return;
  }
  const board = await writableBoard(request, env, slug);
  const { n } = (await env.DB.prepare('SELECT count(*) AS n FROM board_traces WHERE board_slug = ?').bind(slug).first<{ n: number }>())!;
  if (n >= MAX_BOARD_TRACES) throw new RequestError(409, 'BOARD_FULL');
  return board;
}
export function attachStatement(env: Env, { slug, publishHash }: BoardTarget, id: string): Statement {
  return env.DB.prepare(`INSERT INTO board_traces (board_slug, trace_id, added_at)
    SELECT b.slug, t.id, ? FROM boards AS b, traces AS t WHERE b.slug = ? AND b.publish_token_hash = ? AND t.id = ? AND t.deleted_at IS NULL
      AND (SELECT count(*) FROM board_traces WHERE board_slug = b.slug) < ${MAX_BOARD_TRACES}
    ON CONFLICT(board_slug, trace_id) DO NOTHING RETURNING trace_id`).bind(new Date().toISOString(), slug, publishHash, id);
}

const field = (value: unknown, max: number, required: boolean): string | undefined => {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return;
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length <= max && (text.length > 0 || !required) && scanTextForSecrets(text).ok ? text : undefined;
};
const slugOf = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
const randomHex = (bytes: number): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), x => x.toString(16).padStart(2, '0')).join('');
async function createBoard(request: Request, url: URL, env: Env): Promise<Response> {
  checkLength(request, MAX_BOARD_BYTES);
  const limited = await allowed(request, env, 'board');
  if (limited) return limited;
  const body = decodeJson(await readBytes(request, MAX_BOARD_BYTES));
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['name', 'description', 'slug', 'ownerLabel'].includes(key))) return fail(422, 'INVALID_BOARD');
  const input = body as Record<string, unknown>;
  const name = field(input.name, 80, true), description = field(input.description, 280, false), owner = field(input.ownerLabel, 60, false);
  if (!name || description === undefined || owner === undefined) return fail(422, 'INVALID_BOARD');
  if (input.slug !== undefined && (typeof input.slug !== 'string' || !validSlug(input.slug))) return fail(422, 'INVALID_SLUG');
  const derived = slugOf(name), base = derived.length >= 3 ? derived : `board-${randomHex(3)}`;
  const publishToken = `rgb_${randomHex(32)}`, tokenHash = await sha256(publishToken), createdAt = new Date().toISOString();
  for (const slug of typeof input.slug === 'string' ? [input.slug] : [base, `${base}-${randomHex(3)}`]) {
    const made = await env.DB.prepare(`INSERT INTO boards (slug, name, description, owner_label, publish_token_hash, created_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM boards) < ${MAX_BOARDS} ON CONFLICT(slug) DO NOTHING RETURNING slug`)
      .bind(slug, name, description, owner || null, tokenHash, createdAt).first<{ slug: string }>();
    if (made) return json({ slug, url: `${url.origin}/b/${slug}`, publishToken }, 201);
    if (!await env.DB.prepare('SELECT slug FROM boards WHERE slug = ?').bind(slug).first()) return fail(507, 'BOARD_LIMIT');
  }
  return fail(409, 'BOARD_EXISTS');
}
async function readBoard(env: Env, slug: string): Promise<Response> {
  const board = await env.DB.prepare(`${BOARD_ROLLUP} WHERE b.slug = ? GROUP BY b.slug`).bind(slug).first();
  if (!board) return fail(404, 'BOARD_NOT_FOUND');
  const { results } = await env.DB.prepare(`SELECT ${TRACE_COLUMNS.map(column => `t.${column}`).join(', ')}, bt.added_at FROM board_traces AS bt
    JOIN traces AS t ON t.id = bt.trace_id WHERE bt.board_slug = ? AND t.deleted_at IS NULL ORDER BY bt.added_at DESC, t.id LIMIT ${MAX_BOARD_TRACES}`).bind(slug).all();
  return json({ board, traces: results });
}
async function attachTrace(request: Request, env: Env, slug: string): Promise<Response> {
  checkLength(request, MAX_BOARD_BYTES);
  const limited = await allowed(request, env, 'link');
  if (limited) return limited;
  const board = await writableBoard(request, env, slug);
  const body = decodeJson(await readBytes(request, MAX_BOARD_BYTES)) as { id?: unknown } | null;
  const id = body?.id;
  if (typeof id !== 'string' || !isTraceId(id)) return fail(422, 'INVALID_TRACE_ID');
  const trace = await env.DB.prepare('SELECT outputs_withheld FROM traces WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ outputs_withheld: number | null }>();
  if (!trace) return fail(404, 'TRACE_NOT_FOUND');
  if (trace.outputs_withheld === null) {
    const stored = await env.BUCKET.get(`traces/${id}.json`);
    if (!stored) return fail(404, 'TRACE_NOT_FOUND');
    await env.DB.prepare(`UPDATE traces SET secrets_scrubbed = ?, values_scrubbed = ?, outputs_withheld = ?, nexus_fresh_input_tokens = ?, nexus_cache_read_tokens = ?
      WHERE id = ? AND outputs_withheld IS NULL`).bind(...factColumns(traceFacts(JSON.parse(await stored.text()) as RunGistBundle)), id).run();
  }
  if (await attachStatement(env, board, id).first()) return json({ slug, id }, 201);
  const row = await env.DB.prepare('SELECT EXISTS (SELECT 1 FROM board_traces WHERE board_slug = boards.slug AND trace_id = ?) AS present FROM boards WHERE slug = ? AND publish_token_hash = ?')
    .bind(id, slug, board.publishHash).first<{ present: number }>();
  if (!row) return fail(404, 'BOARD_NOT_FOUND');
  return row.present ? json({ slug, id }) : fail(409, 'BOARD_FULL');
}
async function detachTrace(request: Request, env: Env, slug: string, id: string): Promise<Response> {
  const limited = await allowed(request, env, 'link');
  if (limited) return limited;
  const held = validSlug(slug) ? await boardAccess(request, env, slug) : undefined;
  if (held === undefined) return fail(404, 'BOARD_NOT_FOUND');
  if (!held) {
    const manage = request.headers.get('X-Manage-Token'), trace = await env.DB.prepare('SELECT manage_token_hash FROM traces WHERE id = ?').bind(id).first<{ manage_token_hash: string }>();
    if (!manage || !/^[A-Za-z0-9_.-]{16,256}$/.test(manage) || !trace || !equalHashes(await sha256(manage), trace.manage_token_hash)) return fail(403, 'FORBIDDEN');
  }
  const removed = await env.DB.prepare('DELETE FROM board_traces WHERE board_slug = ? AND trace_id = ? RETURNING trace_id').bind(slug, id).first();
  return removed ? new Response(null, { status: 204, headers: SAFE_HEADERS }) : fail(404, 'NOT_ON_BOARD');
}
async function deleteBoard(request: Request, env: Env, slug: string): Promise<Response> {
  const limited = await allowed(request, env, 'link');
  if (limited) return limited;
  await writableBoard(request, env, slug);
  await env.DB.prepare('DELETE FROM boards WHERE slug = ?').bind(slug).run();
  return new Response(null, { status: 204, headers: SAFE_HEADERS });
}
// WHY: every stored run passed the hash-chain check when it was published, so a run on the board with a stored root counts as verified.
export async function boardCard(env: Env, slug: string): Promise<BoardCard | undefined> {
  const row = await env.DB.prepare(`${BOARD_ROLLUP} WHERE b.slug = ? GROUP BY b.slug`).bind(slug).first<{ name: string; run_count: number; nexus_fresh_input_tokens: number; nexus_cache_read_tokens: number }>();
  if (!row) return;
  const { results } = await env.DB.prepare(`SELECT t.root_hash FROM board_traces AS bt JOIN traces AS t ON t.id = bt.trace_id
    WHERE bt.board_slug = ? AND t.deleted_at IS NULL ORDER BY t.root_hash LIMIT ${MAX_BOARD_TRACES}`).bind(slug).all<{ root_hash: string }>();
  return { title: row.name, traces: row.run_count, verified: row.run_count, nexusFreshInputTokens: row.nexus_fresh_input_tokens, nexusCacheReadTokens: row.nexus_cache_read_tokens, digest: await boardDigest(slug, results.map(r => r.root_hash)) };
}
export const boardDigest = (slug: string, roots: readonly string[]): Promise<string> => sha256([`rungist.board.v1 ${slug}`, ...[...roots].sort()].join('\n'));
export function boardMeta(env: Env, slug: string): Promise<BoardRow | null> {
  return env.DB.prepare('SELECT slug, name, description FROM boards WHERE slug = ?').bind(slug).first<BoardRow>();
}
export async function boardApi(request: Request, url: URL, env: Env, id: string): Promise<Response | undefined> {
  const path = url.pathname, method = request.method;
  if (path === '/api/boards') {
    if (method === 'GET') return json({ boards: (await env.DB.prepare(`${BOARD_ROLLUP} GROUP BY b.slug ORDER BY active_at DESC, b.slug LIMIT 100`).all()).results });
    return method === 'POST' ? createBoard(request, url, env) : fail(405, 'METHOD_NOT_ALLOWED');
  }
  const board = path.match(new RegExp(`^/api/boards/(${BOARD_SLUG})$`));
  if (board) return method === 'GET' ? readBoard(env, board[1]) : method === 'DELETE' ? deleteBoard(request, env, board[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const traces = path.match(new RegExp(`^/api/boards/(${BOARD_SLUG})/traces$`));
  if (traces) return method === 'POST' ? attachTrace(request, env, traces[1]) : fail(405, 'METHOD_NOT_ALLOWED');
  const member = path.match(new RegExp(`^/api/boards/(${BOARD_SLUG})/traces/(${id})$`));
  if (member) return method === 'DELETE' ? detachTrace(request, env, member[1], member[2]) : fail(405, 'METHOD_NOT_ALLOWED');
}
