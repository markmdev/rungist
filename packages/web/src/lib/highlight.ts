export type TokenKind = 'k' | 's' | 'c' | 'n' | '';
export interface Token { kind: TokenKind; text: string }
const pattern = /(\/\/.*$|#(?![0-9a-fA-F]{3,8}\b).*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|\b(import|from|export|const|let|function|return|if|else|for|while|await|async|new|type|interface|class|extends|throw|try|catch|finally|typeof|of|in|def|fn|pub|use|struct|impl)\b|\b(\d[\d_.]*)\b/g;
export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const m of line.matchAll(pattern)) {
    if (!m[0]) continue;
    if (m.index > last) tokens.push({ kind: '', text: line.slice(last, m.index) });
    tokens.push({ kind: m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : 'n', text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < line.length) tokens.push({ kind: '', text: line.slice(last) });
  return tokens;
}
export type DiffKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx';
export interface DiffLine { kind: DiffKind; gutter: string; text: string }
export function diffLines(diff: string): DiffLine[] {
  const lines = diff.replace(/\n$/, '').split('\n');
  let body = false;
  return lines.map(line => {
    if (line.startsWith('@@')) { body = true; return { kind: 'hunk', gutter: ' ', text: line }; }
    if (line.startsWith('diff --git ')) body = false;
    if (!body) return { kind: 'meta', gutter: ' ', text: line };
    if (line.startsWith('+')) return { kind: 'add', gutter: '+', text: line.slice(1) };
    if (line.startsWith('-')) return { kind: 'del', gutter: '-', text: line.slice(1) };
    return { kind: 'ctx', gutter: ' ', text: line.startsWith(' ') ? line.slice(1) : line };
  });
}
