import { BRAND_VIEW, brandMarkSvg } from '@rungist/core';

const MARKUP = { __html: brandMarkSvg() };

// WHY: the page's content policy forbids inline styles, so the mark is drawn with presentation attributes only and animated from the stylesheet.
export const BrandMark = ({ size = 36 }: { size?: number }) => <svg className="bmark" width={size} height={size} viewBox={BRAND_VIEW} aria-hidden="true" dangerouslySetInnerHTML={MARKUP} />;
export const Wordmark = () => <b className="wordmark">How<span>I</span>Cooked</b>;
