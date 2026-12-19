import type { ReactNode } from 'react';

const icon = (size: number, body: ReactNode, fill = 'none') => <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill={fill} aria-hidden="true">{body}</svg>;
const stroke = { stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const Logo = () => icon(22, <><rect x=".75" y=".75" width="20.5" height="20.5" rx="6" stroke="rgba(255,255,255,.3)" strokeWidth="1.5" /><path d="M6 7h6M6 11h10M6 15h4" stroke="#EDEDEF" strokeWidth="1.7" strokeLinecap="round" /><path d="M14.5 5v6" stroke="#FF6A2B" strokeWidth="1.7" strokeLinecap="round" /></>);
export const Chevron = () => icon(12, <path d="M3 4.5 6 7.5 9 4.5" {...stroke} />);
export const Caret = () => icon(14, <path d="M3.5 5.5 7 9l3.5-3.5" {...stroke} />);
export const Upload = ({ size = 14 }: { size?: number }) => size === 14
  ? icon(14, <path d="M7 9.5V2m0 0L4 5m3-3 3 3M2 9.5v1.5A1 1 0 0 0 3 12h8a1 1 0 0 0 1-1V9.5" {...stroke} strokeWidth={1.4} />)
  : icon(26, <path d="M13 17V5m0 0L8.5 9.5M13 5l4.5 4.5M4 17v2.5A1.5 1.5 0 0 0 5.5 21h15a1.5 1.5 0 0 0 1.5-1.5V17" stroke="#A3A3AD" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />);
export const Copy = () => icon(14, <><rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.6" stroke="currentColor" strokeWidth="1.4" /><path d="M9.5 4.5V3.4A1.4 1.4 0 0 0 8.1 2H3.4A1.4 1.4 0 0 0 2 3.4v4.7a1.4 1.4 0 0 0 1.4 1.4h1.1" stroke="currentColor" strokeWidth="1.4" /></>);
export const Chain = () => icon(14, <path d="M6 8a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 8 2.3l-.7.7M8 6a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 6 11.7l.7-.7" {...stroke} strokeWidth={1.4} />);
export const Shield = ({ mark = 'check' }: { mark?: 'check' | 'cross' | 'none' }) => icon(14, <><path d="M7 1.3 2.2 3.1v3.5c0 3 2 5.100 4.800 6.100 2.800-1 4.800-3.100 4.800-6.100V3.100L7 1.300Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />{mark === 'check' && <path d="m4.800 7 1.600 1.600 2.900-3.100" {...stroke} strokeWidth={1.4} />}{mark === 'cross' && <path d="m5.300 5.300 3.400 3.400m0-3.400-3.400 3.400" {...stroke} strokeWidth={1.4} />}</>);
export const Dots = () => icon(14, <><circle cx="2.5" cy="7" r="1.3" /><circle cx="7" cy="7" r="1.3" /><circle cx="11.5" cy="7" r="1.3" /></>, 'currentColor');
export const Play = () => icon(16, <path d="M4.5 2.700v10.600a.6.6 0 0 0 .9.500l8.400-5.300a.6.6 0 0 0 0-1L5.400 2.200a.6.6 0 0 0-.9.500Z" />, 'currentColor');
export const Pause = () => icon(16, <><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" /><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" /></>, 'currentColor');
export const Check = () => icon(14, <path d="m3 7.300 2.700 2.700L11 4.300" {...stroke} strokeWidth={1.6} />);
export const Cross = () => icon(14, <path d="m3.500 3.500 7 7m0-7-7 7" {...stroke} strokeWidth={1.6} />);
export const Arrows = () => icon(14, <path d="M5 3.500 1.800 7 5 10.500M9 3.500 12.200 7 9 10.500" {...stroke} />);
export const Split = () => icon(14, <><rect x="1.5" y="2.500" width="11" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.3" /><path d="M7 1.300v11.400" {...stroke} strokeWidth={1.3} /></>);
export const Warn = () => icon(14, <><path d="M7 1.800 13 12H1L7 1.800Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /><path d="M7 5.800v2.900M7 10.300v.1" {...stroke} strokeWidth={1.4} /></>);
export const Branch = () => icon(14, <><circle cx="3.500" cy="3" r="1.500" stroke="currentColor" strokeWidth="1.3" /><circle cx="3.500" cy="11" r="1.500" stroke="currentColor" strokeWidth="1.3" /><circle cx="10.500" cy="5" r="1.500" stroke="currentColor" strokeWidth="1.3" /><path d="M3.500 4.500v5M10.500 6.500c0 2-2 2.500-7 3" {...stroke} strokeWidth={1.3} /></>);
export const Ring = () => icon(14, <circle cx="7" cy="7" r="4.800" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 2.400" />);
export const Share = () => icon(14, <path d="M7 8.500V1.800m0 0L4.500 4.300M7 1.800l2.500 2.500M3.500 6.500h-.3A1.200 1.200 0 0 0 2 7.700v3.600a1.200 1.200 0 0 0 1.200 1.200h7.600a1.200 1.200 0 0 0 1.200-1.200V7.700a1.200 1.200 0 0 0-1.200-1.200h-.3" {...stroke} strokeWidth={1.4} />);
export const Prev = () => icon(14, <path d="M8.500 3.500 5 7l3.500 3.500" {...stroke} />);
export const Next = () => icon(14, <path d="M5.500 3.500 9 7l-3.500 3.500" {...stroke} />);
export const Plus = () => icon(14, <path d="M7 2.500v9M2.500 7h9" {...stroke} />);
export const Search = () => icon(14, <><circle cx="6.2" cy="6.2" r="3.9" stroke="currentColor" strokeWidth="1.4" /><path d="m9.2 9.2 3 3" {...stroke} strokeWidth={1.4} /></>);
