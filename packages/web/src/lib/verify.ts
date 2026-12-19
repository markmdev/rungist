import { canonicalJson, computeStepHashes, makeTraceId, sha256, validateAssetBytes } from '@rungist/core';
import type { Asset, RunGistBundle } from '@rungist/core';

export interface Link { expected: string | undefined; actual: string; ok: boolean }
export interface ChainResult { links: Link[]; root: string; linkMatches: boolean | undefined; brokenAt: number; ok: boolean }

export async function verifyChain(bundle: RunGistBundle, id?: string, servedBytes?: string): Promise<ChainResult> {
  const actual = await computeStepHashes(bundle.steps), expected = bundle.provenance.stepHashes;
  const links = actual.map((hash, i) => ({ expected: expected[i], actual: hash, ok: expected[i] === hash }));
  const root = await sha256(servedBytes ?? canonicalJson(bundle));
  const linkMatches = id === undefined ? undefined : makeTraceId(bundle.title, root) === id;
  const first = links.findIndex(l => !l.ok);
  const brokenAt = first >= 0 ? first : expected.length !== actual.length ? Math.min(expected.length, actual.length) : -1;
  return { links, root, linkMatches, brokenAt, ok: brokenAt < 0 && linkMatches !== false };
}
export function tamperStep(bundle: RunGistBundle, index: number): RunGistBundle {
  const copy = structuredClone(bundle), title = copy.steps[index].title;
  const at = Math.max(0, title.search(/[a-z]/i)), was = title[at];
  const swap = was === 'x' ? 'y' : was === 'X' ? 'Y' : /[A-Z]/.test(was) ? 'X' : 'x';
  copy.steps[index].title = title.slice(0, at) + swap + title.slice(at + 1);
  return copy;
}
export const tamperTarget = (bundle: RunGistBundle): number => Math.min(4, bundle.steps.length - 1);

export interface ImageCheck { total: number; bad: string[]; unread: number }
export async function verifyAssets(bundle: RunGistBundle, read: (sha256: string, asset: Asset) => Promise<Uint8Array | undefined>): Promise<ImageCheck> {
  const bad: string[] = [];
  let unread = 0;
  for (const asset of bundle.assets) {
    const bytes = await read(asset.sha256, asset).catch((error: unknown) => { if (error instanceof TypeError) return undefined; throw error; });
    if (!bytes) unread++;
    if (!bytes || !await validateAssetBytes(asset, bytes)) bad.push(asset.sha256);
  }
  return { total: bundle.assets.length, bad, unread };
}
