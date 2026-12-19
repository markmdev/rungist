import { newReport } from './parsers/shared.js';
import { createRedactor, scanTextForSecrets } from './redact.js';
import type { RedactOptions } from './redact.js';

export interface PrivacyOptions extends RedactOptions {
  allowSyntheticEmails?: boolean;
}
export type LeakCategory = 'email' | 'credential' | 'authorization' | 'url-credentials' | 'high-entropy' |
  'outside-path' | 'workspace-path' | 'literal' | 'sensitive-filename';
export interface LeakFinding {
  severity: 'high' | 'medium';
  category: LeakCategory;
  location: string;
  redactedPreview: string;
}

const email = /(?<![\p{L}\p{N}.!#$%&'*+=?^_{}|\x60~-])(?:"(?:[^"\\\r\n]|\\.)+"|[\p{L}\p{N}.!#$%&'*+=?^_{}|\x60~-][\p{L}\p{N}.!#$%&'*+/=?^_{}|\x60~-]{0,255})@(?:\[[\da-f:.]+\]|(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,})(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-])/giu;
const remote = /^(?:git@(?:github\.com|gitlab\.com|bitbucket\.org))$/i;
const authUrl = /(\b[a-z][\w+.-]{0,32}:\/\/)[^\s/@<>"']+:[^\s/@<>"']*@(?=[^\s/])/gi;
const authorization = /\b(?:bearer\s+[\w.+~/-]+|basic\s+[a-z0-9+/]{4,})={0,2}/gi;
function basicCredentials(value: string): boolean {
  try { return atob(value).includes(':'); }
  catch (error) {
    if (error instanceof DOMException && error.name === 'InvalidCharacterError') return false;
    throw error;
  }
}
const assignment = /(?<![\w-])([\w-]*(?:api[_-]?key|password|passwd|access[_-]?key|private[_-]?key|secret|token|database[_-]?url)["']?\s*[:=]\s*)(?!["']?\[(?:REDACTED|OUTSIDE_WORKSPACE)\b)("[^"\r\n]+"|'[^'\r\n]+'|[^\s"',;<>}\]]+)/gi;
const prefixed = /\b(?:sk[-_](?:ant-)?|fw_|gh[pousr]_|github_pat_|xox[baprs]-|cfut_|rgm_)[A-Za-z0-9_-]{6,}|\b(?:AKIA|ASIA)[0-9A-Z]{16,}|\bAIza[\w-]{30,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const opaque = /[A-Za-z0-9_+/-]{28,}={0,2}/g;
const escape = (s: string) => s.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');

function highEntropy(token: string): boolean {
  if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(token)) return false;
  if (/^(?:[a-z][\w-]*\/){2,}/.test(token)) return false;
  if (!/[a-z]/i.test(token) || !/\d/.test(token)) return false;
  const hex = /^[a-f0-9]{32,}$/i.test(token);
  if (!hex && !/[A-Z_+/]/.test(token)) return false;
  const counts = new Map<string, number>();
  for (const c of token) counts.set(c, (counts.get(c) ?? 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const probability = n / token.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= (hex ? 3.45 : 4.15);
}

const pathStart = /(?:^|[\s"'=\x60(,;:<>\[+|&])((?:file:\/\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/]|\/(?=[^\s/*])|~[\w.-]*[\\/]|(?:\$(?:\{(?:HOME|TMPDIR)\}|HOME|TMPDIR)|%USERPROFILE%)[\\/]|(?:[\w.-]+[\\/])*\.\.[\\/]))/gim;
// WHY: source code is full of slashes that are not paths, so in a diff only a path rooted in someone's home directory counts.
const homeStart = /(?<![\w./\\~])((?:file:\/\/(?:localhost)?)?(?:\/(?:Users|home)\/(?=[\w.-])|[A-Za-z]:[\\/]{1,2}[Uu]sers[\\/]{1,2}(?=[\w.-]))|~[\\/](?=[\w.-]))/g;
const spaceTail = /^(?: [\p{L}\p{N}_().+-][\p{L}\p{N}_().+\\/-]*)* [\p{L}\p{N}_().+-][\p{L}\p{N}_().+\\/-]*\.[a-z\d_-]{1,12}\b/iu;
const boundary = /[\s\x60"'<>|,;&\])]/;
const quote = /["'\x60]/;
function relative(path: string, root: string | undefined): string | undefined {
  if (!root) return;
  const normalize = (v: string) => v.replaceAll('\\', '/').replace(/\/+/g, '/').replace(/\/$/, '');
  const value = normalize(path), base = normalize(root);
  if (!base || value.split('/').includes('..') || /%(?:2e|2f|5c)/i.test(value)) return;
  const windows = /^[a-z]:/i.test(base);
  const a = windows ? value.toLowerCase() : value, b = windows ? base.toLowerCase() : base;
  if (a === b) return '.';
  if (a.startsWith(b + '/')) return './' + value.slice(base.length + 1);
}
type Replace = (category: LeakCategory) => string;
function paths(text: string, root: string | undefined, hide: Replace, outsideNames?: Set<string>, starts = pathStart): string {
  const pattern = new RegExp(starts);
  let result = '', last = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    const start = pattern.lastIndex - m[1].length;
    let end = pattern.lastIndex;
    let open = quote.test(text[start - 1] ?? '') ? text[start - 1] : '';
    let quoted = !!open, brackets = 0;
    while (end < text.length && !/[\r\n]/.test(text[end])) {
      const c = text[end];
      if (c === '\\' && /[ ()'"]/.test(text[end + 1] ?? '')) { end += 2; continue; }
      if (open) {
        if (open === c) { open = ''; if (text[start - 1] === c && !/[\\/]/.test(text[end + 1] ?? '')) break; }
      } else if (quote.test(c) && /[\\/]/.test(text[end - 1])) { open = c; quoted = true; }
      else if (c === '[' || c === '(') brackets++;
      else if (brackets && (c === ']' || c === ')')) brackets--;
      else if (c === "'" && /\w/.test(text[end + 1] ?? '')) { end++; continue; }
      else if (!brackets && boundary.test(c)) break;
      end++;
    }
    const raw = text.slice(start, end);
    const before = text.slice(Math.max(0, start - 50), start);
    if (/^\/(?!home\/|users\/)[\w:-]+(?:\/[\w:-]+)*$/i.test(raw) &&
      /\b(?:fetch|route|get|post|put|patch|delete)\(\s*["'\x60]$/i.test(before)) continue;
    if (/[=(,:]\s*$/.test(before) && /^\/\[[^\]\r\n]+\]\/[dgimsuvy]*$/.test(raw)) continue;
    // WHY: inside sed's s/old/new/ an unescaped slash is a delimiter, so what follows it is never a path.
    if (/(?:^|[\s'"\x60;{])s\/(?:[^/\s\\]|\\.)*(?:\/(?:[^/\s\\]|\\.)*)?$/.test(before) && !/^\/(?:Users|home)\//i.test(raw)) continue;
    // WHY: `</div>` and `/>` are markup, which web transcripts are full of, and no file path is written that way.
    if (text[end] === '>' && (raw === '/' || text[start - 1] === '<' && /^\/[A-Za-z][\w:.-]*$/.test(raw))) continue;
    if (!quoted) end += spaceTail.exec(text.slice(end))?.[0].length ?? 0;
    pattern.lastIndex = end;
    const path = text.slice(start, end).replace(/["'\x60]/g, '').replaceAll('\\ ', ' ').replace(/^file:\/\/(?:localhost)?/i, '');
    if (raw === '/dev/null' && end === start + raw.length) continue;
    const local = relative(path, root);
    if (outsideNames && local === undefined) {
      const name = path.split(/[\\/]/).at(-1);
      if (name && /.\.[a-z0-9]{1,12}$/i.test(name)) outsideNames.add(name);
    }
    const replacement = hide(local === undefined ? 'outside-path' : 'workspace-path');
    result += text.slice(last, start) + (local ?? replacement);
    last = end;
  }
  return result + text.slice(last);
}

export function referencesOutsidePath(text: string, repoRoot?: string): boolean {
  let outside = false;
  paths(text, repoRoot, rule => {
    if (rule === 'outside-path') outside = true;
    return '';
  });
  return outside;
}

export function scrubForPublisher(text: string, options: PrivacyOptions, record: (rule: string, replacement: string) => string, code = false): string {
  return scrubPrivacyExtras(text, options, rule => record(rule === 'email' ? 'email-address' : rule,
    rule === 'outside-path' ? '[OUTSIDE_WORKSPACE]' : '[REDACTED]'), code);
}

// WHY: a diff is source code, where regex literals, route strings and env lookups look like paths and assignments. Code keeps the exact-shape rules and home-directory paths only.
function scrubPrivacyExtras(text: string, options: PrivacyOptions, record: (category: LeakCategory, replacement: string) => string, code = false): string {
  const hide = (category: LeakCategory) => record(category, '[REDACTED:' + category + ']');
  text = text.replace(authUrl, (_, scheme: string) => { hide('url-credentials'); return scheme; });
  text = text.replace(authorization, (value: string, offset: number, source: string) => {
    if (/^basic/i.test(value) && !/authorization["']?\s*[:=]\s*["']?$/i.test(source.slice(Math.max(0, offset - 24), offset)) &&
      !basicCredentials(value.slice(5).trim())) return value;
    return hide('authorization');
  });
  if (!code) text = text.replace(assignment, (_, key: string, value: string) => {
    const placeholder = hide('credential');
    if (/=\s*$/.test(key)) return '[REDACTED]';
    const delimiter = /^["']/.test(value) ? value[0] : '';
    return key + delimiter + placeholder + delimiter;
  });
  const namesOutside = new Set(options.sensitiveFilenames);
  text = paths(text, options.repoRoot, hide, namesOutside, code ? homeStart : pathStart);
  const diff = /^@@ .+ @@/m.test(text);
  if (text.includes('@')) text = text.replace(email, (match: string, offset: number, source: string) => {
    // WHY: the address grammar allows a leading quote, but in a transcript it is the shell's or the prose's opening quote.
    const opening = /^['\x60]+/.exec(match)?.[0] ?? '', address = match.slice(opening.length), tail = source.slice(offset + match.length);
    if (remote.test(address) && (/^:[\w.~%/-]+\/[\w.~%/-]+/.test(tail) ||
      (source.slice(Math.max(0, offset - 6), offset) === 'ssh://' && /^[/:]/.test(tail)))) return match;
    if (options.allowSyntheticEmails && /\.(?:test|example)$/i.test(address)) return match;
    const marker = !opening && diff && (offset === 0 || source[offset - 1] === '\n') && /^[+-]/.test(address) ? address[0] : '';
    return opening + marker + hide('email');
  });
  text = text.replace(prefixed, () => hide('credential'));
  for (const [values, category] of [[[...namesOutside], 'sensitive-filename'], [options.literalValues, 'literal']] as const) {
    const names = [...new Set(values?.filter(Boolean))].sort((a, b) => b.length - a.length);
    if (names.length) {
      // WHY: a short publisher value such as an account name is matched as a whole word, so "ada" leaves "adapter" alone.
      const pattern = names.map(s => category === 'sensitive-filename' ? s.split(' ').map(escape).join('(?: |\\\\ |%20)')
        : s.length <= 8 && /^[A-Za-z0-9_-]+$/.test(s) ? `\\b${escape(s)}\\b` : escape(s)).join('|');
      text = text.replace(new RegExp(pattern, category === 'sensitive-filename' ? 'gi' : 'g'), () => hide(category));
    }
  }
  return code ? text : text.replace(opaque, value => highEntropy(value) ? hide('high-entropy') : value);
}

export function auditAndScrubText(text: string, options: PrivacyOptions = {}, code = false): { text: string; findings: LeakFinding[] } {
  const findings: LeakFinding[] = [];
  const hide = (category: LeakCategory, redactedPreview: string) => {
    const severity = category === 'email' || category.endsWith('-path') ? 'medium' : 'high';
    findings.push({ category, severity, location: '$', redactedPreview });
    return redactedPreview;
  };
  text = scrubPrivacyExtras(text, options, hide, code);
  if (!scanTextForSecrets(text).ok) {
    const report = newReport(), base = createRedactor({}, report);
    text = base.text(text);
    base.finish();
    for (const rule of report.replaced) for (let n = 0; n < rule.count; n++) hide('credential', '[REDACTED:credential]');
  }
  return { text, findings };
}

const fields = new Set(('title summary sessions steps assets redaction playbook provenance provider requestedModel cliVersion ' +
  'repo url branch startCommit messages tools prompt commit message changes files path diff checkpoint caption tests ' +
  'name input output rule dropped replaced markdown reportedModels routedModels usage agent kind').split(' '));
export function scanTraceForLeaks(trace: unknown, options: PrivacyOptions = {}): LeakFinding[] {
  const findings: LeakFinding[] = [], seen = new WeakSet<object>();
  const pending: { value: unknown; location: string }[] = [{ value: trace, location: '$' }];
  function inspect(text: string, location: string, code = false) {
    for (const hit of auditAndScrubText(text, options, code).findings) findings.push({ ...hit, location });
  }
  while (pending.length) {
    const { value, location } = pending.pop()!;
    if (typeof value === 'string') inspect(value, location, /\.changes\.files\[\d+\]\.diff$/.test(location));
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) pending.push({ value: value[i], location: location + '[' + i + ']' });
    } else {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, item] = entries[i];
        const slot = location + '[#' + i + ']';
        inspect(key, slot + '.key');
        if (typeof item === 'string' && item && /^(?:api[_-]?key|password|passwd|secret|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key)$/i.test(key) &&
          !/^\[REDACTED(?::[\w-]+)?\]$/.test(item)) {
          findings.push({ severity: 'high', category: 'credential', location: slot, redactedPreview: '[REDACTED:credential]' });
        }
        pending.push({ value: item, location: fields.has(key) ? location + '.' + key : slot });
      }
    }
  }
  return findings;
}
export function describeLeaks(findings: readonly LeakFinding[], limit = 5): string {
  const shown = findings.slice(0, limit).map(f => `${f.category} (${f.severity}) at ${f.location}`);
  return `${findings.length} unscrubbed ${findings.length === 1 ? 'value' : 'values'}: ${shown.join('; ')}${findings.length > limit ? `; and ${findings.length - limit} more` : ''}`;
}
