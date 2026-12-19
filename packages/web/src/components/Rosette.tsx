import { useId, useMemo } from 'react';
import { BRAND_PETALS, SEAL_EXTENT, sealGeometry, sealMarkSvg, sealSvg } from '@rungist/core';

const VIEW = `${-SEAL_EXTENT} ${-SEAL_EXTENT} ${SEAL_EXTENT * 2} ${SEAL_EXTENT * 2}`;
export type SealState = 'checking' | 'sealed' | 'void' | 'quiet';
const spoken: Record<SealState, string> = { checking: 'Seal being recomputed', sealed: 'Seal unaltered', void: 'Seal void', quiet: 'Seal not minted yet' };
const scoped = (id: string): string => `rs${id.replace(/[^A-Za-z0-9]/g, '')}`;

// WHY: the page's content policy forbids inline styles, so the seal is drawn with presentation attributes only and animated from the stylesheet.
export function Rosette({ digest, size, state = 'sealed' }: { digest: string; size: number; state?: SealState }) {
  const id = scoped(useId()), quiet = state === 'quiet';
  const markup = useMemo(() => sealSvg(sealGeometry(digest), { id, quiet, sweep: !quiet }), [digest, id, quiet]);
  return <svg className={`rosette ${state}`} width={size} height={size} viewBox={VIEW} role="img" aria-label={`${spoken[state]}. Drawn from sha256:${digest}`} dangerouslySetInnerHTML={{ __html: markup }} />;
}

export const petalsOf = (digest: string | undefined): number => digest && /^[a-f0-9]{64}$/.test(digest) ? sealGeometry(digest).petals : BRAND_PETALS;
export function Mark({ size = 22, petals = BRAND_PETALS }: { size?: number; petals?: number }) {
  const id = scoped(useId()), markup = useMemo(() => sealMarkSvg(id, petals), [id, petals]);
  return <svg className="mark" width={size} height={size} viewBox={VIEW} aria-hidden="true" dangerouslySetInnerHTML={{ __html: markup }} />;
}
