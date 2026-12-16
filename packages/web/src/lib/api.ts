import { canonicalJson, isTraceId } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';

export interface Featured { id: string; title: string; summary: string; step_count: number; checkpoint_count: number; commit_count: number; fresh_input_tokens: number; cache_read_tokens: number; output_tokens: number }
export interface Published { id: string; rootHash: string; manageToken: string }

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
export async function loadAsset(sha256: string): Promise<Uint8Array | undefined> {
  const res = await fetch(`/a/${sha256}`);
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : undefined;
}
export async function publishTrace(bundle: RunGistBundle): Promise<{ ok: true; trace: Published } | { ok: false; status: number; code: string }> {
  const res = await fetch('/api/traces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: canonicalJson(bundle) });
  const body = await res.json().catch((error: unknown) => { if (error instanceof SyntaxError) return {}; throw error; }) as Partial<Published> & { error?: string };
  if (res.status === 201 && typeof body.id === 'string' && isTraceId(body.id) && typeof body.rootHash === 'string' && typeof body.manageToken === 'string') return { ok: true, trace: { id: body.id, rootHash: body.rootHash, manageToken: body.manageToken } };
  return { ok: false, status: res.status, code: typeof body.error === 'string' ? body.error : 'UNEXPECTED_RESPONSE' };
}
export async function deleteTrace(id: string, manageToken: string): Promise<boolean> {
  const res = await fetch(`/api/traces/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${manageToken}` } });
  return res.status === 204;
}
const key = (id: string): string => `rungist.manage.${id}`;
export const manageTokens = {
  get(id: string): string | undefined { try { return sessionStorage.getItem(key(id)) ?? undefined; } catch (error) { if (error instanceof DOMException) return; throw error; } },
  set(id: string, token: string): void { try { sessionStorage.setItem(key(id), token); } catch (error) { if (!(error instanceof DOMException)) throw error; } },
  clear(id: string): void { try { sessionStorage.removeItem(key(id)); } catch (error) { if (!(error instanceof DOMException)) throw error; } },
};
export const publishErrors: Record<string, string> = {
  SECRET_DETECTED: 'The server found something shaped like a key. Add it under “Also remove” and try again.',
  TRACE_EXISTS: 'This exact run is already published. Change the title or summary to publish a separate copy.',
  RATE_LIMITED: 'Too many publishes from this network in the last minute. Wait a moment and try again.',
  TOO_LARGE: 'The scrubbed run is over the 1.5 MB limit.',
  BUNDLE_TOO_LARGE: 'The scrubbed run is over the 1.5 MB limit. Publish it with the CLI from your repo instead.',
  STORAGE_LIMIT: 'Anonymous publishing is paused because storage is full.',
};
