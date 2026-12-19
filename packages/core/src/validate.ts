import { registerGithubClaims } from './github.js';
import { MAX_ASSETS, MAX_BUNDLE_BYTES, MAX_DIFF_BYTES, MAX_STEPS, MAX_TOOL_IO_BYTES, MAX_VIDEO_BYTES, byteLength, detectMediaMeta, isVideo, maxAssetBytes } from './limits.js';
import { canonicalJson, sha256, verifyBundleProvenance } from './provenance.js';
import { scanTextForSecrets } from './redact.js';
import type { Asset, RunGistBundle } from './schema.js';

type Check = (v: unknown) => boolean;
const str: Check = v => typeof v === 'string' && scanTextForSecrets(v).ok;
const nonempty: Check = v => str(v) && (v as string).trim().length > 0;
const integer: Check = v => Number.isSafeInteger(v);
const natural: Check = v => integer(v) && (v as number) >= 0;
const range = (min: number, max: number): Check => v => natural(v) && (v as number) >= min && (v as number) <= max;
const one = (...values: unknown[]): Check => v => values.includes(v);
const list = (item: Check, max = Infinity): Check => v => Array.isArray(v) && v.length <= max && Array.from(v).every(item);
const obj = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => v => {
  if (!v || typeof v !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(v))) return false;
  const o = v as Record<string, unknown>;
  return Object.keys(required).every(k => Object.hasOwn(o, k) && required[k](o[k])) && Object.keys(o).every(k => Object.hasOwn(required, k) || (Object.hasOwn(optional, k) && optional[k](o[k])));
};
const match = (regex: RegExp): Check => v => typeof v === 'string' && regex.test(v);
const hash = match(/^[0-9a-f]{64}$/);
const gitSha = match(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const bounded = (n: number): Check => v => str(v) && byteLength(v as string) <= n;
const date: Check = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
export function isSafeRepoUrl(v: unknown): v is string {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v) || /[\x00-\x20\\]/.test(v) || !str(v)) return false;
  try { const u = new URL(v); return !!u.hostname && !u.username && !u.password && !u.search && !u.hash && scanTextForSecrets(decodeURIComponent(v)).ok; } catch (error) { if (error instanceof TypeError || error instanceof URIError) return false; throw error; }
}
const usage = obj({ calls: natural, freshInputTokens: natural, cacheReadTokens: natural, outputTokens: natural, reasoningTokens: natural });
const session = obj({ agent: one('codex', 'claude-code', 'aider', 'gemini', 'generic-jsonl'), provider: nonempty, requestedModel: nonempty, startedAt: date, endedAt: date, rawSha256: hash, usage }, {
  backends: range(1, Number.MAX_SAFE_INTEGER), cliVersion: nonempty, repo: obj({ url: isSafeRepoUrl, branch: nonempty, startCommit: gitSha }),
  unreportedUsage: list(one('calls', 'freshInputTokens', 'cacheReadTokens', 'outputTokens', 'reasoningTokens'), 5), inputTokens: natural,
  reportedModels: list(nonempty), routedModels: list(nonempty), timeSource: one('file', 'local-clock'),
});
const tool = obj({ name: nonempty, category: one('shell', 'file', 'search', 'web', 'image', 'mcp', 'other'), input: bounded(MAX_TOOL_IO_BYTES) }, {
  output: bounded(MAX_TOOL_IO_BYTES), truncated: one(true), withheld: one('outside-workspace', 'publisher'), exitCode: integer, durationMs: natural,
});
const asset = obj({ sha256: hash, mediaType: one('image/png', 'image/jpeg', 'image/webp', 'video/mp4'), bytes: range(1, MAX_VIDEO_BYTES), width: range(1, 0x7fffffff), height: range(1, 0x7fffffff) }, { durationMs: range(1, 86_400_000) });
const count = obj({ rule: nonempty, count: range(1, Number.MAX_SAFE_INTEGER) });
const filePath: Check = v => nonempty(v) && !/^(?:[\\/]|~[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/.test(v as string);
const step = obj({ index: natural, session: natural, kind: one('prompt', 'milestone', 'checkpoint'), title: nonempty, startedAt: date, endedAt: date, messages: list(str), tools: list(tool), usage }, {
  prompt: str, promptEdited: one(true),
  commit: obj({ sha: gitSha, message: str, committedAt: date }),
  changes: obj({ source: one('git', 'tool', 'heredoc'), files: list(obj({ path: filePath, status: one('added', 'modified', 'deleted'), additions: natural, deletions: natural }, { diff: v => nonempty(v) && bounded(MAX_DIFF_BYTES)(v) })) }),
  checkpoint: obj({ capturedBy: one('agent', 'rungist-checkpoint', 'backfill') }, { asset: hash, video: hash, caption: str, tests: obj({ status: one('pass', 'fail'), summary: str }) }),
});
const bundleSchema = obj({ schemaVersion: one('rungist.v1'), title: nonempty, summary: str, sessions: list(session), steps: list(step, MAX_STEPS), assets: list(asset, MAX_ASSETS),
  redaction: obj({ engineVersion: nonempty, dropped: list(count), withheldOutputs: natural, replaced: list(count), reviewedByPublisher: one(true, false) }),
  provenance: obj({ algorithm: one('sha256-chain-v1'), stepHashes: list(hash, MAX_STEPS) }),
}, { playbook: obj({ writtenBy: one('agent', 'publisher'), markdown: str }) });

export async function validateAssetBytes(asset: Asset, bytes: Uint8Array): Promise<boolean> {
  const m = detectMediaMeta(bytes);
  return !!m && bytes.length === asset.bytes && m.mediaType === asset.mediaType && m.width === asset.width && m.height === asset.height && m.durationMs === asset.durationMs && await sha256(bytes) === asset.sha256;
}
export async function validateBundle(value: unknown, options: { expectedRootHash?: string; getAsset?: (hash: string, asset: Asset) => Promise<Uint8Array | undefined> } = {}): Promise<{ ok: true; bundle: RunGistBundle } | { ok: false; error: string }> {
  if (!bundleSchema(value)) return { ok: false, error: 'INVALID_SCHEMA' };
  const b = value as RunGistBundle;
  const ids = new Set(b.assets.map(a => a.sha256)), clips = new Set(b.assets.filter(isVideo).map(a => a.sha256));
  // WHY: a clip always travels with a still poster, so cards, previews and compare keep working on any device.
  if (b.assets.some(a => a.bytes > maxAssetBytes(a.mediaType) || (a.durationMs !== undefined) !== isVideo(a)) || b.steps.some(s => (s.checkpoint?.asset && clips.has(s.checkpoint.asset)) || (s.checkpoint?.video && (!clips.has(s.checkpoint.video) || !s.checkpoint.asset)))) return { ok: false, error: 'INVALID_REFERENCES' };
  if (!b.sessions.length || ids.size !== b.assets.length || b.sessions.some(s => Date.parse(s.startedAt) > Date.parse(s.endedAt)) || b.steps.some((s, i) =>
    s.index !== i || s.session >= b.sessions.length || Date.parse(s.startedAt) > Date.parse(s.endedAt) ||
    (s.promptEdited && s.prompt === undefined) || (s.checkpoint?.asset && !ids.has(s.checkpoint.asset)) ||
    s.changes?.files.length === 0 || s.tools.some(t => t.withheld && t.output !== undefined))) return { ok: false, error: 'INVALID_REFERENCES' };
  const canonical = canonicalJson(b);
  if (byteLength(canonical) > MAX_BUNDLE_BYTES) return { ok: false, error: 'BUNDLE_TOO_LARGE' };
  if (!scanTextForSecrets(canonical).ok) return { ok: false, error: 'SECRET_DETECTED' };
  if (!await verifyBundleProvenance(b, options.expectedRootHash)) return { ok: false, error: 'INVALID_PROVENANCE' };
  if (options.getAsset) for (const descriptor of b.assets) {
    const bytes = await options.getAsset(descriptor.sha256, descriptor);
    if (!bytes || !await validateAssetBytes(descriptor, bytes)) return { ok: false, error: 'INVALID_ASSET' };
  }
  registerGithubClaims(b);
  return { ok: true, bundle: b };
}
