import type { RedactionReport, RuleCount, RunGistBundle, SourceSession, Usage } from './schema.js';

export const isNexusSession = (session: Pick<SourceSession, 'provider' | 'requestedModel'>): boolean => session.provider === 'fireworks-ai' || session.requestedModel.startsWith('nexus/');

const secretRules = new Set(['api-token', 'bearer', 'aws-key', 'google-key', 'jwt', 'private-key', 'secret-assignment']);
const pathRules = new Set(['workspace-path', 'outside-path', 'home-path']);
const ruleLabels: Record<string, string> = {
  'workspace-path': 'Workspace paths → ./', 'outside-path': 'Outside paths → [OUTSIDE_WORKSPACE]', 'home-path': 'Home paths → ~/', literal: 'Publisher’s own values', 'email-address': 'Email addresses',
  'api-token': 'API tokens', bearer: 'Bearer tokens', 'aws-key': 'AWS keys', 'google-key': 'Google keys', jwt: 'JWTs', 'private-key': 'Private keys', 'secret-assignment': 'KEY=value secrets',
  reasoning: 'Reasoning blobs', world_state: 'World state', 'unlisted-record': 'Record types not on the allow-list', 'developer-message': 'Developer messages', 'creator_*': 'Creator account fields',
  base_instructions: 'Base instructions', rate_limits: 'Rate-limit and credit fields', response_id: 'Raw response ids', sidechain: 'Subagent side chains', 'duplicate-tool-call': 'Duplicate tool calls',
  developer_instructions: 'Developer instructions', root_turn_id: 'Root turn ids', 'invalid-jsonl': 'Unreadable lines', 'non-main-chain': 'Abandoned branches', 'meta-message': 'Meta messages',
  'unlisted-role': 'Message roles not on the allow-list', 'publisher-prompt-override': 'Prompts replaced by the publisher', agent_id: 'Agent ids', 'environment-context': 'Environment context blocks',
  accountUuid: 'Account ids', organizationUuid: 'Organization ids', sessionId: 'Session ids', requestId: 'Request ids', turn_id: 'Turn ids', thread_id: 'Thread ids', session_id: 'Session ids',
};
export const redactionRuleLabel = (rule: string): string => ruleLabels[rule] ?? rule;

const total = (rows: readonly RuleCount[], keep: (rule: string) => boolean = () => true): number => rows.reduce((n, row) => n + (keep(row.rule) ? row.count : 0), 0);
export interface ScrubFacts { secrets: number; identities: number; paths: number; withheldOutputs: number; dropped: number }
export function scrubFacts(report: RedactionReport): ScrubFacts {
  return {
    secrets: total(report.replaced, rule => secretRules.has(rule)), paths: total(report.replaced, rule => pathRules.has(rule)),
    identities: total(report.replaced, rule => !secretRules.has(rule) && !pathRules.has(rule)),
    withheldOutputs: report.withheldOutputs, dropped: total(report.dropped),
  };
}

function sumUsage(usages: readonly Usage[]): Usage {
  const sum: Usage = { calls: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: 0 };
  for (const usage of usages) for (const key of Object.keys(sum) as (keyof Usage)[]) sum[key] += usage[key];
  return sum;
}
export interface TraceFacts {
  steps: number; sessions: number; commits: number; scrub: ScrubFacts;
  files: number; additions: number; deletions: number; usage: Usage;
  nexus?: { sessions: number; models: string[]; usage: Usage };
}
export function traceFacts(bundle: RunGistBundle): TraceFacts {
  const paths = new Set<string>();
  let additions = 0, deletions = 0;
  for (const step of bundle.steps) for (const file of step.changes?.files ?? []) { paths.add(file.path); additions += file.additions; deletions += file.deletions; }
  const nexus = bundle.sessions.filter(isNexusSession);
  return {
    steps: bundle.steps.length, sessions: bundle.sessions.length, commits: new Set(bundle.steps.flatMap(step => step.commit ? [step.commit.sha] : [])).size,
    scrub: scrubFacts(bundle.redaction), files: paths.size, additions, deletions, usage: sumUsage(bundle.sessions.map(s => s.usage)),
    ...(nexus.length ? { nexus: { sessions: nexus.length, models: [...new Set(nexus.map(s => s.requestedModel))], usage: sumUsage(nexus.map(s => s.usage)) } } : {}),
  };
}
export const cacheReadShare = (usage: Pick<Usage, 'freshInputTokens' | 'cacheReadTokens'>): string | undefined => {
  const input = usage.freshInputTokens + usage.cacheReadTokens;
  return input > 0 ? `${(usage.cacheReadTokens / input * 100).toFixed(1)}%` : undefined;
};
