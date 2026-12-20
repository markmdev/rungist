#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { canonicalJson, makeTraceId, scanTraceForLeaks, sha256, validateBundle } from '@rungist/core';

const usage = `Usage: node scripts/seed-showcase.mjs --endpoint <origin> [--fixture dir] [--board slug] [--save-token file]
  Publishes a sealed showcase fixture (bundle.json plus its media) to a HowICooked server.
  RUNGIST_ADMIN_TOKEN lists the run as featured. RUNGIST_BOARD_KEY is needed with --board.
  The manage token is written to --save-token (mode 600) and never printed.`;
const { values: o } = parseArgs({ options: { endpoint: { type: 'string' }, fixture: { type: 'string' }, board: { type: 'string' }, 'save-token': { type: 'string' }, help: { type: 'boolean' } } });
if (o.help || !o.endpoint) { console.log(usage); process.exit(o.help ? 0 : 1); }

const origin = new URL(o.endpoint);
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if (origin.pathname !== '/' || (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:'))) throw new Error('The endpoint must be a bare HTTPS origin (HTTP only on loopback).');
const fixture = new URL(`${o.fixture ?? new URL('../fixtures/astra-launch-film', import.meta.url).pathname}/`, 'file://');

const raw = await readFile(new URL('bundle.json', fixture), 'utf8'), bundle = JSON.parse(raw);
const media = new Map();
for (const name of await readdir(new URL('media/', fixture))) {
  const bytes = new Uint8Array(await readFile(new URL(`media/${name}`, fixture)));
  media.set(await sha256(bytes), { name, bytes });
}
const checked = await validateBundle(bundle, { getAsset: async hash => media.get(hash)?.bytes });
if (!checked.ok) throw new Error(`The fixture failed validation: ${checked.error}`);
const leaks = scanTraceForLeaks(bundle);
if (leaks.length) throw new Error(`The fixture failed the privacy gate with ${leaks.length} findings.`);
const rootHash = await sha256(canonicalJson(bundle)), id = makeTraceId(bundle.title, rootHash);
console.log(`Fixture: ${bundle.steps.length} steps · ${bundle.assets.length} media files · 0 privacy findings\nrootHash: ${rootHash}`);

const send = async (path, init) => {
  const res = await fetch(new URL(path, origin), { ...init, redirect: 'error', signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  return { status: res.status, body: res.headers.get('Content-Type')?.includes('application/json') ? JSON.parse(text) : {} };
};
for (const asset of bundle.assets) {
  const file = media.get(asset.sha256), put = await send(`/api/assets/${asset.sha256}`, { method: 'PUT', headers: { 'Content-Type': asset.mediaType }, body: file.bytes });
  if (![201, 204].includes(put.status)) throw new Error(`Uploading ${file.name} failed (HTTP ${put.status} ${put.body.error ?? ''}).`);
  console.log(`${put.status === 201 ? 'Uploaded' : 'Already stored'} ${file.name} · ${asset.mediaType} · ${asset.bytes.toLocaleString('en-US')} bytes`);
}
const admin = process.env.RUNGIST_ADMIN_TOKEN, boardKey = process.env.RUNGIST_BOARD_KEY;
if (o.board && !boardKey) throw new Error('--board needs RUNGIST_BOARD_KEY.');
const published = await send('/api/traces', { method: 'POST', body: canonicalJson(bundle), headers: { 'Content-Type': 'application/json', ...(admin ? { 'X-Admin-Token': admin } : {}), ...(o.board ? { 'X-Board-Slug': o.board, 'X-Board-Token': boardKey } : {}) } });
const url = new URL(`/t/${id}`, origin).href;
let attached;
if (published.status === 409 && published.body.error === 'TRACE_EXISTS') {
  console.log(`Already published: ${url}`);
  if (o.board) {
    const linked = await send(`/api/boards/${encodeURIComponent(o.board)}/traces`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Token': boardKey }, body: JSON.stringify({ id }) });
    if ([200, 201].includes(linked.status) && linked.body.id === id) attached = linked.body.slug;
  }
} else {
  if (published.status !== 201 || published.body.id !== id || published.body.rootHash !== rootHash) throw new Error(`Publishing failed (HTTP ${published.status} ${published.body.error ?? ''}).`);
  attached = published.body.board?.slug;
  if (o['save-token']) await writeFile(o['save-token'], `${published.body.manageToken}\n`, { mode: 0o600 });
  console.log(`${url}\n${admin ? 'Listed as featured.' : 'Unlisted: set RUNGIST_ADMIN_TOKEN to feature it.'}\nManage token: ${o['save-token'] ? `saved to ${o['save-token']}` : 'not saved (pass --save-token to keep it)'}`);
}
if (o.board && attached !== o.board) {
  console.error('The run was published, but the server did not add it to the board.');
  process.exitCode = 1;
} else if (o.board) console.log(`On board ${o.board}.`);
