import type { Asset, RunStep } from '@rungist/core';
import { num, plural } from './format.js';
import { callRows } from './recipe.js';
import type { CallRow } from './recipe.js';

export interface Compaction {
  actions: number; files: number; additions: number; deletions: number; failed: number;
  commit: string | undefined; outcome: string | undefined; parts: string[]; rows: CallRow[];
}

function outcomeOf(steps: readonly RunStep[], assets: readonly Asset[]): string | undefined {
  const shot = steps.findLast(s => s.checkpoint?.asset)?.checkpoint, tests = steps.findLast(s => s.checkpoint?.tests)?.checkpoint?.tests;
  if (shot?.video && assets.some(a => a.sha256 === shot.video)) return 'MP4 checkpoint rendered';
  if (shot) return 'screenshot checkpoint';
  return tests ? `tests ${tests.status}` : undefined;
}

export function compaction(steps: readonly RunStep[], assets: readonly Asset[] = []): Compaction {
  const paths = new Set<string>(), tools = steps.flatMap(s => s.tools);
  let additions = 0, deletions = 0;
  for (const step of steps) for (const file of step.changes?.files ?? []) { paths.add(file.path); additions += file.additions; deletions += file.deletions; }
  const commit = steps.findLast(s => s.commit)?.commit?.sha.slice(0, 7), outcome = outcomeOf(steps, assets), failed = tools.filter(t => t.exitCode !== undefined && t.exitCode !== 0).length;
  const parts = [
    ...(tools.length ? [plural(tools.length, 'action')] : []),
    ...(paths.size ? [plural(paths.size, 'file'), `+${num(additions)} −${num(deletions)}`] : []),
    ...(failed ? [`${num(failed)} failed, then carried on`] : []),
    ...(outcome ? [outcome] : commit ? [`commit ${commit}`] : []),
  ];
  return { actions: tools.length, files: paths.size, additions, deletions, failed, commit, outcome, parts, rows: callRows(tools) };
}
