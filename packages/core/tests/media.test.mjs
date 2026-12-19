import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canonicalJson, computeStepHashes, detectImageMeta, detectMediaMeta, detectVideoMeta, isVideo, makeTraceId, MAX_ASSET_BYTES, MAX_VIDEO_BYTES, maxAssetBytes, newReport, newStep, parseCodex, scanTraceForLeaks, sha256, validateAssetBytes, validateBundle, verifyBundleProvenance, zeroUsage } from '../dist/index.js';

const at = n => `2026-01-02T00:00:${String(n).padStart(2, '0')}.000Z`;
const root = '/tmp/work/repo';
const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url));
const mp4 = await fixture('tiny.mp4'), png = await fixture('tiny.png');
const still = { ...detectImageMeta(png), sha256: await sha256(png), bytes: png.length }, clip = { ...detectVideoMeta(mp4), sha256: await sha256(mp4), bytes: mp4.length };
const film = async (checkpoint, assets) => {
  const steps = [newStep(at(0), 'prompt', 'Cut the film'), { ...newStep(at(1), 'checkpoint', 'First cut'), index: 1, checkpoint: { capturedBy: 'agent', ...checkpoint } }];
  return { schemaVersion: 'rungist.v1', title: 'Film', summary: 'A clip', sessions: [{ agent: 'codex', requestedModel: 'gpt-test', provider: 'openai', startedAt: at(0), endedAt: at(1), usage: zeroUsage(), rawSha256: 'a'.repeat(64) }],
    steps, assets, redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(steps) } };
};

await test('an MP4 is read for its frame size and length; anything cut short, padded or not a movie is refused', () => {
  assert.deepEqual(detectVideoMeta(mp4), { mediaType: 'video/mp4', width: 64, height: 36, durationMs: 1000 });
  assert.deepEqual(detectMediaMeta(mp4), detectVideoMeta(mp4));
  assert.deepEqual(detectMediaMeta(png), detectImageMeta(png));
  assert.equal(detectImageMeta(mp4), undefined);
  for (const bad of [mp4.subarray(0, mp4.length - 1), Buffer.concat([mp4, Buffer.from('<html>')]), mp4.subarray(8), png, Buffer.from('ftyp'.repeat(20)), new Uint8Array(0)]) assert.equal(detectVideoMeta(bad), undefined);
  const noMovie = Buffer.from(mp4); noMovie.write('free', noMovie.indexOf('moov'), 'latin1');
  assert.equal(detectVideoMeta(noMovie), undefined);
  assert.equal(isVideo(clip), true); assert.equal(isVideo(still), false);
  assert.deepEqual([maxAssetBytes('video/mp4'), maxAssetBytes('image/png')], [MAX_VIDEO_BYTES, MAX_ASSET_BYTES]);
  assert.ok(MAX_VIDEO_BYTES > MAX_ASSET_BYTES);
});

await test('a clip checkpoint must travel with a still poster, and its bytes must match size, length and hash', async () => {
  const good = await film({ asset: still.sha256, video: clip.sha256 }, [still, clip]);
  const bytes = async hash => hash === clip.sha256 ? mp4 : hash === still.sha256 ? png : undefined;
  assert.equal((await validateBundle(good, { getAsset: bytes })).ok, true);
  for (const [checkpoint, assets] of [
    [{ video: clip.sha256 }, [clip]], [{ asset: clip.sha256 }, [clip]], [{ asset: still.sha256, video: still.sha256 }, [still]], [{ asset: still.sha256, video: 'f'.repeat(64) }, [still]],
    [{ asset: still.sha256, video: clip.sha256 }, [still, { ...clip, bytes: MAX_VIDEO_BYTES + 1 }]], [{ asset: still.sha256, video: clip.sha256 }, [{ ...still, bytes: MAX_ASSET_BYTES + 1 }, clip]],
    [{ asset: still.sha256, video: clip.sha256 }, [{ ...still, durationMs: 1000 }, clip]],
  ]) assert.deepEqual(await validateBundle(await film(checkpoint, assets)), { ok: false, error: assets.some(a => a.bytes > MAX_VIDEO_BYTES) ? 'INVALID_SCHEMA' : 'INVALID_REFERENCES' });
  const { durationMs, ...unknownLength } = clip;
  assert.equal((await validateBundle(await film({ asset: still.sha256, video: clip.sha256 }, [still, unknownLength]))).ok, false);
  assert.equal(await validateAssetBytes(clip, mp4), true);
  assert.equal(await validateAssetBytes({ ...clip, durationMs: 999 }, mp4), false);
  assert.equal(await validateAssetBytes({ ...clip, width: 65 }, mp4), false);
  assert.equal(await validateAssetBytes(clip, png), false);
  assert.equal((await validateBundle(await film({ asset: still.sha256, video: clip.sha256 }, [still, { ...clip, durationMs: 999 }]), { getAsset: bytes })).ok, false);
});

await test('Codex commands run from a scripted tool become tool calls once, and instruction files never become a prompt', async () => {
  const r = (n, type, payload) => JSON.stringify({ timestamp: at(n), type, payload });
  const said = (n, text) => r(n, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const ran = (n, id, cmd, extra = {}) => r(n, 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id, command: ['/bin/zsh', '-lc', cmd], cwd: `file://${root}`, aggregated_output: `ran ${id}`, exit_code: 0, duration: { secs: 2, nanos: 0 }, ...extra } });
  const p = await parseCodex([
    r(0, 'session_meta', { model_provider: 'openai', cli_version: '1.2' }), r(1, 'turn_context', { model: 'gpt-test', cwd: root }),
    said(2, `# AGENTS.md instructions for ${root}\n\n<INSTRUCTIONS>\nprivate house rules\n</INSTRUCTIONS>`),
    said(3, '<user_instructions>\nmore private rules\n</user_instructions>'),
    said(4, 'Cut the film.'),
    r(5, 'response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'wrap', input: 'await tools.exec_command({ cmd: "npm test" })' }),
    ran(6, 'exec-1', 'npm test'), ran(7, 'exec-2', 'ffmpeg -i in.mov out.mp4', { exit_code: 1 }),
    r(8, 'response_item', { type: 'function_call', name: 'exec_command', call_id: 'direct', arguments: JSON.stringify({ cmd: 'git status' }) }),
    ran(9, 'direct', 'git status'),
    said(10, 'Why does AGENTS.md instructions matter here?'),
  ].join('\n'));
  assert.deepEqual(p.dropped, [{ rule: 'agent-instructions', count: 2 }, { rule: 'unlisted-record', count: 1 }]);
  assert.deepEqual(p.steps.filter(s => s.prompt).map(s => s.prompt), ['Cut the film.', 'Why does AGENTS.md instructions matter here?']);
  const tools = p.steps.flatMap(s => s.tools);
  assert.deepEqual(tools.map(t => [t.name, t.input, t.output, t.exitCode, t.durationMs]), [
    ['exec_command', 'npm test', 'ran exec-1', 0, 2000], ['exec_command', 'ffmpeg -i in.mov out.mp4', 'ran exec-2', 1, 2000], ['exec_command', 'git status', 'ran direct', 0, 2000],
  ]);
  assert.doesNotMatch(JSON.stringify(p), /private|house rules|tools\.exec_command/);
});

await test('the Astra launch-film showcase is a sealed three-prompt record with playable cuts and nothing private in it', async () => {
  const home = new URL('../../../fixtures/astra-launch-film/', import.meta.url), raw = await readFile(new URL('bundle.json', home), 'utf8'), bundle = JSON.parse(raw);
  const media = new Map();
  for (const name of await readdir(new URL('media/', home))) { const bytes = await readFile(new URL(`media/${name}`, home)); media.set(await sha256(bytes), bytes); }
  const checked = await validateBundle(bundle, { getAsset: async hash => media.get(hash) });
  assert.deepEqual(checked.ok ? [] : [checked.error], []);
  assert.equal(raw, canonicalJson(bundle));
  assert.deepEqual(scanTraceForLeaks(bundle), []);
  assert.equal(await verifyBundleProvenance(bundle), true);
  assert.deepEqual(bundle.provenance.stepHashes, await computeStepHashes(bundle.steps));
  assert.match(makeTraceId(bundle.title, await sha256(raw)), /^astra-launch-video-cook-[a-z0-9-]+-[a-f0-9]{16}$/);
  const tampered = structuredClone(bundle); tampered.steps[2].prompt += ' ';
  assert.equal(await verifyBundleProvenance(tampered), false);

  assert.deepEqual(bundle.steps.map(s => s.kind), ['prompt', 'milestone', 'prompt', 'milestone', 'prompt', 'milestone']);
  const prompts = bundle.steps.filter(s => s.prompt);
  assert.equal(prompts.length, 3); assert.ok(prompts.every(s => s.promptEdited === true && s.prompt.length > 200));
  const cuts = bundle.steps.filter(s => s.checkpoint);
  assert.equal(cuts.length, 3);
  for (const step of cuts) {
    const poster = bundle.assets.find(a => a.sha256 === step.checkpoint.asset), cut = bundle.assets.find(a => a.sha256 === step.checkpoint.video);
    assert.match(step.commit.sha, /^[a-f0-9]{40}$/);
    assert.ok(poster && !isVideo(poster) && cut && isVideo(cut));
    assert.ok(cut.durationMs > 10_000 && cut.width >= 1280 && cut.bytes <= MAX_VIDEO_BYTES && poster.bytes <= MAX_ASSET_BYTES);
    assert.equal(poster.width / poster.height, cut.width / cut.height);
  }
  assert.equal(new Set(bundle.assets.map(a => a.sha256)).size, 6); assert.equal(media.size, 6);
  assert.ok(bundle.steps.flatMap(s => s.tools).length > 40);
  assert.equal(bundle.sessions.length, 1); assert.equal(bundle.sessions[0].repo, undefined);

  const privateShapes = [/\/(?:Users|home|private|var\/folders)\/[\w.-]+/, /(?:^|[\s"'=(:])~\//, /file:\/\//, /\.cache\/|node_modules\/playwright/, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, /<INSTRUCTIONS>|<user_instructions>|<environment_context>|base_instructions|developer_instructions/, /\bsk-[A-Za-z0-9]{8,}|\bghp_[A-Za-z0-9]{8,}|Bearer [A-Za-z0-9._-]{16,}/];
  const published = JSON.stringify({ ...bundle, redaction: { ...bundle.redaction, dropped: [] } });
  for (const shape of privateShapes) assert.equal(published.match(shape)?.[0], undefined, String(shape));
  for (const step of bundle.steps) for (const tool of step.tools) if (tool.withheld) assert.equal(tool.output, undefined);
});
