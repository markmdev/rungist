import { scanTextForSecrets, sha256 } from '@rungist/core';
import type { Env } from './platform.js';

const BUCKET_MS = 60_000;
const limits = { trace: 10, asset: 60, board: 6, link: 60 } as const;
export const SAFE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
export function json(value: unknown, status = 200, extra?: Record<string, string>): Response {
  return Response.json(value, { status, headers: { ...SAFE_HEADERS, ...extra } });
}
export const fail = (status: number, error: string) => json({ error }, status);

export function checkLength(request: Request, limit: number): void {
  const declared = request.headers.get('Content-Length');
  if (declared === null) return;
  if (!/^\d+$/.test(declared)) throw new RequestError(400, 'INVALID_CONTENT_LENGTH');
  if (Number(declared) > limit) throw new RequestError(413, 'TOO_LARGE');
}
export async function readBytes(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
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
export function decodeJson(bytes: Uint8Array): unknown {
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
export async function allowed(request: Request, env: Env, route: keyof typeof limits): Promise<Response | undefined> {
  const now = Date.now(), bucket = Math.floor(now / BUCKET_MS), limit = limits[route];
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const key = await sha256(`${env.IP_HASH_SALT ?? env.ADMIN_TOKEN ?? ''}\0${route}\0${ip}`);
  const row = await env.DB.prepare(`INSERT INTO rate_limits (ip_hash, bucket, count) VALUES (?, ?, 1)
    ON CONFLICT(ip_hash, bucket) DO UPDATE SET count = count + 1 WHERE count < ? RETURNING count`).bind(key, bucket, limit).first<{ count: number }>();
  if (!row) return json({ error: 'RATE_LIMITED' }, 429, { 'Retry-After': String(Math.ceil((BUCKET_MS - now % BUCKET_MS) / 1000)) });
  if (row.count === 1 && Math.random() < 0.02) await env.DB.prepare('DELETE FROM rate_limits WHERE bucket < ?').bind(bucket - 60).run();
}
export function equalHashes(a: string, b: string): boolean {
  let result = a.length ^ b.length;
  for (let i = 0; i < 64; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
export async function admin(request: Request, env: Env): Promise<boolean> {
  const candidate = request.headers.get('X-Admin-Token');
  if (!env.ADMIN_TOKEN || !candidate || candidate.length > 1024) return false;
  return equalHashes(await sha256(candidate), await sha256(env.ADMIN_TOKEN));
}
export interface ByteRange { offset: number; length: number }
// WHY: a video element asks for the file in pieces, so one byte range is honoured and anything unreadable falls back to the whole file.
export function byteRange(header: string | null, size: number): ByteRange | 'unsatisfiable' | undefined {
  const m = header?.match(/^bytes=(\d{0,15})-(\d{0,15})$/);
  if (!m || (!m[1] && !m[2])) return;
  if (!m[1]) { const length = Math.min(size, Number(m[2])); return length > 0 ? { offset: size - length, length } : 'unsatisfiable'; }
  const start = Number(m[1]), end = m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  return start < size && start <= end ? { offset: start, length: end - start + 1 } : 'unsatisfiable';
}
