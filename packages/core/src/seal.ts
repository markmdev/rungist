export const SEAL_BITS = 256;
export const SEAL_EXTENT = 104;
export const BRAND_PETALS = 7;

export interface SealGeometry {
  digest: string; bits: boolean[]; lobes: number; petals: number; curves: number; roseCurves: number;
  amplitude: number; ripple: number; phaseStep: number; turn: number; roseTurn: number; light: number;
  bandA: string; bandB: string; rose: string; ticks: string;
}
export interface SealSvgOptions { id: string; quiet?: boolean; sweep?: boolean }

const TAU = Math.PI * 2;
const n2 = (value: number): string => String(Math.round(value * 100) / 100);
const point = (radius: number, angle: number): string => `${n2(radius * Math.cos(angle))} ${n2(radius * Math.sin(angle))}`;
const unit = (byte: number): number => byte / 255;

function roseSector(petals: number, curves: number, turn: number): string {
  const sector = TAU / (petals - 1), samples = 56, cos = Math.cos(turn), sin = Math.sin(turn), parts: string[] = [];
  for (let j = 0; j < curves; j++) {
    const radius = 24.6 + 0.47 * j, reach = 17.2 - 0.47 * j;
    for (let i = 0; i <= samples; i++) {
      const a = sector * i / samples, x = radius * Math.cos(a) + reach * Math.cos(petals * a), y = radius * Math.sin(a) + reach * Math.sin(petals * a);
      parts.push(`${i ? 'L' : 'M'}${n2(x * cos - y * sin)} ${n2(x * sin + y * cos)}`);
    }
  }
  return parts.join('');
}

// WHY: every family of curves repeats once per lobe, so one sector is drawn and the rest are rotated copies. That keeps a whole seal near 20 KB.
export function sealGeometry(digest: string): SealGeometry {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new TypeError('A seal needs a 64-character SHA-256 digest');
  const bytes = Array.from({ length: 32 }, (_, i) => parseInt(digest.slice(i * 2, i * 2 + 2), 16));
  const bits = Array.from({ length: SEAL_BITS }, (_, i) => ((bytes[i >> 3] >> (7 - i % 8)) & 1) === 1);
  const lobes = 9 + bytes[0] % 8, petals = 5 + bytes[1] % 5, curves = 9 + bytes[5] % 5, roseCurves = 9 + bytes[6] % 5;
  const amplitude = 12.5 + unit(bytes[2]) * 4.5, ripple = 2.2 + unit(bytes[3]) * 3.2, phaseStep = 0.15 + unit(bytes[4]) * 0.09;
  const turn = unit(bytes[7]) * TAU / lobes, roseTurn = unit(bytes[8]) * TAU / (petals - 1), light = -0.95 + (unit(bytes[9]) - 0.5) * 0.7;
  const sector = TAU / lobes, samples = 26;
  const band = (direction: 1 | -1): string => {
    const parts: string[] = [];
    for (let k = 0; k < curves; k++) {
      const phase = direction * k * phaseStep;
      for (let i = 0; i <= samples; i++) {
        const a = sector * i / samples;
        parts.push(`${i ? 'L' : 'M'}${point(66 + amplitude * Math.sin(lobes * a + phase) + ripple * Math.cos(2 * lobes * a - phase), a + turn)}`);
      }
    }
    return parts.join('');
  };
  const ticks = bits.map((bit, i) => {
    const a = TAU * i / SEAL_BITS - Math.PI / 2, depth = (bit ? 5.4 : 2.4) + (i % 8 === 0 ? 1.5 : 0);
    return `M${point(97.4, a)}L${point(97.4 - depth, a)}`;
  }).join('');
  return { digest, bits, lobes, petals, curves, roseCurves, amplitude, ripple, phaseStep, turn, roseTurn, light, bandA: band(1), bandB: band(-1), rose: roseSector(petals, roseCurves, roseTurn), ticks };
}

const copies = (href: string, count: number): string => Array.from({ length: count }, (_, i) => `<use href="#${href}"${i ? ` transform="rotate(${n2(360 * i / count)})"` : ''}/>`).join('');
const box = `x="${-SEAL_EXTENT}" y="${-SEAL_EXTENT}" width="${SEAL_EXTENT * 2}" height="${SEAL_EXTENT * 2}"`;

function ink(id: string, light: number, quiet: boolean, sweep: boolean): { defs: string; fill: string } {
  if (quiet) return { defs: '', fill: `<rect ${box} fill="#8F8B82"/>` };
  const x = Math.cos(light), y = Math.sin(light);
  const stops = (list: [number, string, number?][]) => list.map(([at, color, opacity]) => `<stop offset="${at}" stop-color="${color}"${opacity === undefined ? '' : ` stop-opacity="${opacity}"`}/>`).join('');
  const glow = (name: string, cx: number, cy: number, radius: number, color: string, peak: number) =>
    `<radialGradient id="${id}-${name}" gradientUnits="userSpaceOnUse" cx="${n2(cx)}" cy="${n2(cy)}" r="${radius}">${stops([[0, color, peak], [0.35, color, peak * 0.45], [1, color, 0]])}</radialGradient>`;
  return {
    defs: [
      `<linearGradient id="${id}-metal" gradientUnits="userSpaceOnUse" x1="${n2(x * 100)}" y1="${n2(y * 100)}" x2="${n2(-x * 100)}" y2="${n2(-y * 100)}">${stops([[0, '#0B3B36'], [0.18, '#0F766E'], [0.42, '#166534'], [0.6, '#0F5F58'], [0.8, '#1F4F6B'], [1, '#0C4A45']])}</linearGradient>`,
      glow('warm', x * 88, y * 88, 70, '#0D9488', 0.9), glow('cool', -x * 78, -y * 78, 62, '#1E3A5F', 0.8),
      ...(sweep ? [glow('spec', 0, -70, 58, '#34D399', 0.9)] : []),
    ].join(''),
    fill: `<rect ${box} fill="url(#${id}-metal)"/><rect ${box} fill="url(#${id}-warm)"/><rect ${box} fill="url(#${id}-cool)"/>${sweep ? `<g class="rs-sweep"><rect ${box} fill="url(#${id}-spec)"/></g>` : ''}`,
  };
}

export function sealSvg(g: SealGeometry, { id, quiet = false, sweep = false }: SealSvgOptions): string {
  const paint = ink(id, g.light, quiet, sweep);
  return [
    '<defs>', paint.defs,
    `<path id="${id}-a" d="${g.bandA}"/><path id="${id}-b" d="${g.bandB}"/><path id="${id}-r" d="${g.rose}"/>`,
    `<mask id="${id}-cut" maskUnits="userSpaceOnUse" ${box}><g fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round">`,
    `<g class="rs-a" stroke-width=".4" stroke-opacity=".92">${copies(`${id}-a`, g.lobes)}</g>`,
    `<g class="rs-b" stroke-width=".4" stroke-opacity=".92">${copies(`${id}-b`, g.lobes)}</g>`,
    `<g class="rs-r" stroke-width=".56">${copies(`${id}-r`, g.petals - 1)}</g>`,
    `<path class="rs-t" d="${g.ticks}" stroke-width=".46"/>`,
    '<circle r="99.2" stroke-width=".5"/><circle r="89.6" stroke-width=".36" stroke-opacity=".8"/><circle r="43.6" stroke-width=".5"/><circle r="41.5" stroke-width=".36" stroke-opacity=".8"/>',
    '</g></mask>', '</defs>',
    `<g class="rs-ink" mask="url(#${id}-cut)">${paint.fill}</g>`,
  ].join('');
}

// WHY: at badge size only the rose survives, so a run's mark takes its petal count, turn and light from the root hash and the brand mark keeps seven petals.
export function sealMarkSvg(id: string, digest?: string): string {
  const { petals, roseTurn, light } = digest === undefined ? { petals: BRAND_PETALS, roseTurn: 0, light: -0.95 } : sealGeometry(digest), paint = ink(id, light, false, false);
  return [
    '<defs>', paint.defs, `<path id="${id}-r" d="${roseSector(petals, 5, roseTurn)}"/>`,
    `<mask id="${id}-cut" maskUnits="userSpaceOnUse" ${box}><g fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" transform="scale(2.2)"><g stroke-width="1.5">${copies(`${id}-r`, petals - 1)}</g><circle r="44.2" stroke-width="1.1"/></g></mask>`,
    '</defs>', `<g mask="url(#${id}-cut)">${paint.fill}</g>`,
  ].join('');
}

export const digestRows = (digest: string): [string, string] => [digest.slice(0, 32), digest.slice(32)];
