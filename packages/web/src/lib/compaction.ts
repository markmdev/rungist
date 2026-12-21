import type { RunStep } from '@rungist/core';
import { dur, num, plural } from './format.js';
import { callRows, leadOf } from './recipe.js';
import type { CallRow } from './recipe.js';

export interface Compaction {
  actions: number; files: number; additions: number; deletions: number; failed: number;
  commit: string | undefined; parts: string[]; rows: CallRow[];
  took: number | undefined; messages: string[]; lead: string | undefined; empty: boolean;
}

function testsOf(steps: readonly RunStep[]): string | undefined {
  const tests = steps.findLast(s => s.checkpoint?.tests)?.checkpoint?.tests, count = tests?.summary.match(/^\s*(\d+)\s*\/\s*(\d+)\b/);
  if (!tests) return undefined;
  return count ? `${count[1]}/${count[2]} tests ${tests.status === 'pass' ? 'passed' : 'failed'}` : `tests ${tests.status}`;
}

export function compaction(steps: readonly RunStep[], timed = true): Compaction {
  const paths = new Set<string>(), tools = steps.flatMap(s => s.tools), messages = steps.flatMap(s => s.messages).map(m => m.trim()).filter(Boolean);
  let additions = 0, deletions = 0;
  for (const step of steps) for (const file of step.changes?.files ?? []) { paths.add(file.path); additions += file.additions; deletions += file.deletions; }
  const commit = steps.findLast(s => s.commit)?.commit?.sha.slice(0, 7), shown = steps.some(s => s.checkpoint?.asset), tests = testsOf(steps), failed = tools.filter(t => t.exitCode !== undefined && t.exitCode !== 0).length;
  const empty = !tools.length && !messages.length && !paths.size && !commit && !shown && !tests;
  const ms = steps.length ? Math.max(0, Date.parse(steps.at(-1)!.endedAt) - Date.parse(steps[0].startedAt)) : 0, took = timed && !empty && ms >= 1000 ? ms : undefined;
  const parts = [
    ...(took !== undefined ? [`Worked for ${dur(took)}`] : []),
    ...(tools.length ? [plural(tools.length, 'action')] : messages.length ? [plural(messages.length, 'message')] : []),
    ...(paths.size ? [plural(paths.size, 'file'), `+${num(additions)} −${num(deletions)}`] : []),
    ...(failed ? [`${num(failed)} failed, then carried on`] : []),
    ...(tests ? [tests] : []),
    ...(commit ? [`commit ${commit}`] : []),
  ];
  // WHY: with no reply to quote, a step that ran tools is named by its activity label; a bare prompt gets no lead at all.
  const lead = leadOf(steps) ?? (tools.length ? steps.at(-1)?.title : undefined);
  return { actions: tools.length, files: paths.size, additions, deletions, failed, commit, parts, rows: callRows(tools), took, messages, lead, empty };
}
