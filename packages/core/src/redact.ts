import { commitTitle } from './parsers/shared.js';
import { MAX_DIFF_BYTES, MAX_TOOL_IO_BYTES, byteLength, truncateBytes } from './limits.js';
import type { RedactionReport, RunGistBundle, ToolCall } from './schema.js';

const rules: [string, string][] = [
  ['private-key', String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`],
  ['bearer', String.raw`\b[Bb]earer\s+[A-Za-z0-9._~+/-]{8,}={0,2}`],
  ['api-token', String.raw`\b(?:sk-(?:ant-)?|fw_|ghp_|gho_|github_pat_|xox[baprs]-|cfut_|rgm_)[A-Za-z0-9_-]{8,}`],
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

const boundary = String.raw`(?:^|[\s"'\x60=(:,;|<>\[+&])`;
const pathTail = String.raw`(?:\\ |[^\s"'\x60<>()\[\],;|&])*`;
const roots = String.raw`/(?:Users|home|tmp|private|var|etc|opt|usr|Volumes|mnt|root|System|Library|Applications|proc|sys|dev)/`;
const windowsRoot = String.raw`(?:[A-Za-z]:[\\/]|\\\\[\w.-]+[\\/][\w.$-]+)`;
const home = String.raw`(?:~(?:[\w.-]+(?=[\\/]))?|\$(?:\{(?:HOME|TMPDIR|XDG_CONFIG_HOME)\}|(?:HOME|TMPDIR|XDG_CONFIG_HOME)(?!\w)))(?:[\\/]${pathTail}|(?=$|[\s"'\x60<>()\[\],;|&]))`;
const fileScheme = '[Ff][Ii][Ll][Ee]://';
const remoteUrl = String.raw`\b(?!${fileScheme})[A-Za-z][\w+.-]*://[^\s"'\x60<>]+`;
const pathPattern = new RegExp(String.raw`${remoteUrl}|${boundary}((?:${roots}|${windowsRoot}|${fileScheme})${pathTail}|${home})`, 'gm');
const parentPattern = new RegExp(String.raw`${boundary}(\.\.(?:[\\/]${pathTail}|(?=$|[\s"'\x60<>()\[\],;|&])))`, 'gm');
const homeRelative = new RegExp(`^${home}$`);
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
const homePattern = new RegExp(String.raw`${remoteUrl}|(/(?:Users|home)/[^/\s"'\\]+/|[A-Za-z]:\\Users\\[^\\\s"']+\\)`, 'gi');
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
      const path = fromFileUri(token);
      if (!workspacePath(repoRoot, path) && !systemPath(path)) return true;
    }
    for (const [, relative] of text.matchAll(parentPattern)) if (outsideParent(repoRoot, relative, itemCwd)) return true;
  }
  return false;
}
export interface RedactOptions { repoRoot?: string; literalValues?: readonly string[] }
export function createRedactor(options: RedactOptions, report: RedactionReport) {
  const counts = new Map(report.replaced.map(({ rule, count }) => [rule, count]));
  const literals = [...new Set(options.literalValues?.filter(Boolean))].sort((a, b) => b.length - a.length);
  const literalPattern = literals.length ? new RegExp(literals.map(s => {
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return s.length <= 8 && /^[A-Za-z0-9_-]+$/.test(s) ? `\\b${escaped}\\b` : escaped;
  }).join('|'), 'g') : undefined;
  const record = (rule: string, replacement: string) => { counts.set(rule, (counts.get(rule) ?? 0) + 1); return replacement; };
  function scrub(value: string, cwd?: string): string {
    value = value.replace(secretPattern, (...args: unknown[]) => {
      const groups = args.at(-1) as Record<string, string | undefined>;
      return record(Object.keys(groups).find(k => groups[k] !== undefined)!.replaceAll('_', '-'), '[REDACTED]');
    });
    const root = options.repoRoot;
    value = value.replace(pathPattern, (match: string, token?: string) => {
      if (!token || (!root && !homeRelative.test(token))) return match;
      const path = fromFileUri(token);
      if (systemPath(path)) return match;
      const prefix = match.slice(0, match.length - token.length);
      if (root && workspacePath(root, path)) {
        const original = path.replaceAll('\\', '/');
        const base = root.replaceAll('\\', '/').replace(/\/$/, '');
        const suffix = /^[A-Za-z]:/.test(original) ? original.toLowerCase().startsWith(base.toLowerCase() + '/') : original.startsWith(base + '/');
        return prefix + record('workspace-path', suffix && !original.split('/').includes('..') ? './' + original.slice(base.length + 1) : '.');
      }
      return prefix + record('outside-path', '[OUTSIDE_WORKSPACE]');
    });
    if (root) value = value.replace(parentPattern, (match: string, relative: string) => outsideParent(root, relative, cwd)
      ? match.slice(0, -relative.length) + record('outside-path', '[OUTSIDE_WORKSPACE]') : match);
    value = value.replace(homePattern, (match: string, path?: string) => path ? record('home-path', '~/') : match);
    return literalPattern ? value.replace(literalPattern, () => record('literal', '[REDACTED]')) : value;
  }
  function tool(call: ToolCall, cwd?: string, forceOutside = false): ToolCall {
    const result = { ...call };
    if (forceOutside || (options.repoRoot && isOutsideWorkspace(options.repoRoot, call.input, call.output ?? '', cwd))) {
      if (result.output !== undefined) report.withheldOutputs++;
      delete result.output;
      result.withheld = 'outside-workspace';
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
  return { text: (value: string) => scrub(value), tool, finish() { report.replaced = [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([rule, count]) => ({ rule, count })); } };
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
    if (session.repo) { session.repo.url = r.text(session.repo.url); session.repo.branch = r.text(session.repo.branch); }
  }
  for (const [i, step] of clean.steps.entries()) {
    if (step.commit) {
      step.commit.message = r.text(step.commit.message);
      step.title = commitTitle(step.commit);
    } else step.title = r.text(step.title);
    if (step.prompt !== undefined) step.prompt = r.text(step.prompt);
    step.messages = step.messages.map(r.text);
    step.tools = bundle.steps[i].tools.map(call => r.tool(call, cwds.get(call), outside.has(call)));
    if (step.changes) for (const f of step.changes.files) {
      f.path = r.text(f.path);
      if (f.diff !== undefined) {
        f.diff = r.text(f.diff);
        if (byteLength(f.diff) > MAX_DIFF_BYTES) delete f.diff;
      }
    }
    if (step.checkpoint?.caption !== undefined) step.checkpoint.caption = r.text(step.checkpoint.caption);
    if (step.checkpoint?.tests) step.checkpoint.tests.summary = r.text(step.checkpoint.tests.summary);
  }
  r.finish();
  return clean;
}
