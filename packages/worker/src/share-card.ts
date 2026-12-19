import { cacheReadShare, digestRows, isNexusSession, measuredUsage, NEXUS_SHARE_LABEL, SEAL_EXTENT, sealGeometry, sealMarkSvg, sealSvg } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';

export interface TraceCard {
  title: string; rootHash: string; steps: number; commits: number; checkpoints: number;
  freshInputTokens: number; cacheReadTokens: number; nexus?: boolean;
}
export interface BoardCard { title: string; traces: number; verified: number; nexusFreshInputTokens: number; nexusCacheReadTokens: number; digest: string }
export interface TraceCardRow {
  title: string; root_hash: string; step_count: number; checkpoint_count: number; commit_count: number;
  fresh_input_tokens: number; cache_read_tokens: number; sessions_json?: string | null;
}
export interface CardOptions { host?: string }
export interface OgMeta { title: string; description: string; url: string; imageUrl?: string; imageWidth?: number; imageHeight?: number; imageAlt?: string }

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

const BG = '#07080B', TEXT = '#F4F1EC', DIM = '#A6A5B4', MUTE = '#7C7B8C', ACCENT = '#FFB05C', INK = '#FFCF88';
// WHY: Helvetica, Arial and Liberation Sans share advance widths, so one table measures all three.
const SANS = "'Helvetica Neue',Helvetica,Arial,'Liberation Sans',sans-serif";
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";
const MONO_ADVANCE = 0.602;

const REGULAR = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const WIDE: Record<string, number> = { '—': 1000, '–': 556, '…': 1000, '·': 333, '•': 350, '‘': 278, '’': 278, '“': 500, '”': 500, '×': 584, '→': 1000, '©': 737, '®': 737, '™': 1000 };

function advance(char: string, bold: boolean): number {
  const code = char.codePointAt(0)!;
  if (code >= 32 && code <= 126) return (bold ? BOLD : REGULAR)[code - 32];
  if (WIDE[char] !== undefined) return WIDE[char];
  if (code >= 0x300 && code <= 0x36f) return 0;
  return code >= 0x1100 ? 1000 : bold ? 640 : 600;
}
export function textWidth(text: string, size: number, bold = false): number {
  let units = 0;
  for (const char of text) units += advance(char, bold);
  return units * size / 1000;
}
const monoWidth = (text: string, size: number, tracking = 0): number => [...text].length * (size * MONO_ADVANCE + tracking);

export function escapeXml(text: string): string {
  return text.replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim();
const r = (n: number): string => String(Math.round(n * 10) / 10);
const num = (n: number): string => Math.max(0, Math.trunc(n)).toLocaleString('en-US');
const count = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
export const cachedShare = (fresh: number, cached: number): string | undefined => cached > 0 && fresh >= 0 ? cacheReadShare({ freshInputTokens: fresh, cacheReadTokens: cached }) : undefined;

function splitLong(word: string, fits: (text: string) => boolean): string[] {
  const parts: string[] = [];
  let part = '';
  for (const char of word) {
    if (part && !fits(part + char)) { parts.push(part); part = char; }
    else part += char;
  }
  return part ? [...parts, part] : parts;
}
export function wrapWords(text: string, maxWidth: number, maxLines: number, measure: (text: string) => number): string[] {
  const fits = (line: string) => measure(line) <= maxWidth;
  const words = tidy(text).split(' ').filter(Boolean).flatMap(word => fits(word) ? [word] : splitLong(word, fits));
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last !== undefined && fits(`${last} ${word}`)) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let tail = kept[maxLines - 1];
  while (tail.includes(' ') && !fits(`${tail}…`)) tail = tail.slice(0, tail.lastIndexOf(' '));
  while ([...tail].length > 1 && !fits(`${tail}…`)) tail = [...tail].slice(0, -1).join('');
  kept[maxLines - 1] = `${tail.replace(/[\s.,;:–—-]+$/, '')}…`;
  return kept;
}

// WHY: a ragged last line with one orphan word reads as a mistake; narrowing the column evens the lines out.
function balance(text: string, maxWidth: number, lines: string[], measure: (text: string) => number): string[] {
  if (lines.length < 2 || lines.join(' ') !== tidy(text)) return lines;
  let low = Math.max(...lines.map(measure)) / lines.length, high = maxWidth, best = lines;
  for (let i = 0; i < 12; i++) {
    const mid = (low + high) / 2, tried = wrapWords(text, mid, lines.length, measure);
    if (tried.length === lines.length && tried.join(' ') === tidy(text) && tried.every(line => measure(line) <= maxWidth)) { best = tried; high = mid; }
    else low = mid;
  }
  return best;
}

interface TextOptions { size: number; fill: string; weight?: number; family?: 'sans' | 'mono'; anchor?: 'start' | 'middle' | 'end'; tracking?: number; opacity?: number }
// WHY: textLength pins every run to its measured width, so no fallback font can clip or overlap it.
function label(x: number, y: number, text: string, { size, fill, weight = 400, family = 'sans', anchor = 'start', tracking = 0, opacity }: TextOptions): string {
  const width = family === 'mono' ? monoWidth(text, size, tracking) - tracking : textWidth(text, size, weight >= 600) + tracking * ([...text].length - 1);
  return `<text x="${r(x)}" y="${r(y)}" font-family="${family === 'mono' ? MONO : SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}"${opacity === undefined ? '' : ` fill-opacity="${opacity}"`}${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${[...text].length > 1 ? ` textLength="${r(Math.max(1, width))}" lengthAdjust="spacing"` : ''} xml:space="preserve">${escapeXml(text)}</text>`;
}
const labelWidth = (text: string, { size, weight = 400, family = 'sans', tracking = 0 }: Pick<TextOptions, 'size' | 'weight' | 'family' | 'tracking'>): number =>
  family === 'mono' ? monoWidth(text, size, tracking) - tracking : textWidth(text, size, weight >= 600) + tracking * ([...text].length - 1);

const mark = (x: number, y: number, size: number, id: string, digest?: string): string => `<g transform="translate(${r(x + size / 2)} ${r(y + size / 2)}) scale(${(size / (SEAL_EXTENT * 2)).toFixed(4)})">${sealMarkSvg(id, digest)}</g>`;

// WHY: the backdrop is two soft lights on obsidian with instrument arcs at the edges, the same studio the launch film was rendered in.
function frame(): string {
  const arcs = (cx: number, cy: number, from: number, color: string): string => {
    const out: string[] = [];
    for (let i = 0; i < 5; i++) out.push(`<circle cx="${cx}" cy="${cy}" r="${from + i * i * 3 + i * 5}" stroke="${color}" stroke-opacity="${i === 0 ? '.34' : '.12'}" stroke-width="${i === 0 ? 1.1 : 0.8}"/>`);
    const ticks: string[] = [];
    for (let k = 0; k < 150; k++) {
      const a = k * 0.0105 + (cx < 0 ? -0.82 : Math.PI - 0.74), radius = from - 6, deep = radius - (k % 10 === 0 ? 14 : 5);
      ticks.push(`M${r(cx + Math.cos(a) * radius)} ${r(cy + Math.sin(a) * radius)}L${r(cx + Math.cos(a) * deep)} ${r(cy + Math.sin(a) * deep)}`);
    }
    return `<g fill="none">${out.join('')}<path d="${ticks.join('')}" stroke="${color}" stroke-opacity=".3" stroke-width=".9"/></g>`;
  };
  return [
    '<defs>',
    '<radialGradient id="warm" cx="-40" cy="-60" r="760" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FF9A3C" stop-opacity=".46"/><stop offset=".42" stop-color="#C2621F" stop-opacity=".13"/><stop offset="1" stop-color="#C2621F" stop-opacity="0"/></radialGradient>',
    '<radialGradient id="cool" cx="1250" cy="720" r="780" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#6A6FF2" stop-opacity=".5"/><stop offset=".45" stop-color="#3A3D9E" stop-opacity=".14"/><stop offset="1" stop-color="#3A3D9E" stop-opacity="0"/></radialGradient>',
    '<radialGradient id="halo" cx="930" cy="304" r="300" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFB45C" stop-opacity=".1"/><stop offset="1" stop-color="#FFB45C" stop-opacity="0"/></radialGradient>',
    `<clipPath id="page"><rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}"/></clipPath>`,
    '</defs>',
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${BG}"/>`,
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#warm)"/><rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#cool)"/><rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#halo)"/>`,
    `<g clip-path="url(#page)">${arcs(-640, 250, 700, '#FFB45C')}${arcs(1900, 400, 760, '#8E94FF')}</g>`,
  ].join('');
}

const header = (): string => mark(70, 50, 40, 'brand') + label(122, 79, 'RunGist', { size: 25, fill: TEXT, weight: 700, tracking: -0.4 });

const ROSETTE = { cx: 930, cy: 304, scale: 2.06 };
const TEXT_EDGE = ROSETTE.cx - SEAL_EXTENT * ROSETTE.scale - 28;
const rosette = (digest: string, quiet: boolean): string => `<g transform="translate(${ROSETTE.cx} ${ROSETTE.cy}) scale(${ROSETTE.scale})">${sealSvg(sealGeometry(digest), { id: 'seal', quiet })}</g>`;

function engraving(caption: string, digest: string, quiet: boolean): string {
  const size = 15, tracking = 1.1, rows = digestRows(digest), width = monoWidth(rows[0], size, tracking) - tracking, gap = 10, bar = (width - gap * 3) / 4;
  const bars = [0, 1, 2, 3].map(i => `M${r(72 + i * (bar + gap))} 515.5h${r(bar)}`).join('');
  const linked = digest.slice(0, 16), linkedWidth = monoWidth(linked, size, tracking);
  return [
    label(72, 499, caption, { size: 12, fill: quiet ? MUTE : INK, family: 'mono', tracking: 2.2 }),
    `<path d="${bars}" stroke="${quiet ? MUTE : ACCENT}" stroke-opacity="${quiet ? '.5' : '.85'}" stroke-width="1.5" fill="none"/>`,
    label(72, 543, linked, { size, fill: TEXT, family: 'mono', tracking }),
    label(72 + linkedWidth, 543, rows[0].slice(16), { size, fill: DIM, family: 'mono', tracking }),
    label(72, 566, rows[1], { size, fill: DIM, family: 'mono', tracking }),
  ].join('');
}

interface Figure { value: string; unit: string }
const BIG = { size: 44, fill: TEXT, weight: 400, tracking: -1 }, SMALL = { size: 12, fill: MUTE, family: 'mono' as const, tracking: 1.5 };
const figureWidth = ({ value, unit }: Figure): number => Math.max(128, Math.max(labelWidth(value, BIG), labelWidth(unit.toUpperCase(), SMALL)) + 40);
function figures(items: Figure[], y: number): string {
  const kept = [...items];
  while (kept.length > 1 && 72 + kept.reduce((sum, item) => sum + figureWidth(item), 0) - 40 > TEXT_EDGE) kept.splice(kept.length - 2, 1);
  let x = 72;
  const out: string[] = [];
  for (const item of kept) {
    out.push(label(x, y, item.value, BIG), label(x, y + 26, item.unit.toUpperCase(), SMALL));
    x += figureWidth(item);
  }
  return out.join('');
}

function title(text: string, eyebrow: string): string {
  const column = TEXT_EDGE - 72, measure = (size: number) => (line: string) => textWidth(line, size, true) - 1.2 * [...line].length;
  const large = wrapWords(text, column, 2, measure(56)), fitsLarge = tidy(text) === large.join(' ');
  const size = fitsLarge ? 56 : 44, lines = balance(text, column, fitsLarge ? large : wrapWords(text, column, 3, measure(44)), measure(size));
  const lead = size + 8, first = lines.length === 3 ? 222 : lines.length === 2 ? 252 : 284;
  return [
    label(72, first - size - 12, eyebrow, { size: 12, fill: INK, family: 'mono', tracking: 2.4 }),
    ...lines.map((line, i) => label(72, first + i * lead, line, { size, fill: TEXT, weight: 700, tracking: -1.2 })),
  ].join('');
}

function card(name: string, body: string[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${escapeXml(name)}"><title>${escapeXml(name)}</title>${frame()}${body.join('')}</svg>`;
}
const footer = (host: string | undefined): string => host ? label(1128, 584, tidy(host).slice(0, 48), { size: 12, fill: MUTE, family: 'mono', anchor: 'end', tracking: 0.4 }) : '';

export function renderTraceOgSvg(trace: TraceCard, options: CardOptions = {}): string {
  const name = tidy(trace.title) || 'Untitled run', share = cachedShare(trace.freshInputTokens, trace.cacheReadTokens);
  const cache = share ? `${share} of input tokens were cache reads${trace.nexus ? ' on Fireworks Nexus' : ''}` : undefined;
  const facts: Figure[] = [
    { value: num(trace.steps), unit: trace.steps === 1 ? 'step' : 'steps' },
    ...(trace.commits > 0 ? [{ value: num(trace.commits), unit: trace.commits === 1 ? 'commit' : 'commits' }] : []),
    ...(trace.checkpoints > 0 ? [{ value: num(trace.checkpoints), unit: trace.checkpoints === 1 ? 'checkpoint' : 'checkpoints' }] : []),
    ...(share ? [{ value: share, unit: trace.nexus ? 'Nexus cache reads' : 'cache reads' }] : []),
  ];
  return card(`${name}. RunGist build receipt, ${count(trace.steps, 'step')}${cache ? `, ${cache}` : ''}, sha256:${trace.rootHash}`, [
    header(), title(name, 'HOW IT WAS BUILT'), figures(facts, 416),
    engraving(`SHA-256 CHAIN · ${num(trace.steps)} ${trace.steps === 1 ? 'LINK' : 'LINKS'}`, trace.rootHash, false),
    rosette(trace.rootHash, false), footer(options.host),
  ]);
}

export function renderBoardOgSvg(board: BoardCard, options: CardOptions = {}): string {
  const name = tidy(board.title) || 'Proof board', share = cacheReadShare({ freshInputTokens: board.nexusFreshInputTokens, cacheReadTokens: board.nexusCacheReadTokens });
  const verified = Math.min(board.verified, board.traces), whole = board.traces > 0 && verified === board.traces;
  return card(`${name}. RunGist proof board, ${count(board.traces, 'run')}, ${num(verified)} verified${share ? `, ${NEXUS_SHARE_LABEL} ${share}` : ''}`, [
    header(), title(name, 'PROOF BOARD'),
    figures([{ value: num(board.traces), unit: board.traces === 1 ? 'run' : 'runs' }, { value: num(verified), unit: 'verified' }, ...(share ? [{ value: share, unit: NEXUS_SHARE_LABEL }] : [])], 416),
    engraving(`BOARD DIGEST · SHA-256 OF ${num(board.traces)} RUN ${board.traces === 1 ? 'ROOT' : 'ROOTS'}`, board.digest, !whole),
    rosette(board.digest, !whole), footer(options.host),
  ]);
}

export const renderIconSvg = (): string => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${BG}"/>${mark(6, 6, 52, 'icon')}</svg>`;

export function badgeText(trace: TraceCard): string {
  const share = cachedShare(trace.freshInputTokens, trace.cacheReadTokens);
  return [...(trace.nexus ? ['Fireworks Nexus'] : []), count(trace.steps, 'step'), ...(trace.commits > 0 ? [count(trace.commits, 'commit')] : []), ...(share ? [`${share} cached`] : [])].join(' · ');
}
export function renderTraceBadgeSvg(trace: TraceCard): string {
  const text = badgeText(trace), size = 11, brand = 'RunGist', name = escapeXml(`RunGist verified: ${text} · sha256:${trace.rootHash.slice(0, 16)}`);
  const brandWidth = textWidth(brand, size, true) + 0.2 * (brand.length - 1), textW = textWidth(text, size) + 0.2 * ([...text].length - 1);
  const left = Math.ceil(7 + 12 + 5 + brandWidth + 7), right = Math.ceil(8 + 9 + 5 + textW + 9), width = left + right;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${name}"><title>${name}</title>`,
    `<rect width="${width}" height="20" rx="4" fill="${BG}"/>`,
    `<path d="M${left} 0h${right - 4}a4 4 0 0 1 4 4v12a4 4 0 0 1-4 4h-${right - 4}z" fill="#18181C"/>`,
    `<rect x=".5" y=".5" width="${width - 1}" height="19" rx="3.5" fill="none" stroke="#FFFFFF" stroke-opacity=".16"/>`,
    mark(6, 3, 14, 'badge', trace.rootHash),
    label(24, 14, brand, { size, fill: TEXT, weight: 700, tracking: 0.2 }),
    `<path d="M${left + 8.5} 10.3l2.6 2.6 5-5.6" fill="none" stroke="${ACCENT}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`,
    label(left + 22, 14, text, { size, fill: '#D6D6DB', tracking: 0.2 }),
    '</svg>',
  ].join('');
}

export function renderOgMetaTags({ title: name, description, url, imageUrl, imageWidth, imageHeight, imageAlt }: OgMeta): string {
  const tag = (key: 'property' | 'name', id: string, content: string) => `<meta ${key}="${id}" content="${escapeXml(tidy(content))}">`;
  return [
    tag('property', 'og:type', 'website'), tag('property', 'og:site_name', 'RunGist'),
    tag('property', 'og:title', name), tag('property', 'og:description', description), tag('property', 'og:url', url),
    ...(imageUrl ? [
      tag('property', 'og:image', imageUrl),
      ...(imageWidth && imageHeight ? [tag('property', 'og:image:width', String(imageWidth)), tag('property', 'og:image:height', String(imageHeight))] : []),
      ...(imageAlt ? [tag('property', 'og:image:alt', imageAlt)] : []),
    ] : []),
    tag('name', 'twitter:card', imageUrl ? 'summary_large_image' : 'summary'),
    tag('name', 'twitter:title', name), tag('name', 'twitter:description', description),
    ...(imageUrl ? [tag('name', 'twitter:image', imageUrl), ...(imageAlt ? [tag('name', 'twitter:image:alt', imageAlt)] : [])] : []),
  ].join('\n');
}

const isNexus = (session: unknown): boolean => {
  const s = session as { provider?: unknown; requestedModel?: unknown; reportedModels?: unknown } | null;
  return !!s && typeof s.provider === 'string' && typeof s.requestedModel === 'string' && isNexusSession({ provider: s.provider, requestedModel: s.requestedModel,
    ...(Array.isArray(s.reportedModels) && s.reportedModels.every(m => typeof m === 'string') ? { reportedModels: s.reportedModels } : {}) });
};
export function traceCardFromRow(row: TraceCardRow): TraceCard {
  let sessions: unknown = [];
  try { sessions = JSON.parse(row.sessions_json ?? '[]'); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  return {
    title: row.title, rootHash: row.root_hash, steps: row.step_count, commits: row.commit_count, checkpoints: row.checkpoint_count,
    freshInputTokens: row.fresh_input_tokens, cacheReadTokens: row.cache_read_tokens,
    nexus: Array.isArray(sessions) && sessions.length > 0 && sessions.every(isNexus),
  };
}
export function traceCardFromBundle(bundle: RunGistBundle, rootHash: string): TraceCard {
  const usage = measuredUsage(bundle.sessions);
  return {
    title: bundle.title, rootHash, steps: bundle.steps.length, commits: bundle.steps.filter(s => s.commit).length,
    checkpoints: bundle.steps.filter(s => s.checkpoint || s.kind === 'checkpoint').length,
    freshInputTokens: usage.freshInputTokens, cacheReadTokens: usage.cacheReadTokens,
    nexus: bundle.sessions.length > 0 && bundle.sessions.every(isNexusSession),
  };
}
