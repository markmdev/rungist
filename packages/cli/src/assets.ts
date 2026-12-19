import type { Dirent } from "node:fs";

import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MAX_VIDEO_BYTES, detectMediaMeta, maxAssetBytes, sha256, validateAssetBytes } from '@rungist/core';
import type { Asset, RunStep } from '@rungist/core';
import { CliError, isCommit, isErrno } from './git.js';

export interface Checkpoint {
  sha: string; timestamp: string; caption: string; asset?: Asset; video?: Asset;
  tests?: NonNullable<RunStep['checkpoint']>['tests'];
}
export type Assets = Map<string, { descriptor: Asset; bytes: Uint8Array<ArrayBuffer> }>;
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
export async function assetFrom(path: string, kind: 'image' | 'video' = 'image') {
  const info = await stat(path), limit = maxAssetBytes(kind === 'video' ? 'video/mp4' : 'image/png');
  if (!info.isFile() || info.size > limit) throw new CliError(kind === 'video' ? 'Video must be a regular file no larger than 8 MiB.' : 'Image must be a regular file no larger than 1 MiB.');
  const bytes = new Uint8Array(await readFile(path)), meta = detectMediaMeta(bytes);
  if (!meta || (meta.mediaType === 'video/mp4') !== (kind === 'video')) throw new CliError(kind === 'video' ? 'Video must be a valid MP4 with a video track.' : 'Image must be a valid PNG, JPEG, or WebP.');
  return { descriptor: { ...meta, sha256: await sha256(bytes), bytes: bytes.length }, bytes };
}
export async function storage(repo: string, create: boolean): Promise<string> {
  let dir = repo;
  for (const part of ['.rungist', 'checkpoints']) {
    dir = join(dir, part);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new CliError('Checkpoint storage must not be a symbolic link.');
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error;
      if (create) await mkdir(dir, { mode: 0o700, recursive: true });
    }
  }
  return dir;
}
export async function storeAsset(dir: string, asset: Awaited<ReturnType<typeof assetFrom>>): Promise<void> {
  const path = join(dir, asset.descriptor.sha256);
  try { await writeFile(path, asset.bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (!isErrno(error, 'EEXIST')) throw error;
    await loadAsset(dir, asset.descriptor);
  }
}
async function loadAsset(dir: string, descriptor: Asset): Promise<Uint8Array<ArrayBuffer>> {
  if (!/^[a-f0-9]{64}$/.test(descriptor.sha256)) throw new CliError('Invalid checkpoint image hash.');
  const path = join(dir, descriptor.sha256), info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_VIDEO_BYTES || !inside(dir, await realpath(path))) throw new CliError('Invalid checkpoint image path.');
  const bytes = new Uint8Array(await readFile(path));
  if (!await validateAssetBytes(descriptor, bytes)) throw new CliError('Checkpoint image failed integrity checks.');
  return bytes;
}
export async function readCheckpoints(repo: string, assets: Assets): Promise<Checkpoint[]> {
  const dir = await storage(repo, false);
  let entries: Dirent[];
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) { if (isErrno(error, 'ENOENT')) return []; throw error; }
  const checkpoints: Checkpoint[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const path = resolve(dir, entry.name);
    if ((await stat(path)).size > 16384) throw new CliError('Checkpoint metadata exceeds 16 KiB.');
    const value = JSON.parse(await readFile(path, 'utf8')) as Checkpoint | null;
    if (!value || !isCommit(value.sha) || typeof value.caption !== 'string' || typeof value.timestamp !== 'string' || !Number.isFinite(Date.parse(value.timestamp)) || (value.tests && (!['pass', 'fail'].includes(value.tests.status) || typeof value.tests.summary !== 'string'))) throw new CliError('Invalid checkpoint metadata.');
    value.timestamp = new Date(value.timestamp).toISOString();
    for (const media of [value.asset, value.video]) if (media) assets.set(media.sha256, { descriptor: media, bytes: await loadAsset(dir, media) });
    checkpoints.push(value);
  }
  return checkpoints.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
