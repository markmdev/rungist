import type { RunGistBundle, RunStep } from './schema.js';

export function canonicalJson(value: unknown): string {
  const active = new Set<object>();
  function serialize(v: unknown): string {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
    if (typeof v !== 'object' || v === null || active.has(v)) throw new TypeError('Not canonical JSON');
    active.add(v);
    try {
      if (Array.isArray(v)) return '[' + Array.from(v, serialize).join(',') + ']';
      if (![null, Object.prototype].includes(Object.getPrototypeOf(v))) throw new TypeError('Expected plain object');
      const o = v as Record<string, unknown>;
      return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + serialize(o[k])).join(',') + '}';
    } finally { active.delete(v); }
  }
  return serialize(value);
}
export async function sha256(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}
export async function computeStepHashes(steps: readonly RunStep[]): Promise<string[]> {
  let previous = '0'.repeat(64);
  const hashes: string[] = [];
  for (const step of steps) { previous = await sha256(previous + canonicalJson(step)); hashes.push(previous); }
  return hashes;
}
export async function computeRootHash(bundle: RunGistBundle): Promise<string> {
  return sha256(canonicalJson({ ...bundle, provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(bundle.steps) } }));
}
export async function verifyBundleProvenance(bundle: RunGistBundle, expectedRootHash?: string): Promise<boolean> {
  try {
    if (bundle.provenance.algorithm !== 'sha256-chain-v1') return false;
    const hashes = await computeStepHashes(bundle.steps);
    if (canonicalJson(hashes) !== canonicalJson(bundle.provenance.stepHashes)) return false;
    return expectedRootHash === undefined || await sha256(canonicalJson(bundle)) === expectedRootHash;
  } catch (error) { if (error instanceof TypeError || error instanceof RangeError) return false; throw error; }
}
export const isTraceId = (value: string): boolean => /^[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{16}$/.test(value);
export function makeTraceId(title: string, rootHash: string): string {
  if (!/^[a-f0-9]{64}$/.test(rootHash)) throw new TypeError('Invalid root hash');
  const slug = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '') || 'trace';
  return `${slug}-${rootHash.slice(0, 16)}`;
}
export function parseTraceUrl(value: string): { origin: string; id: string } | undefined {
  let url: URL;
  try { url = new URL(value); } catch (error) { if (error instanceof TypeError) return; throw error; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) return;
  const id = url.pathname.match(/^\/t\/([^/]+?)(?:\.(?:json|md))?\/?$/)?.[1];
  return id && isTraceId(id) ? { origin: url.origin, id } : undefined;
}
