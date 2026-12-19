import { assistantTitle, commitTitle, titleFor, truncateWords } from './parsers/shared.js';
import { MAX_DIFF_BYTES, MAX_TOOL_IO_BYTES, byteLength, truncateBytes } from './limits.js';
import { referencesOutsidePath, scrubForPublisher } from './privacy-audit.js';
import type { RedactionReport, RunGistBundle, ToolCall } from './schema.js';

export { auditAndScrubText, describeLeaks, scanTraceForLeaks } from './privacy-audit.js';
export type { LeakCategory, LeakFinding, PrivacyOptions } from './privacy-audit.js';

const rules: [string, string][] = [
  ['private-key', String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`],
  ['bearer', String.raw`\b[Bb]earer\s+[A-Za-z0-9._~+/-]{8,}={0,2}`],
  ['api-token', String.raw`\b(?:sk-(?:ant-)?|fw_|ghp_|gho_|github_pat_|xox[baprs]-|cfut_|rgm_|rgb_)[A-Za-z0-9_-]{8,}`],
  ['aws-key', String.raw`\bAKIA[0-9A-Z]{16}\b`],
  ['google-key', String.raw`\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])`],
  ['jwt', String.raw`\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+`],
  ['secret-assignment', String.raw`\b[A-Za-z0-9_]*?(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|DATABASE_URL)[A-Za-z0-9_]*=(?!\[REDACTED\])(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s"',;<>]+)`],
];
const secretPattern = new RegExp(rules.map(([name, source]) => `(?<${name.replaceAll('-', '_')}>${source})`).join('|'), 'g');
export function scanTextForSecrets(rawText: string): { ok: boolean; rule?: string } {
  secretPattern.lastIndex = 0;
  const hit = secretPattern.exec(rawText);
  const rule = hit && rules.find(([name]) => hit.groups?.[name.replaceAll('-', '_')] !== undefined)?.[0];
  return rule ? { ok: false, rule } : { ok: true };
}

const emailPattern = /\b[A-Za-z0-9_][A-Za-z0-9._%+'-]*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?![\w-]|\.[\w-])/g;
const gitHost = /^git@(?:github\.com|gitlab\.com|bitbucket\.org)$/i;
const boundary = String.raw`(?:^|[\s"'\x60=(:,;|<>\[+&])`;
const barePart = String.raw`(?:\\ |[^\s"'\x60<>()\[\],;|&])`;
const quotedPart = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|\x60[^\x60\r\n]*\x60)`;
const pathTail = String.raw`(?:${barePart}|${quotedPart})*`;
const roots = String.raw`/(?:Users|home|tmp|private|var|etc|opt|usr|Volumes|mnt|root|System|Library|Applications|proc|sys|dev)/`;
const windowsRoot = String.raw`(?:[A-Za-z]:[\\/]|\\\\[\w.-]+[\\/][\w.$-]+)`;
const homeBase = String.raw`(?:~(?:[\w.-]+(?=[\\/]))?|\$(?:\{(?:HOME|TMPDIR|XDG_CONFIG_HOME)\}|(?:HOME|TMPDIR|XDG_CONFIG_HOME)(?!\w)))`;
const fileScheme = '[Ff][Ii][Ll][Ee]://';
const remoteUrl = String.raw`\b(?!${fileScheme})[A-Za-z][\w+.-]*://[^\s"'\x60<>]+`;
const pathStart = String.raw`(?:${roots}|${windowsRoot}|${fileScheme}|${homeBase}[\\/]|\.\.[\\/])`;
const quotedPath = ['"', "'", '\x60'].map(q => String.raw`${q}(?:${pathStart}[^${q}\r\n]*|${homeBase}|\.\.)${q}${pathTail}`).join('|');
const pathSource = String.raw`${remoteUrl}|${boundary}(${quotedPath}|${pathStart}${pathTail}|(?:${homeBase}|\.\.)(?=$|[\s"'\x60<>()\[\],;|&]))`;
const pathPattern = new RegExp(pathSource, 'gm');
const prosePathPattern = new RegExp(String.raw`${pathSource}((?: [\p{L}\p{N}_-]+)* [\p{L}\p{N}_-]+\.[\w.-]+)?`, 'gmu');
const homeRelative = new RegExp(`^${homeBase}(?:[\\\\/]|$)`);
const parentRelative = /^\.\.(?:[\\/]|$)/;
const wholeQuoted = /^("|'|`)([^\r\n]*)\1$/;
const quotePattern = new RegExp(quotedPart, 'g');
const pathValue = (token: string): string => fromFileUri(token.replace(quotePattern, part => part.slice(1, -1)).replaceAll('\\ ', ' '));
const withheldInput = '[command withheld: named a path outside the workspace]';
const absolute = /^(?:[A-Za-z]:[\\/]|\\\\|\/|~|\$)/;
function fromFileUri(path: string): string {
  if (!/^file:\/\//i.test(path)) return path;
  try {
    const url = new URL(path), pathname = decodeURIComponent(url.pathname);
    return url.hostname && url.hostname !== 'localhost' ? `\\\\${url.hostname}${pathname.replaceAll('/', '\\')}` : pathname.replace(/^\/(?=[A-Za-z]:\/)/, '');
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof URIError)) throw error;
    return path;
  }
}
// WHY: the match is case-sensitive, so a route such as /users/42/posts is left as the source wrote it.
const homePattern = new RegExp(String.raw`${remoteUrl}|(/(?:Users|home)/[^/\s"'\\]+/|[A-Za-z]:\\[Uu]sers\\[^\\\s"']+\\)`, 'g');
const system = ['/usr/bin', '/bin', '/opt/homebrew', '/dev/null'];
function normalize(path: string): string {
  if (path.startsWith('/')) path = path.replaceAll('\\ ', ' ');
  path = path.replaceAll('\\', '/');
  const unc = path.startsWith('//'), windows = unc || /^[A-Za-z]:\//.test(path), parts: string[] = [];
  const floor = unc ? 2 : windows ? 1 : 0;
  for (const p of path.split('/')) { if (p === '..') { if (parts.length > floor) parts.pop(); } else if (p && p !== '.') parts.push(p); }
  const result = (unc ? '//' : windows ? '' : '/') + parts.join('/');
  return windows ? result.toLowerCase() : result;
}
function contains(root: string, path: string): boolean { return root === '/' ? path.startsWith('/') : path === root || path.startsWith(root + '/'); }
function workspacePath(root: string, path: string): boolean { return !homeRelative.test(path) && contains(normalize(root), normalize(path)); }
function systemPath(path: string): boolean { return system.some(p => contains(p, normalize(path))); }
const cwdPath = (repoRoot: string, cwd?: string): string => cwd && absolute.test(cwd) ? cwd : `${repoRoot}/${cwd ?? ''}`;
const outsideParent = (repoRoot: string, relative: string, cwd?: string): boolean => !workspacePath(repoRoot, `${cwdPath(repoRoot, cwd)}/${relative}`);
export function isOutsideWorkspace(repoRoot: string, input: string, output: string, itemCwd?: string): boolean {
  if (itemCwd && !workspacePath(repoRoot, cwdPath(repoRoot, itemCwd))) return true;
  for (const text of [input, output]) {
    for (const [, token] of text.matchAll(pathPattern)) {
      if (!token) continue;
      const path = pathValue(token);
      if (parentRelative.test(path) ? outsideParent(repoRoot, path, itemCwd) : !workspacePath(repoRoot, path) && !systemPath(path)) return true;
    }
  }
  return false;
}
export interface RedactOptions { repoRoot?: string; literalValues?: readonly string[]; sensitiveFilenames?: readonly string[] }
export function createRedactor(options: RedactOptions, report: RedactionReport) {
  const counts = new Map(report.replaced.map(({ rule, count }) => [rule, count]));
  const record = (rule: string, replacement: string) => { counts.set(rule, (counts.get(rule) ?? 0) + 1); return replacement; };
  const literalSet = new Set(options.literalValues);
  function scrub(value: string, cwd?: string, prose = false, code = false): string {
    const root = options.repoRoot;
    value = scrubForPublisher(value, options, record, code);
    value = value.replace(prose ? prosePathPattern : pathPattern, (match: string, token?: string, tail?: string) => {
      if (!token) return match;
      const path = pathValue(token);
      if (parentRelative.test(path) ? !root || !outsideParent(root, path, cwd) : (!root && !homeRelative.test(path)) || systemPath(path)) return match;
      const suffixText = prose ? tail ?? '' : '';
      const prefix = match.slice(0, match.length - token.length - suffixText.length), quote = wholeQuoted.exec(token)?.[1] ?? '';
      if (root && workspacePath(root, path) && !parentRelative.test(path)) {
        const original = path.replaceAll('\\', '/');
        const base = root.replaceAll('\\', '/').replace(/\/$/, '');
        const suffix = /^[A-Za-z]:/.test(original) ? original.toLowerCase().startsWith(base.toLowerCase() + '/') : original.startsWith(base + '/');
        return prefix + quote + record('workspace-path', suffix && !original.split('/').includes('..') ? './' + original.slice(base.length + 1) : '.') + quote + suffixText;
      }
      return prefix + quote + record('outside-path', '[OUTSIDE_WORKSPACE]') + quote + (/["'`]/.test(token) ? suffixText : '');
    });
    value = value.replace(secretPattern, (...args: unknown[]) => {
      const groups = args.at(-1) as Record<string, string | undefined>;
      return record(Object.keys(groups).find(k => groups[k] !== undefined)!.replaceAll('_', '-'), '[REDACTED]');
    });
    // WHY: a Git SSH remote is shaped like an address but names a public host, so it stays.
    value = value.replace(emailPattern, (email: string, offset: number, text: string) => {
      const before = text.slice(Math.max(0, offset - 6), offset), end = offset + email.length;
      if (gitHost.test(email) && (/^:[\w.~%/-]+\/[\w.~%/-]+/.test(text.slice(end)) || (before === 'ssh://' && /^(?:[/:])/.test(text[end] ?? '')))) return email;
      return record(literalSet.has(email) ? 'literal' : 'email-address', '[REDACTED]');
    });
    return value.replace(homePattern, (match: string, path?: string) => path ? record('home-path', '~/') : match);
  }
  function tool(call: ToolCall, cwd?: string, forceOutside = false): ToolCall {
    const result = { ...call };
    if (forceOutside || call.withheld === 'outside-workspace' || referencesOutsidePath(call.input, options.repoRoot) || referencesOutsidePath(call.output ?? '', options.repoRoot) || (options.repoRoot && isOutsideWorkspace(options.repoRoot, call.input, call.output ?? '', cwd))) {
      if (result.output !== undefined) report.withheldOutputs++;
      delete result.output;
      return { ...result, name: scrub(result.name), input: withheldInput, withheld: 'outside-workspace' };
    }
    const name = scrub(result.name);
    result.name = name;
    for (const key of ['input', 'output'] as const) {
      if (result[key] === undefined) continue;
      const value = scrub(result[key], cwd);
      if (byteLength(value) > MAX_TOOL_IO_BYTES) result.truncated = true;
      result[key] = truncateBytes(value, MAX_TOOL_IO_BYTES);
    }
    return result;
  }
  return { text: (value: string) => scrub(value, undefined, true), code: (value: string) => scrub(value, undefined, true, true), tool, finish() { report.replaced = [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([rule, count]) => ({ rule, count })); } };
}
export function redactBundle(bundle: RunGistBundle, options: RedactOptions, cwds: WeakMap<ToolCall, string> = new WeakMap(), outside: WeakSet<ToolCall> = new WeakSet()): RunGistBundle {
  const clean = structuredClone(bundle);
  const r = createRedactor(options, clean.redaction);
  clean.title = r.text(clean.title);
  clean.summary = r.text(clean.summary);
  if (clean.playbook) clean.playbook.markdown = r.text(clean.playbook.markdown);
  for (const session of clean.sessions) {
    session.provider = r.text(session.provider);
    session.requestedModel = r.text(session.requestedModel);
    if (session.cliVersion !== undefined) session.cliVersion = r.text(session.cliVersion);
    if (session.reportedModels) session.reportedModels = session.reportedModels.map(r.text);
    if (session.routedModels) session.routedModels = session.routedModels.map(r.text);
    if (session.repo) { session.repo.url = r.text(session.repo.url); session.repo.branch = r.text(session.repo.branch); }
  }
  for (const [i, step] of clean.steps.entries()) {
    if (step.commit) step.commit.message = r.text(step.commit.message);
    if (step.prompt !== undefined) step.prompt = r.text(step.prompt);
    step.messages = step.messages.map(r.text);
    step.tools = bundle.steps[i].tools.map(call => r.tool(call, cwds.get(call), outside.has(call)));
    const outsideTool = step.tools.some(t => t.withheld === 'outside-workspace');
    if (outsideTool && step.changes?.source === 'tool') delete step.changes;
    if (step.commit) step.title = commitTitle(step.commit);
    else if (outsideTool) {
      const visible = step.tools.find(t => !t.withheld);
      step.title = visible ? titleFor(visible) : 'Inspect outside path';
    } else {
      step.title = truncateWords(r.text(step.title), 56);
      if (step.kind === 'milestone' && /^(?:Agent response|Run command|Run verification script|Check running command)$/.test(step.title)) step.title = assistantTitle(step.messages) ?? step.title;
    }
    if (step.changes) for (const f of step.changes.files) {
      f.path = r.text(f.path);
      if (f.diff !== undefined) {
        f.diff = r.code(f.diff);
        if (byteLength(f.diff) > MAX_DIFF_BYTES) delete f.diff;
      }
    }
    if (step.checkpoint?.caption !== undefined) step.checkpoint.caption = r.text(step.checkpoint.caption);
    if (step.checkpoint?.tests) step.checkpoint.tests.summary = r.text(step.checkpoint.tests.summary);
  }
  r.finish();
  return clean;
}
