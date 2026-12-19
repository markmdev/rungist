import { isNexusSession, measuredUsage } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';

export interface TraceCard {
  title: string; rootHash: string; steps: number; commits: number; checkpoints: number;
  freshInputTokens: number; cacheReadTokens: number; nexus?: boolean;
}
export interface BoardCard { title: string; traces: number; verified: number; freshInputTokens: number; cacheReadTokens: number }
export interface TraceCardRow {
  title: string; root_hash: string; step_count: number; checkpoint_count: number; commit_count: number;
  fresh_input_tokens: number; cache_read_tokens: number; sessions_json?: string | null;
}
export interface CardOptions { host?: string }
export interface OgMeta { title: string; description: string; url: string; imageUrl?: string; imageWidth?: number; imageHeight?: number; imageAlt?: string }

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

const BG = '#09090B', TEXT = '#EDEDEF', DIM = '#A3A3AD', MUTE = '#7B7B87', ACCENT = '#FF6A2B', INK = '#FFA074';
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
export const cachedShare = (fresh: number, cached: number): string | undefined => cached > 0 && fresh >= 0 ? `${(cached / (fresh + cached) * 100).toFixed(1)}%` : undefined;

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

const logo = (x: number, y: number, scale: number): string => `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke-linecap="round"><rect x=".75" y=".75" width="20.5" height="20.5" rx="6" stroke="#FFFFFF" stroke-opacity=".3" stroke-width="1.5"/><path d="M6 7h6M6 11h10M6 15h4" stroke="${TEXT}" stroke-width="1.7"/><path d="M14.5 5v6" stroke="${ACCENT}" stroke-width="1.7"/></g>`;

function frame(): string {
  const tick = (x: number, y: number, dx: number, dy: number) => `<path d="M${x + dx * 18} ${y}H${x}V${y + dy * 18}" stroke="${ACCENT}" stroke-width="1.5" fill="none"/>`;
  const grid: string[] = [];
  for (let x = 120; x < CARD_WIDTH; x += 60) grid.push(`M${x} 24V606`);
  for (let y = 84; y < CARD_HEIGHT - 24; y += 60) grid.push(`M24 ${y}H1176`);
  return [
    '<defs>',
    `<radialGradient id="glow" cx="984" cy="322" r="330" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${ACCENT}" stop-opacity=".13"/><stop offset="1" stop-color="${ACCENT}" stop-opacity="0"/></radialGradient>`,
    '<linearGradient id="fade" x1="520" y1="0" x2="1176" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient>',
    '<mask id="right" maskUnits="userSpaceOnUse" x="0" y="0" width="1200" height="630"><rect width="1200" height="630" fill="url(#fade)"/></mask>',
    '</defs>',
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${BG}"/>`,
    `<path d="${grid.join('')}" stroke="#FFFFFF" stroke-opacity=".05" stroke-width="1" fill="none" mask="url(#right)"/>`,
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#glow)"/>`,
    '<rect x="24.5" y="24.5" width="1151" height="581" rx="2" fill="none" stroke="#FFFFFF" stroke-opacity=".1"/>',
    tick(24.5, 24.5, 1, 1), tick(1175.5, 24.5, -1, 1), tick(24.5, 605.5, 1, -1), tick(1175.5, 605.5, -1, -1),
  ].join('');
}

function header(right: string): string {
  const size = 13, tracking = 0.6, width = monoWidth(right, size, tracking) - tracking, pad = 14, box = width + pad * 2;
  return [
    logo(72, 56, 1.5),
    label(116, 81, 'RunGist', { size: 25, fill: TEXT, weight: 700, tracking: -0.4 }),
    `<rect x="${r(1128 - box)}" y="56.5" width="${r(box)}" height="32" rx="16" fill="${ACCENT}" fill-opacity=".1" stroke="${ACCENT}" stroke-opacity=".5"/>`,
    label(1128 - pad, 77, right, { size, fill: INK, family: 'mono', anchor: 'end', tracking }),
  ].join('');
}

interface Seal { top: string; main: string; sub: string; bottom: string; quiet?: boolean }
function seal({ top, main, sub, bottom, quiet }: Seal): string {
  const cx = 984, cy = 322, radius = 126, color = quiet ? MUTE : ACCENT, ink = quiet ? DIM : ACCENT;
  const arc = (id: string, at: number, sweep: 0 | 1) => `<path id="${id}" d="M${cx - at} ${cy}A${at} ${at} 0 0 ${sweep} ${cx + at} ${cy}" fill="none"/>`;
  const around = (id: string, text: string, at: number) => {
    const size = 12.5, tracking = 2.6, wanted = monoWidth(text, size, tracking), width = Math.min(wanted, Math.PI * at * 0.8);
    return `<text font-family="${MONO}" font-size="${size}" font-weight="500" fill="${ink}" text-anchor="middle" textLength="${r(width)}" lengthAdjust="spacing"><textPath href="#${id}" startOffset="50%">${escapeXml(text)}</textPath></text>`;
  };
  const mainSize = 27, mainTracking = 2.2, subSize = 12.5, subTracking = 3.4;
  const subWidth = monoWidth(sub, subSize, subTracking) - subTracking, rule = Math.max(10, (150 - subWidth) / 2 - 10);
  return [
    `<g transform="rotate(-11 ${cx} ${cy})">`,
    `<defs>${arc('seal-top', radius - 36, 1)}${arc('seal-bottom', radius - 25, 0)}</defs>`,
    `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${BG}" fill-opacity=".72" stroke="${color}" stroke-width="3"${quiet ? ' stroke-dasharray="5 6"' : ''}/>`,
    `<circle cx="${cx}" cy="${cy}" r="${radius - 10}" fill="none" stroke="${color}" stroke-opacity=".75"/>`,
    around('seal-top', top, radius - 36),
    around('seal-bottom', bottom, radius - 25),
    label(cx, cy + 4, main, { size: mainSize, fill: ink, weight: 700, anchor: 'middle', tracking: mainTracking }),
    `<path d="M${r(cx - 75)} ${cy + 26.5}h${r(rule)}M${r(cx + 75 - rule)} ${cy + 26.5}h${r(rule)}" stroke="${color}" stroke-opacity=".7"/>`,
    label(cx, cy + 31, sub, { size: subSize, fill: ink, family: 'mono', weight: 500, anchor: 'middle', tracking: subTracking }),
    '</g>',
  ].join('');
}

interface Figure { value: string; unit: string }
function figures(items: Figure[], y: number): string {
  let x = 72;
  const out: string[] = [];
  for (const { value, unit } of items) {
    const big = { size: 46, fill: TEXT, weight: 400, tracking: -1 }, small = { size: 13, fill: MUTE, family: 'mono' as const, tracking: 1.4 };
    out.push(label(x, y, value, big), label(x, y + 28, unit.toUpperCase(), small));
    x += Math.max(152, Math.max(labelWidth(value, big), labelWidth(unit.toUpperCase(), small)) + 48);
  }
  return out.join('');
}

function cacheBar(fresh: number, cached: number, caption: string): string {
  const x = 72, y = 508, width = 700, gap = 3, part = Math.min(width - gap - 4, Math.max(4, cached / (fresh + cached) * width));
  return [
    `<rect x="${x}" y="${y}" width="${r(part)}" height="6" rx="3" fill="${ACCENT}"/>`,
    `<rect x="${r(x + part + gap)}" y="${y}" width="${r(width - part - gap)}" height="6" rx="3" fill="#FFFFFF" fill-opacity=".55"/>`,
    label(x, 544, caption, { size: 15, fill: DIM }),
  ].join('');
}

function title(text: string, eyebrow: string): string {
  const measure = (size: number) => (line: string) => textWidth(line, size, true) - 1.2 * [...line].length;
  const large = wrapWords(text, 690, 2, measure(60)), fitsLarge = tidy(text) === large.join(' ');
  const size = fitsLarge ? 60 : 48, lines = balance(text, 690, fitsLarge ? large : wrapWords(text, 690, 3, measure(48)), measure(size));
  const lead = size + 8, first = lines.length === 3 ? 234 : lines.length === 2 ? 264 : 296;
  return [
    label(72, first - size - 12, eyebrow, { size: 13, fill: INK, family: 'mono', tracking: 2.2 }),
    ...lines.map((line, i) => label(72, first + i * lead, line, { size, fill: TEXT, weight: 700, tracking: -1.2 })),
  ].join('');
}

function card(name: string, body: string[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${escapeXml(name)}"><title>${escapeXml(name)}</title>${frame()}${body.join('')}</svg>`;
}
const footer = (host: string | undefined): string => host ? label(1128, 544, tidy(host).slice(0, 48), { size: 13, fill: MUTE, family: 'mono', anchor: 'end', tracking: 0.4 }) : '';

export function renderTraceOgSvg(trace: TraceCard, options: CardOptions = {}): string {
  const name = tidy(trace.title) || 'Untitled run', share = cachedShare(trace.freshInputTokens, trace.cacheReadTokens);
  const facts: Figure[] = [
    { value: num(trace.steps), unit: trace.steps === 1 ? 'step' : 'steps' },
    ...(trace.commits > 0 ? [{ value: num(trace.commits), unit: trace.commits === 1 ? 'commit' : 'commits' }] : []),
    ...(trace.checkpoints > 0 ? [{ value: num(trace.checkpoints), unit: trace.checkpoints === 1 ? 'checkpoint' : 'checkpoints' }] : []),
  ];
  return card(`${name}. RunGist build receipt, ${count(trace.steps, 'step')}, sha256:${trace.rootHash.slice(0, 16)}`, [
    header(`sha256:${trace.rootHash.slice(0, 16)}`),
    title(name, 'HOW IT WAS BUILT'),
    figures(facts, 440),
    share ? cacheBar(trace.freshInputTokens, trace.cacheReadTokens, `${share} of input tokens were cache reads${trace.nexus ? ' on Fireworks Nexus' : ''}`) : '',
    seal({ top: 'RUNGIST · SHA-256 CHAIN', main: 'UNALTERED', sub: 'VERIFIED', bottom: `${num(trace.steps)} OF ${num(trace.steps)} ${trace.steps === 1 ? 'LINK' : 'LINKS'}` }),
    footer(options.host),
  ]);
}

export function renderBoardOgSvg(board: BoardCard, options: CardOptions = {}): string {
  const name = tidy(board.title) || 'Proof board', share = cachedShare(board.freshInputTokens, board.cacheReadTokens);
  const verified = Math.min(board.verified, board.traces), whole = board.traces > 0 && verified === board.traces;
  return card(`${name}. RunGist proof board, ${count(board.traces, 'run')}, ${num(verified)} verified`, [
    header('PROOF BOARD'),
    title(name, 'EVERY RUN, RE-VERIFIED'),
    figures([{ value: num(board.traces), unit: board.traces === 1 ? 'run' : 'runs' }, { value: num(verified), unit: 'verified' }], 440),
    share ? cacheBar(board.freshInputTokens, board.cacheReadTokens, `${share} of input tokens were cache reads across the board`) : '',
    whole ? seal({ top: 'RUNGIST · PROOF BOARD', main: 'UNALTERED', sub: 'VERIFIED', bottom: `${num(verified)} OF ${num(board.traces)} RUNS` })
      : seal({ top: 'RUNGIST · PROOF BOARD', main: board.traces ? 'PARTIAL' : 'EMPTY', sub: 'CHECK EACH', bottom: `${num(verified)} OF ${num(board.traces)} RUNS`, quiet: true }),
    footer(options.host),
  ]);
}

export function badgeText(trace: TraceCard): string {
  const share = cachedShare(trace.freshInputTokens, trace.cacheReadTokens);
  return [count(trace.steps, 'step'), ...(trace.commits > 0 ? [count(trace.commits, 'commit')] : []), ...(share ? [`${share} cached`] : [])].join(' · ');
}
export function renderTraceBadgeSvg(trace: TraceCard): string {
  const text = badgeText(trace), size = 11, brand = 'RunGist';
  const brandWidth = textWidth(brand, size, true) + 0.2 * (brand.length - 1), textW = textWidth(text, size) + 0.2 * ([...text].length - 1);
  const left = Math.ceil(7 + 12 + 5 + brandWidth + 7), right = Math.ceil(8 + 9 + 5 + textW + 9), width = left + right;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="RunGist verified: ${escapeXml(text)}"><title>RunGist verified: ${escapeXml(text)}</title>`,
    `<rect width="${width}" height="20" rx="4" fill="${BG}"/>`,
    `<path d="M${left} 0h${right - 4}a4 4 0 0 1 4 4v12a4 4 0 0 1-4 4h-${right - 4}z" fill="#18181C"/>`,
    `<rect x=".5" y=".5" width="${width - 1}" height="19" rx="3.5" fill="none" stroke="#FFFFFF" stroke-opacity=".16"/>`,
    `<g transform="translate(7 4) scale(${r(12 / 22)})" fill="none" stroke-linecap="round"><rect x="1" y="1" width="20" height="20" rx="6" stroke="#FFFFFF" stroke-opacity=".4" stroke-width="2"/><path d="M6 7h6M6 11h10M6 15h4" stroke="${TEXT}" stroke-width="2.2"/><path d="M14.5 5v6" stroke="${ACCENT}" stroke-width="2.2"/></g>`,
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
