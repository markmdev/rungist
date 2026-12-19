import type { Asset } from './schema.js';
export const MAX_BUNDLE_BYTES = 1_500_000;
export const MAX_STEPS = 400;
export const MAX_TOOL_IO_BYTES = 4096;
export const MAX_ASSETS = 24;
export const MAX_ASSET_BYTES = 1_048_576;
export const MAX_VIDEO_BYTES = 8_388_608;
export const MAX_DIFF_BYTES = 12_000;
export const MAX_GLOBAL_R2_BYTES = 5_000_000_000;
export const MAX_BROWSER_SESSION_BYTES = 50_000_000;
const encoder = new TextEncoder();
export const byteLength = (s: string): number => encoder.encode(s).length;
export function truncateBytes(s: string, max: number): string {
  const bytes = encoder.encode(s);
  if (bytes.length <= max) return s;
  while ((bytes[max] & 0xc0) === 0x80) max--;
  return new TextDecoder().decode(bytes.subarray(0, max));
}
type Meta = Pick<Asset, 'mediaType' | 'width' | 'height' | 'durationMs'>;
export const isVideo = (asset: Pick<Asset, 'mediaType'>): boolean => asset.mediaType === 'video/mp4';
export const stillPath = (sha256: string): string => `/a/${sha256}`;
export const clipPath = (traceId: string, sha256: string): string => `/t/${traceId}/media/${sha256}`;
// WHY: a still is served by its hash alone and a clip only from a run that holds it, so every reader asks this one place where a file lives.
export const mediaPath = (traceId: string, asset: Pick<Asset, 'sha256' | 'mediaType'>): string => isVideo(asset) ? clipPath(traceId, asset.sha256) : stillPath(asset.sha256);
export const maxAssetBytes = (mediaType: Asset['mediaType']): number => mediaType === 'video/mp4' ? MAX_VIDEO_BYTES : MAX_ASSET_BYTES;
export function detectImageMeta(b: Uint8Array): Meta | undefined {
  if (b.length < 12 || b.length > MAX_ASSET_BYTES) return;
  const text = new TextDecoder('latin1').decode(b);
  if (/<\/?(?:html|script|svg|iframe|body|img|embed|object|style|link|meta)\b|<!doctype\s+html|<\?xml\s/i.test(text)) return;
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const ascii = (p: number, n: number) => text.slice(p, p + n);
  const meta = (mediaType: Meta['mediaType'], width: number, height: number): Meta | undefined => width > 0 && height > 0 && width <= 0x7fffffff && height <= 0x7fffffff ? { mediaType, width, height } : undefined;
  if (b[0] === 137 && ascii(1, 7) === 'PNG\r\n\x1a\n') {
    if (b.length < 45 || view.getUint32(8) !== 13 || ascii(12, 4) !== 'IHDR') return;
    let data = false;
    for (let p = 8; p + 12 <= b.length;) {
      const n = view.getUint32(p), tag = ascii(p + 4, 4), end = p + 12 + n;
      if (end > b.length || !/^[A-Za-z]{4}$/.test(tag) || (tag === 'IHDR' && p !== 8)) return;
      if (tag === 'IDAT' && n > 0) data = true;
      if (tag === 'IEND') return n === 0 && end === b.length && data ? meta('image/png', view.getUint32(16), view.getUint32(20)) : undefined;
      p = end;
    }
  } else if (b[0] === 255 && b[1] === 216) {
    let p = 2, scan = false, size: Meta | undefined;
    while (p < b.length) {
      if (b[p++] !== 255) { if (scan) continue; return; }
      while (b[p] === 255) p++;
      const marker = b[p++];
      if (scan && (marker === 0 || (marker >= 208 && marker <= 215))) continue;
      if (marker === 217) return scan && p === b.length ? size : undefined;
      if (marker === 216 || marker === 0 || p + 2 > b.length) return;
      const n = view.getUint16(p);
      if (n < 2 || p + n > b.length) return;
      if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && n >= 8) size = meta('image/jpeg', view.getUint16(p + 5), view.getUint16(p + 3));
      if (marker === 218) scan = true;
      p += n;
    }
  } else if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' && view.getUint32(4, true) + 8 === b.length) {
    let canvas: Meta | undefined, image: Meta | undefined, frames = false;
    const le24 = (p: number) => b[p] + (b[p + 1] << 8) + (b[p + 2] << 16);
    let p = 12;
    for (; p + 8 <= b.length;) {
      const tag = ascii(p, 4), n = view.getUint32(p + 4, true), s = p + 8;
      p = s + n + (n & 1);
      if (p > b.length || ((n & 1) && b[p - 1] !== 0)) return;
      if (tag === 'VP8X' && n === 10 && s === 20) canvas = meta('image/webp', le24(s + 4) + 1, le24(s + 7) + 1);
      if (tag === 'VP8 ' && n >= 10 && !(b[s] & 1) && b[s + 3] === 157 && b[s + 4] === 1 && b[s + 5] === 42) image = meta('image/webp', view.getUint16(s + 6, true) & 16383, view.getUint16(s + 8, true) & 16383);
      if (tag === 'VP8L' && n >= 5 && b[s] === 47 && !(b[s + 4] & 224)) {
        const bits = view.getUint32(s + 1, true);
        image = meta('image/webp', (bits & 16383) + 1, ((bits >>> 14) & 16383) + 1);
      }
      if (tag === 'ANMF' && n >= 24 && canvas && (b[20] & 2)) frames = true;
    }
    if (p === b.length && (image || frames)) return canvas ?? image;
  }
}

// WHY: an MP4 is a tree of length-prefixed boxes; the frame size lives in the video track header and the length in the movie header.
export function detectVideoMeta(b: Uint8Array): Meta | undefined {
  if (b.length < 32 || b.length > MAX_VIDEO_BYTES) return;
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const tag = (p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
  function* boxes(from: number, to: number): Generator<{ tag: string; start: number; end: number }> {
    for (let p = from; p + 8 <= to;) {
      const short = view.getUint32(p), wide = short === 1 && p + 16 <= to, size = wide ? Number(view.getBigUint64(p + 8)) : short === 0 ? to - p : short;
      if (size < (wide ? 16 : 8) || p + size > to) return;
      yield { tag: tag(p + 4), start: p + (wide ? 16 : 8), end: p + size };
      p += size;
    }
  }
  const top = [...boxes(0, b.length)];
  if (top[0]?.tag !== 'ftyp' || top.at(-1)!.end !== b.length || !top.some(box => box.tag === 'mdat')) return;
  const moov = top.find(box => box.tag === 'moov');
  if (!moov) return;
  let durationMs: number | undefined, width = 0, height = 0;
  for (const box of boxes(moov.start, moov.end)) {
    if (box.tag === 'mvhd' && box.end - box.start >= 32) {
      const v1 = b[box.start] === 1, scale = view.getUint32(box.start + (v1 ? 20 : 12)), ticks = v1 ? Number(view.getBigUint64(box.start + 24)) : view.getUint32(box.start + 16);
      if (scale > 0 && Number.isSafeInteger(ticks)) durationMs = Math.round(ticks / scale * 1000);
    }
    if (box.tag === 'trak' && !width) for (const inner of boxes(box.start, box.end)) {
      if (inner.tag !== 'tkhd' || inner.end - inner.start < 84) continue;
      const at = inner.end - 8;
      width = view.getUint32(at) >>> 16; height = view.getUint32(at + 4) >>> 16;
    }
  }
  if (width > 0 && height > 0 && durationMs !== undefined && durationMs > 0) return { mediaType: 'video/mp4', width, height, durationMs };
}
export const detectMediaMeta = (b: Uint8Array): Meta | undefined => detectImageMeta(b) ?? detectVideoMeta(b);
