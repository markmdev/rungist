import type { RedactionReport, RuleCount, RunGistBundle, SourceSession, Usage } from './schema.js';

export const AGENT_NAMES: Record<SourceSession['agent'], string> = { codex: 'Codex', 'claude-code': 'Claude Code', aider: 'Aider', gemini: 'Gemini CLI', 'generic-jsonl': 'Chat completions log' };
export const agentName = (agent: SourceSession['agent']): string => AGENT_NAMES[agent];

const nexusModel = (name: string): boolean => /^(?:fireworks\/)?nexus(?:\/|$)/i.test(name);
// WHY: Fireworks also serves direct models, so the provider name alone never marks a session as Nexus.
export function isNexusSession(session: Pick<SourceSession, 'provider' | 'requestedModel'> & { reportedModels?: readonly string[] }): boolean {
  if (nexusModel(session.requestedModel) || /^(?:fireworks[- ]?nexus|nexus)$/i.test(session.provider)) return true;
  const reported = session.reportedModels;
  return session.requestedModel === 'unknown' && !!reported?.length && reported.every(nexusModel);
}

const secretRules = new Set(['api-token', 'bearer', 'aws-key', 'google-key', 'jwt', 'private-key', 'secret-assignment', 'credential', 'authorization', 'url-credentials', 'high-entropy']);
const pathRules = new Set(['workspace-path', 'outside-path', 'home-path']);
const ruleLabels: Record<string, string> = {
  'workspace-path': 'Workspace paths → ./', 'outside-path': 'Outside paths → [OUTSIDE_WORKSPACE]', 'home-path': 'Home paths → ~/', literal: 'Publisher’s own values', 'email-address': 'Email addresses',
  credential: 'Credential assignments and key shapes', authorization: 'Authorization headers', 'url-credentials': 'Credentials inside URLs', 'high-entropy': 'High-entropy strings', 'sensitive-filename': 'Names of files outside the workspace',
  'api-token': 'API tokens', bearer: 'Bearer tokens', 'aws-key': 'AWS keys', 'google-key': 'Google keys', jwt: 'JWTs', 'private-key': 'Private keys', 'secret-assignment': 'KEY=value secrets',
  reasoning: 'Reasoning blobs', world_state: 'World state', 'unlisted-record': 'Record types not on the allow-list', 'developer-message': 'Developer messages', 'creator_*': 'Creator account fields',
  base_instructions: 'Base instructions', rate_limits: 'Rate-limit and credit fields', response_id: 'Raw response ids', sidechain: 'Subagent side chains', 'duplicate-tool-call': 'Duplicate tool calls',
  developer_instructions: 'Developer instructions', root_turn_id: 'Root turn ids', 'invalid-jsonl': 'Unreadable lines', 'non-main-chain': 'Abandoned branches', 'meta-message': 'Meta messages',
  'unlisted-role': 'Message roles not on the allow-list', 'publisher-prompt-override': 'Prompts replaced by the publisher', agent_id: 'Agent ids', 'environment-context': 'Environment context blocks', 'agent-instructions': 'Agent instruction files (AGENTS.md)',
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

export const usageKeys = ['calls', 'freshInputTokens', 'cacheReadTokens', 'outputTokens', 'reasoningTokens'] as const;
type Measured = Pick<SourceSession, 'usage' | 'unreportedUsage' | 'inputTokens'>;
// WHY: some logs leave a count out. An omitted count is unknown, never zero, and the input split is only known when both halves are.
export function unreportedUsage(sessions: readonly Measured[]): (keyof Usage)[] {
  const missing = new Set<keyof Usage>();
  for (const s of sessions) for (const key of s.unreportedUsage ?? []) {
    if (key !== 'freshInputTokens' || s.inputTokens === undefined || s.unreportedUsage!.includes('cacheReadTokens')) missing.add(key);
  }
  if (missing.has('freshInputTokens') || missing.has('cacheReadTokens')) { missing.add('freshInputTokens'); missing.add('cacheReadTokens'); }
  return usageKeys.filter(key => missing.has(key));
}
export function measuredUsage(sessions: readonly Measured[]): Usage {
  const total: Usage = { calls: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: 0 }, missing = unreportedUsage(sessions);
  for (const s of sessions) for (const key of usageKeys) {
    total[key] += key === 'freshInputTokens' && s.inputTokens !== undefined && s.unreportedUsage?.includes(key) ? Math.max(0, s.inputTokens - s.usage.cacheReadTokens) : s.usage[key];
  }
  for (const key of missing) total[key] = 0;
  return total;
}
export interface TraceFacts {
  steps: number; sessions: number; commits: number; scrub: ScrubFacts;
  files: number; additions: number; deletions: number; usage: Usage; unreported: (keyof Usage)[];
  nexus?: { sessions: number; models: string[]; usage: Usage; unreported: (keyof Usage)[] };
}
export function traceFacts(bundle: RunGistBundle): TraceFacts {
  const paths = new Set<string>();
  let additions = 0, deletions = 0;
  for (const step of bundle.steps) for (const file of step.changes?.files ?? []) { paths.add(file.path); additions += file.additions; deletions += file.deletions; }
  const nexus = bundle.sessions.filter(isNexusSession);
  return {
    steps: bundle.steps.length, sessions: bundle.sessions.length, commits: new Set(bundle.steps.flatMap(step => step.commit ? [step.commit.sha] : [])).size,
    scrub: scrubFacts(bundle.redaction), files: paths.size, additions, deletions, usage: measuredUsage(bundle.sessions), unreported: unreportedUsage(bundle.sessions),
    ...(nexus.length ? { nexus: { sessions: nexus.length, models: [...new Set(nexus.map(s => s.requestedModel))], usage: measuredUsage(nexus), unreported: unreportedUsage(nexus) } } : {}),
  };
}
export const NEXUS_SHARE_LABEL = 'Fireworks Nexus cache share';
export const cacheReadShare = (usage: Pick<Usage, 'freshInputTokens' | 'cacheReadTokens'>): string | undefined => {
  const input = usage.freshInputTokens + usage.cacheReadTokens;
  return input > 0 ? `${(usage.cacheReadTokens / input * 100).toFixed(1)}%` : undefined;
};
