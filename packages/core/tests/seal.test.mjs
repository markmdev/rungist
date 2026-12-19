import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRAND_PETALS, digestRows, SEAL_BITS, SEAL_EXTENT, sealGeometry, sealMarkSvg, sealSvg } from '../dist/index.js';

const film = 'c5f0ce250bdae711a0b98fd1586da0033ff43bd40c70fcde8e3f7cf9afcb45db';
const flip = (digest, bit) => { const bytes = Buffer.from(digest, 'hex'); bytes[bit >> 3] ^= 0x80 >> (bit % 8); return bytes.toString('hex'); };
const numbers = path => [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);
const tickDepths = ticks => [...ticks.matchAll(/M(-?[\d.]+) (-?[\d.]+)L(-?[\d.]+) (-?[\d.]+)/g)].map(([, a, b, c, d]) => Math.hypot(a, b) - Math.hypot(c, d));

await test('a seal is cut from the digest alone: same hash, same curves; another hash, another seal', () => {
  const a = sealGeometry(film), b = sealGeometry(film);
  assert.deepEqual(a, b);
  assert.equal(sealSvg(a, { id: 's' }), sealSvg(b, { id: 's' }));
  const bytes = Buffer.from(film, 'hex');
  assert.deepEqual([a.lobes, a.petals, a.curves, a.roseCurves], [9 + bytes[0] % 8, 5 + bytes[1] % 5, 9 + bytes[5] % 5, 9 + bytes[6] % 5]);
  const seen = new Set();
  for (let i = 0; i < 64; i++) {
    const digest = Buffer.from(Array.from({ length: 32 }, (_, k) => (i * 37 + k * 101 + i * k) % 256)).toString('hex'), g = sealGeometry(digest);
    assert.ok(g.lobes >= 9 && g.lobes <= 16 && g.petals >= 5 && g.petals <= 9 && g.curves >= 9 && g.curves <= 13 && g.roseCurves >= 9 && g.roseCurves <= 13, digest);
    for (const path of [g.bandA, g.bandB, g.rose, g.ticks]) for (const n of numbers(path)) assert.ok(Number.isFinite(n) && Math.abs(n) <= SEAL_EXTENT, `${digest} leaves the seal`);
    seen.add(g.bandA + g.rose + g.ticks);
  }
  assert.equal(seen.size, 64);
  for (const bad of ['', 'abc', film.slice(1), film.toUpperCase(), `${film}0`, 'g'.repeat(64)]) assert.throws(() => sealGeometry(bad), TypeError);
});

await test('the calibration ring carries all 256 bits: one tick per bit, long for 1, short for 0', () => {
  const g = sealGeometry(film), depths = tickDepths(g.ticks);
  assert.equal(depths.length, SEAL_BITS);
  const bytes = Buffer.from(film, 'hex');
  depths.forEach((depth, i) => {
    const bit = (bytes[i >> 3] >> (7 - i % 8)) & 1, expected = (bit ? 5.4 : 2.4) + (i % 8 === 0 ? 1.5 : 0);
    assert.equal(g.bits[i], bit === 1);
    assert.ok(Math.abs(depth - expected) < 0.02, `bit ${i}: ${depth} for ${expected}`);
  });
  for (const bit of [0, 1, 77, 128, 255]) {
    const other = tickDepths(sealGeometry(flip(film, bit)).ticks);
    assert.deepEqual(other.flatMap((depth, i) => Math.abs(depth - depths[i]) > 1 ? [i] : []), [bit]);
  }
  assert.notEqual(sealGeometry(flip(film, 255)).ticks, g.ticks);
});

await test('the seal SVG is small, self-contained markup with no script, style or outside reference', () => {
  const g = sealGeometry(film), svg = sealSvg(g, { id: 'x', sweep: true });
  assert.ok(svg.length < 32_000, `${svg.length} bytes`);
  assert.doesNotMatch(svg, /<script|<style|style="|<image|<foreignObject|https?:|<text|NaN|Infinity/);
  const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids, ['x-metal', 'x-warm', 'x-cool', 'x-spec', 'x-a', 'x-b', 'x-r', 'x-cut']);
  for (const [, ref] of svg.matchAll(/(?:href="#|url\(#)([^")]+)/g)) assert.ok(ids.includes(ref), ref);
  assert.equal((svg.match(/<use href="#x-a"/g) ?? []).length, g.lobes);
  assert.equal((svg.match(/<use href="#x-b"/g) ?? []).length, g.lobes);
  assert.equal((svg.match(/<use href="#x-r"/g) ?? []).length, g.petals - 1);
  assert.ok(svg.includes(`<path class="rs-t" d="${g.ticks}"`));
  assert.ok(svg.includes('class="rs-sweep"') && !sealSvg(g, { id: 'x' }).includes('rs-sweep'));
  const quiet = sealSvg(g, { id: 'x', quiet: true, sweep: true });
  assert.ok(!quiet.includes('x-metal') && !quiet.includes('rs-sweep') && quiet.includes(g.bandA));
  assert.notEqual(sealSvg(g, { id: 'x' }), sealSvg(g, { id: 'y' }));
});

await test('the brand mark is the rose alone, and a digest prints as two rows of 32', () => {
  const mark = sealMarkSvg('m');
  assert.equal((mark.match(/<use href="#m-r"/g) ?? []).length, BRAND_PETALS - 1);
  assert.ok(mark.length < 8000 && !mark.includes('rs-t'));
  const own = sealMarkSvg('m', film), g = sealGeometry(film);
  assert.equal((own.match(/<use href="#m-r"/g) ?? []).length, g.petals - 1);
  assert.notEqual(own, mark);
  assert.notEqual(own, sealMarkSvg('m', flip(film, 71)));
  assert.equal(own, sealMarkSvg('m', flip(film, 255)));
  assert.ok(own.length < 8000 && !/NaN|Infinity/.test(own));
  assert.throws(() => sealMarkSvg('m', 'nope'), TypeError);
  assert.deepEqual(digestRows(film), [film.slice(0, 32), film.slice(32)]);
});
