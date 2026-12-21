import { traceFacts } from '@rungist/core';
import type { RunGistBundle, RunStep, ToolCall } from '@rungist/core';
import { clipWords, plural } from './format.js';
import { agentName, cachedShare, commandOf, failed, priorShot, promptForStep, safeRepoUrl, startsPrompt } from './model.js';

type Checkpoint = NonNullable<RunStep['checkpoint']>;
export interface Chapter {
  number: number; steps: number[]; session: number; startedAt: string; endedAt: string;
  prompt: { step: number; text: string; edited: boolean } | undefined;
  promptState: 'own' | 'continues' | 'unpublished' | 'none'; newSession: boolean;
  commit: { step: number; sha: string; subject: string; url: string | undefined } | undefined;
  files: number; additions: number; deletions: number; tools: number; failed: number;
  tests: Checkpoint['tests'];
  checkpoint: { step: number; asset: string; caption: string | undefined; capturedBy: Checkpoint['capturedBy']; before: number } | undefined;
}

const firstLine = (text: string): string => text.split('\n').find(line => line.trim())?.trim() ?? '';
const subjectOf = (message: string): string => {
  const subject = firstLine(message).replace(/^[a-z]+(?:\([^)]*\))?!?:\s+/, '');
  return subject ? subject[0].toUpperCase() + subject.slice(1) : firstLine(message);
};
const LEAD = 220;
// WHY: the lead is only ever the agent's own record (commit, caption, reply), so a prompt can never be shown as its answer.
export function leadOf(steps: readonly RunStep[]): string | undefined {
  const commit = steps.findLast(s => s.commit)?.commit, caption = steps.findLast(s => s.checkpoint?.caption?.trim())?.checkpoint?.caption?.trim();
  if (commit) return clipWords(subjectOf(commit.message), LEAD);
  if (caption) return clipWords(caption, LEAD);
  const said = steps.flatMap(s => s.messages).findLast(m => m.trim());
  if (!said) return undefined;
  const line = firstLine(said).replace(/[*`]/g, ''), [, first, second] = line.match(/^(.*?[.!?])(?:\s+(.*?[.!?]))?(?=\s|$)/) ?? [];
  return clipWords(first === undefined ? line : second !== undefined && first.length + second.length < LEAD ? `${first} ${second}` : first, LEAD);
}

export function chapters(bundle: RunGistBundle): Chapter[] {
  const { steps } = bundle, groups: { steps: number[]; opens: boolean }[] = [];
  let closed = true;
  for (const [i, step] of steps.entries()) {
    const opens = startsPrompt(steps, i);
    if (opens || closed) groups.push({ steps: [i], opens });
    else groups.at(-1)!.steps.push(i);
    closed = !!step.commit;
  }
  const merged: typeof groups = [];
  for (const group of groups) {
    const before = merged.at(-1), closed = before?.steps.findLast(i => steps[i].commit), sha = closed === undefined ? undefined : steps[closed].commit?.sha;
    // WHY: a checkpoint taken after a commit cites that same commit, so it belongs to the chapter the commit closed.
    const hasCommit = group.steps.some(i => steps[i].commit && steps[i].commit?.sha !== sha);
    if (before && !group.opens && !hasCommit) before.steps.push(...group.steps);
    else merged.push(group);
  }
  return merged.map((group, n) => {
    const mine = group.steps.map(i => steps[i]), first = mine[0], final = mine.at(-1)!;
    const committed = mine.findLast(s => s.commit), shot = mine.findLast(s => s.checkpoint?.asset);
    const repo = safeRepoUrl(bundle.sessions[first.session]?.repo?.url)?.replace(/\.git$/, '').replace(/\/$/, '');
    const paths = new Set<string>();
    let additions = 0, deletions = 0;
    for (const step of mine) for (const file of step.changes?.files ?? []) { paths.add(file.path); additions += file.additions; deletions += file.deletions; }
    const own = group.opens && first.prompt?.trim() ? { step: first.index, text: first.prompt.trim(), edited: first.promptEdited === true } : undefined;
    const missing = group.opens && !own ? promptForStep(steps, first.index) : undefined;
    const caption = shot?.checkpoint?.caption?.trim() || undefined;
    return {
      number: n + 1, steps: group.steps, session: first.session, startedAt: first.startedAt, endedAt: final.endedAt,
      prompt: own, promptState: own ? 'own' : !missing ? 'continues' : missing.kind === 'unpublished' ? 'unpublished' : 'none', newSession: !!missing && missing.kind !== 'own' && missing.newSession,
      commit: committed?.commit ? { step: committed.index, sha: committed.commit.sha, subject: firstLine(committed.commit.message), url: repo ? `${repo}/commit/${committed.commit.sha}` : undefined } : undefined,
      files: paths.size, additions, deletions, tools: mine.reduce((sum, s) => sum + s.tools.length, 0),
      failed: mine.reduce((sum, s) => sum + s.tools.filter(t => t.exitCode !== undefined && t.exitCode !== 0).length, 0),
      tests: mine.findLast(s => s.checkpoint?.tests)?.checkpoint?.tests,
      checkpoint: shot?.checkpoint?.asset ? { step: shot.index, asset: shot.checkpoint.asset, caption, capturedBy: shot.checkpoint.capturedBy, before: priorShot(steps, shot.index) } : undefined,
    };
  });
}

export interface RecipeFacts { steps: number; prompts: number; commits: number; cached: string | undefined; nexus: boolean; agents: string[]; repo: { url: string; label: string; github: boolean } | undefined }
export function recipeFacts(bundle: RunGistBundle): RecipeFacts {
  const url = safeRepoUrl(bundle.sessions.find(s => s.repo)?.repo?.url)?.replace(/\.git$/, '').replace(/\/$/, '');
  const host = url ? new URL(url) : undefined, { steps, commits, usage, nexus, sessions } = traceFacts(bundle);
  return {
    steps, commits, prompts: bundle.steps.filter(s => s.prompt?.trim()).length,
    cached: usage.cacheReadTokens > 0 ? cachedShare(usage) : undefined,
    nexus: nexus?.sessions === sessions,
    agents: [...new Set(bundle.sessions.map(s => `${agentName(s.agent)} on ${s.requestedModel}`))],
    repo: url && host ? { url, label: `${host.hostname}${host.pathname}`, github: host.hostname === 'github.com' } : undefined,
  };
}
export function factLine(facts: RecipeFacts): string[] {
  return [
    plural(facts.steps, 'step'),
    ...(facts.commits ? [`${plural(facts.commits, facts.repo?.github ? 'GitHub commit' : 'commit')}`] : []),
    ...(facts.cached ? [`${facts.cached} cache read${facts.nexus ? ' on Fireworks Nexus' : ''}`] : []),
  ];
}

export interface CallRow { text: string; held: boolean; exit: number | undefined }
const heldText = { 'outside-workspace': ['Withheld: this call named a path outside the workspace', 'calls withheld: each named a path outside the workspace'], publisher: ['Withheld by the publisher', 'calls withheld by the publisher'] } as const;
export function callRows(tools: readonly ToolCall[]): CallRow[] {
  const rows: { call: ToolCall; exit: number | undefined; count: number }[] = [];
  for (const call of tools) {
    const exit = failed(call) ? call.exitCode : undefined, last = rows.at(-1);
    if (call.withheld && last && last.call.withheld === call.withheld && last.exit === exit) last.count++;
    else rows.push({ call, exit, count: 1 });
  }
  return rows.map(({ call, exit, count }) => ({
    text: !call.withheld ? commandOf(call) : count === 1 ? heldText[call.withheld][0] : `${count} ${heldText[call.withheld][1]}`,
    held: !!call.withheld, exit,
  }));
}

export type ReportBlock = { kind: 'p'; text: string } | { kind: 'ul'; items: string[] };
export function reportBlocks(text: string): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  for (const chunk of text.split(/\n{2,}/)) {
    let prose: string[] = [], items: string[] = [];
    const flush = () => {
      if (prose.length) blocks.push({ kind: 'p', text: prose.join(' ') });
      if (items.length) blocks.push({ kind: 'ul', items });
      prose = []; items = [];
    };
    for (const line of chunk.split('\n').map(l => l.trim()).filter(Boolean)) {
      const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/)?.[1];
      if (item !== undefined) { if (prose.length) flush(); items.push(item); }
      else if (items.length) items[items.length - 1] += ` ${line}`;
      else prose.push(line);
    }
    flush();
  }
  return blocks;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function when(iso: string): { date: string; time: string } {
  const at = new Date(iso), two = (n: number) => String(n).padStart(2, '0');
  return Number.isFinite(at.getTime()) ? { date: `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`, time: `${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC` } : { date: '', time: '' };
}

const X_LIMIT = 280, X_URL = 23;
export const postLength = (text: string, url: string): number => [...text.replace(url, '')].length + X_URL;
export function sharePost(bundle: RunGistBundle, url: string): string {
  const facts = recipeFacts(bundle);
  const proof = `The whole build, not a screenshot: the prompts, ${plural(facts.steps, 'step')}${facts.commits ? ` and ${plural(facts.commits, 'commit')}${facts.repo?.github ? ' you can check on GitHub' : ''}` : ''}.`;
  const cache = facts.cached ? `${facts.cached} of input tokens were cache reads${facts.nexus ? ' on Fireworks Nexus' : ''}.` : undefined;
  const write = (title: string) => [title, [proof, cache].filter(Boolean).join(' '), url].join('\n\n');
  const title = bundle.title.replace(/\s+/g, ' ').trim(), over = postLength(write(title), url) - X_LIMIT;
  return over > 0 ? write(clipWords(title, Math.max(12, [...title].length - over))) : write(title);
}
export const badgeMarkdown = (url: string): string => `[![HowICooked verified](${url}/badge.svg)](${url})`;
export const agentLink = (url: string): string => `${url}.md`;
export const stepLink = (url: string, step: number): string => `${url}#s${step + 1}`;
export const promptChapters = (list: readonly Chapter[]): Chapter[] => list.filter(chapter => chapter.prompt);
export const receiptName = (title: string): string => `${title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '') || 'run'}-howicooked-receipt.png`;
