export const num = (n: number): string => n.toLocaleString('en-US');
export const short = (n: number): string => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 1 : 2).replace(/\.?0+$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(n);
export function dur(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return ms > 0 && ms < 1000 ? `${ms}ms` : `${s}s`;
}
export const sLabel = (index: number): string => `S${index + 1}`;
export const shortHash = (hash: string): string => `${hash.slice(0, 4)}…${hash.slice(-4)}`;
export const midHash = (hash: string): string => `${hash.slice(0, 20)}…${hash.slice(-6)}`;
export const share = (part: number, whole: number): string => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
export const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
export const day = (iso: string): string => iso.slice(0, 10);
