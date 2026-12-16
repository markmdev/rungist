import { useMemo } from 'react';
import { diffLines, tokenize } from '../lib/highlight.js';

const MAX_LINES = 700;
export function Diff({ diff }: { diff: string }) {
  const lines = useMemo(() => diffLines(diff), [diff]);
  return (
    <div className="code">
      {lines.slice(0, MAX_LINES).map((line, i) => (
        <span key={i} className={`ln ${line.kind === 'ctx' ? '' : line.kind}`} data-g={line.gutter}>
          {line.kind === 'hunk' || line.kind === 'meta' ? line.text : tokenize(line.text).map((t, k) => t.kind ? <span key={k} className={`t-${t.kind}`}>{t.text}</span> : t.text)}
        </span>
      ))}
      {lines.length > MAX_LINES && <span className="more">{lines.length - MAX_LINES} more lines in this diff</span>}
    </div>
  );
}
export function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return <>{parts.map((part, i) => part.startsWith('**') && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b> : part.startsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part)}</>;
}
export function Prose({ text }: { text: string }) {
  return <>{text.split('\n').map((line, i) => <span key={i}>{i > 0 && '\n'}<Inline text={line} /></span>)}</>;
}
