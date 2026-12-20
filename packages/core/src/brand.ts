export const BRAND_VIEW = '0 0 64 64';
export const BRAND = { coral: '#FF5A36', coralDeep: '#B8341A', cobalt: '#2563EB', cobaltDeep: '#1A3FA8', ink: '#17181C', yolk: '#FFC233' } as const;

const squircle = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1 -${r} -${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r} -${r}z`;

// WHY: the mark is a coral keycap holding a pan and a sunny egg; it carries classes and no ids, so the page can animate it and any number can share one document.
export function brandMarkSvg(): string {
  return [
    `<path class="bm-lip" d="${squircle(4, 8, 56, 54, 15)}" fill="${BRAND.coralDeep}"/>`,
    '<g class="bm-key">',
    `<path d="${squircle(4, 3, 56, 54, 15)}" fill="${BRAND.coral}"/>`,
    '<path d="M19 3h26a15 15 0 0 1 15 15v6C46 15 18 15 4 24v-6a15 15 0 0 1 15-15z" fill="#fff" fill-opacity=".14"/>',
    '<path d="M19.5 5.2h25" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round"/>',
    '<g class="bm-sizzle" fill="none" stroke="#FFF3D6" stroke-width="2.7" stroke-linecap="round"><path d="M12.2 22.4l-3.4-1.7"/><path d="M16.6 15.9l-2.6-3"/><path d="M23.6 12.2l-1-3.8"/></g>',
    '<g class="bm-pan">',
    `<path d="M42 27.5L60.5 19.3" fill="none" stroke="${BRAND.ink}" stroke-width="7.4" stroke-linecap="round"/>`,
    `<circle cx="59.6" cy="19.7" r="1.5" fill="${BRAND.coral}"/>`,
    `<circle cx="29.5" cy="33" r="17.2" fill="${BRAND.ink}"/>`,
    '<circle cx="29.5" cy="33" r="13.6" fill="#2C2E36"/>',
    '<path d="M17.6 28.5a13 13 0 0 1 8.4-8.6" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="1.5" stroke-linecap="round"/>',
    '<g class="bm-egg">',
    '<path d="M29.2 22.6c4.2-.6 6.3 1.6 8.3 3.9 2 2.3 3.3 4.6 2.5 7.7-.8 3.2-1.6 6-5 7.8-3.1 1.6-6.5 1.8-9.6.4-2.6-1.2-5.6-2.5-6.2-6.3-.5-3.2 1.2-4.9 2.4-7.4 1.3-2.7 3.4-5.5 7.6-6.1z" fill="#FFFBF0"/>',
    `<circle cx="30.6" cy="32.2" r="5.3" fill="${BRAND.yolk}"/>`,
    '<path d="M35.6 30.6a5.3 5.3 0 0 1-8.3 6.3a6.2 6.2 0 0 0 8.3-6.3z" fill="#F59E0B" fill-opacity=".55"/>',
    '<circle cx="28.7" cy="30.2" r="1.35" fill="#fff" fill-opacity=".9"/>',
    '</g></g></g>',
  ].join('');
}

// WHY: a sans capital I reads as a lowercase l, so the wordmark sets its I as a slab letter on its own key.
export function brandKeySvg(x: number, y: number, size: number): string {
  const s = size / 20;
  return [
    `<g transform="translate(${x} ${y}) rotate(-7 ${10 * s} ${12 * s}) scale(${s})">`,
    `<path d="${squircle(1, 3.6, 18, 21, 5)}" fill="${BRAND.cobaltDeep}"/>`,
    `<path d="${squircle(1, 1, 18, 21, 5)}" fill="${BRAND.cobalt}"/>`,
    '<path d="M6 2.6h8" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1" stroke-linecap="round"/>',
    '<path d="M5.6 5.9h8.8v3h-2.7v5.2h2.7v3h-8.8v-3h2.7v-5.2h-2.7z" fill="#fff"/>',
    '</g>',
  ].join('');
}
