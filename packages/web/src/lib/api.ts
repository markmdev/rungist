import { canonicalJson, isTraceId } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';

export interface Featured { id: string; title: string; summary: string; step_count: number; checkpoint_count: number; commit_count: number; fresh_input_tokens: number; cache_read_tokens: number; output_tokens: number; nexus_fresh_input_tokens?: number | null; nexus_cache_read_tokens?: number | null; primary_asset?: string | null }
export interface Published { id: string; rootHash: string; manageToken?: string; board?: string }

export async function listFeatured(): Promise<Featured[]> {
  const res = await fetch('/api/traces', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json() as { traces?: unknown };
  return Array.isArray(body.traces) ? body.traces.filter((t): t is Featured => !!t && typeof t.id === 'string' && isTraceId(t.id) && typeof t.title === 'string') : [];
}
export async function loadTrace(id: string): Promise<string | undefined> {
  if (!isTraceId(id)) return;
  const res = await fetch(`/t/${id}.json`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}
const playbooks = new Map<string, Promise<string | undefined>>();
export function loadMarkdown(id: string): Promise<string | undefined> {
  const cached = playbooks.get(id);
  if (cached) return cached;
  const request = fetch(`/t/${id}.md`).then(res => res.ok ? res.text() : undefined, (error: unknown) => { if (error instanceof TypeError) return undefined; throw error; });
  playbooks.set(id, request);
  return request;
}
// WHY: stills keep their content-addressed link, which every published run already uses; clips are served per run with byte ranges.
export async function loadAsset(sha256: string, clipOf?: string): Promise<Uint8Array | undefined> {
  const res = await fetch(clipOf ? `/t/${clipOf}/media/${sha256}` : `/a/${sha256}`);
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : undefined;
}
export interface BoardTarget { slug: string; key: string }
type Refusal = { ok: false; status: number; code: string };
const refusal = async (res: Response): Promise<Refusal> => {
  const body = await res.json().catch((error: unknown) => { if (error instanceof SyntaxError) return {}; throw error; }) as { error?: unknown };
  return { ok: false, status: res.status, code: typeof body.error === 'string' ? body.error : 'UNEXPECTED_RESPONSE' };
};
const boardHeaders = (board: BoardTarget | undefined): Record<string, string> => board ? { 'X-Board-Slug': board.slug, 'X-Board-Token': board.key } : {};
export async function publishTrace(bundle: RunGistBundle, board?: BoardTarget): Promise<{ ok: true; trace: Published } | Refusal> {
  const res = await fetch('/api/traces', { method: 'POST', headers: { 'Content-Type': 'application/json', ...boardHeaders(board) }, body: canonicalJson(bundle) });
  if (res.status !== 201) return refusal(res);
  const body = await res.json() as Partial<Published> & { board?: { slug?: unknown } };
  if (typeof body.id !== 'string' || !isTraceId(body.id) || typeof body.rootHash !== 'string' || typeof body.manageToken !== 'string') return { ok: false, status: res.status, code: 'UNEXPECTED_RESPONSE' };
  return { ok: true, trace: { id: body.id, rootHash: body.rootHash, manageToken: body.manageToken, ...(board && body.board?.slug === board.slug ? { board: board.slug } : {}) } };
}
export async function deleteTrace(id: string, manageToken: string): Promise<boolean> {
  const res = await fetch(`/api/traces/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${manageToken}` } });
  return res.status === 204;
}
const stored = {
  get(key: string): string | undefined { try { return sessionStorage.getItem(key) ?? undefined; } catch (error) { if (error instanceof DOMException) return; throw error; } },
  set(key: string, value: string): void { try { sessionStorage.setItem(key, value); } catch (error) { if (!(error instanceof DOMException)) throw error; } },
  clear(key: string): void { try { sessionStorage.removeItem(key); } catch (error) { if (!(error instanceof DOMException)) throw error; } },
  keys(prefix: string): string[] { try { return Object.keys(sessionStorage).filter(key => key.startsWith(prefix)).sort(); } catch (error) { if (error instanceof DOMException) return []; throw error; } },
};
const MANAGE = 'rungist.manage.', BOARD = 'rungist.board.';
export const manageTokens = {
  get: (id: string): string | undefined => stored.get(MANAGE + id),
  set: (id: string, token: string): void => stored.set(MANAGE + id, token),
  clear: (id: string): void => stored.clear(MANAGE + id),
};
export interface HeldBoard extends BoardTarget { name: string }
const heldBoard = (slug: string): HeldBoard | undefined => {
  const raw = stored.get(BOARD + slug);
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as Partial<HeldBoard>;
    return typeof value.key === 'string' && BOARD_KEY.test(value.key) && typeof value.name === 'string' ? { slug, key: value.key, name: value.name } : undefined;
  } catch (error) { if (error instanceof SyntaxError) return; throw error; }
};
export const boardKeys = {
  get: heldBoard,
  set: (board: HeldBoard): void => stored.set(BOARD + board.slug, JSON.stringify({ key: board.key, name: board.name })),
  clear: (slug: string): void => stored.clear(BOARD + slug),
  list: (): HeldBoard[] => stored.keys(BOARD).flatMap(key => heldBoard(key.slice(BOARD.length)) ?? []),
};

export const BOARD_KEY = /^rgb_[a-f0-9]{64}$/;
export const BOARD_SLUG = /^(?=.{3,48}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function boardSlug(value: string): string | undefined {
  const text = value.trim(), slug = text.match(/\/b\/([a-z0-9-]+)\/?(?:[?#].*)?$/)?.[1] ?? text;
  return BOARD_SLUG.test(slug) ? slug : undefined;
}
export interface BoardSummary {
  slug: string; name: string; description: string; owner_label: string | null; created_at: string; active_at: string; run_count: number; step_count: number; commit_count: number;
  secrets_scrubbed: number; values_scrubbed: number; outputs_withheld: number; nexus_fresh_input_tokens: number; nexus_cache_read_tokens: number; nexus_run_count: number;
}
export interface BoardRun {
  id: string; root_hash: string; title: string; summary: string; step_count: number; commit_count: number; fresh_input_tokens: number; cache_read_tokens: number; output_tokens: number;
  secrets_scrubbed: number | null; values_scrubbed: number | null; outputs_withheld: number | null; nexus_fresh_input_tokens: number | null; nexus_cache_read_tokens: number | null; received_at: string; added_at: string; sessions_json?: string | null; repo_url?: string | null;
}
export interface BoardDetail { board: BoardSummary; runs: BoardRun[] }
const isBoard = (b: unknown): b is BoardSummary => !!b && typeof (b as BoardSummary).slug === 'string' && BOARD_SLUG.test((b as BoardSummary).slug) && typeof (b as BoardSummary).name === 'string' && typeof (b as BoardSummary).run_count === 'number';
export async function listBoards(): Promise<BoardSummary[]> {
  const res = await fetch('/api/boards', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json() as { boards?: unknown };
  return Array.isArray(body.boards) ? body.boards.filter(isBoard) : [];
}
export async function loadBoard(slug: string): Promise<BoardDetail | undefined> {
  const res = await fetch(`/api/boards/${slug}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json() as { board?: unknown; traces?: unknown };
  if (!isBoard(body.board) || !Array.isArray(body.traces)) throw new Error('Unexpected board response');
  return { board: body.board, runs: body.traces.filter((t): t is BoardRun => !!t && typeof t.id === 'string' && isTraceId(t.id) && typeof t.title === 'string' && typeof t.root_hash === 'string') };
}
export interface NewBoard { name: string; description: string; ownerLabel: string }
export async function createBoard(input: NewBoard): Promise<{ ok: true; board: HeldBoard } | Refusal> {
  const res = await fetch('/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: input.name, description: input.description, ...(input.ownerLabel.trim() ? { ownerLabel: input.ownerLabel } : {}) }) });
  if (res.status !== 201) return refusal(res);
  const body = await res.json() as { slug?: unknown; publishToken?: unknown };
  if (typeof body.slug !== 'string' || !BOARD_SLUG.test(body.slug) || typeof body.publishToken !== 'string' || !BOARD_KEY.test(body.publishToken)) return { ok: false, status: res.status, code: 'UNEXPECTED_RESPONSE' };
  return { ok: true, board: { slug: body.slug, key: body.publishToken, name: input.name.trim().replace(/\s+/g, ' ') } };
}
export async function attachTrace(board: BoardTarget, id: string): Promise<{ ok: true } | Refusal> {
  const res = await fetch(`/api/boards/${board.slug}/traces`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Token': board.key }, body: JSON.stringify({ id }) });
  return res.ok ? { ok: true } : refusal(res);
}
export async function detachTrace(slug: string, id: string, held: { boardKey?: string; manageToken?: string }): Promise<boolean> {
  const res = await fetch(`/api/boards/${slug}/traces/${id}`, { method: 'DELETE', headers: { ...(held.boardKey ? { 'X-Board-Token': held.boardKey } : {}), ...(held.manageToken ? { 'X-Manage-Token': held.manageToken } : {}) } });
  return res.status === 204;
}
export async function deleteBoard(board: BoardTarget): Promise<boolean> {
  const res = await fetch(`/api/boards/${board.slug}`, { method: 'DELETE', headers: { 'X-Board-Token': board.key } });
  return res.status === 204;
}
export const publishErrors: Record<string, string> = {
  SECRET_DETECTED: 'The server found something shaped like a key. Add it under “Also remove” and try again.',
  UNSCRUBBED_CONTENT: 'The server found a value that still looks private. Add it under “Also remove” and try again. Nothing was published.',
  TRACE_EXISTS: 'This exact run is already published. Change the title or summary to publish a separate copy.',
  RATE_LIMITED: 'Too many publishes from this network in the last minute. Wait a moment and try again.',
  TOO_LARGE: 'The scrubbed run is over the 1.5 MB limit.',
  BUNDLE_TOO_LARGE: 'The scrubbed run is over the 1.5 MB limit. Publish it with the CLI from your repo instead.',
  STORAGE_LIMIT: 'Anonymous publishing is paused because storage is full.',
  BOARD_NOT_FOUND: 'No board has that slug. Nothing was published.',
  FORBIDDEN: 'That publish key does not open this board. Nothing was published.',
  BOARD_FULL: 'This board already holds 500 runs. Nothing was published.',
};
export const boardErrors: Record<string, string> = {
  INVALID_BOARD: 'A board needs a name of up to 80 characters and a description of up to 280. Neither may hold anything shaped like a key.',
  SECRET_DETECTED: 'The name or description holds something shaped like a key. Remove it and try again.',
  RATE_LIMITED: 'Too many boards from this network in the last minute. Wait a moment and try again.',
  BOARD_LIMIT: 'This server has reached its board limit.',
  BOARD_EXISTS: 'A board with that address already exists. Change the name slightly.',
};
