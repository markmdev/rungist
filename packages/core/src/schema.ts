import type { Recording } from './parsers/import.js';

export interface RunGistBundle {
  schemaVersion: 'rungist.v1'; title: string; summary: string;
  sessions: SourceSession[]; steps: RunStep[]; assets: Asset[];
  redaction: RedactionReport;
  playbook?: { writtenBy: 'agent' | 'publisher'; markdown: string };
  provenance: { algorithm: 'sha256-chain-v1'; stepHashes: string[] };
}
export interface SourceSession extends Recording {
  agent: 'codex' | 'claude-code' | 'aider' | 'gemini' | 'generic-jsonl'; provider: string; requestedModel: string;
  backends?: number; cliVersion?: string; startedAt: string; endedAt: string;
  repo?: { url: string; branch: string; startCommit: string };
  rawSha256: string; usage: Usage;
}
export interface Usage {
  calls: number; freshInputTokens: number; cacheReadTokens: number;
  outputTokens: number; reasoningTokens: number;
}
export interface RunStep {
  index: number; session: number; kind: 'prompt' | 'milestone' | 'checkpoint';
  title: string; startedAt: string; endedAt: string; prompt?: string; promptEdited?: true;
  messages: string[]; tools: ToolCall[]; usage: Usage;
  commit?: { sha: string; message: string; committedAt: string };
  changes?: { source: 'git' | 'tool' | 'heredoc'; files: FileChange[] };
  checkpoint?: { asset?: string; video?: string; caption?: string; capturedBy: 'agent' | 'rungist-checkpoint' | 'backfill'; tests?: { status: 'pass' | 'fail'; summary: string } };
}
export interface ToolCall {
  name: string; category: 'shell' | 'file' | 'search' | 'web' | 'image' | 'mcp' | 'other';
  input: string; output?: string; truncated?: true;
  withheld?: 'outside-workspace' | 'publisher'; exitCode?: number; durationMs?: number;
}
export interface FileChange {
  path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number; diff?: string;
}
export interface Asset {
  sha256: string; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4'; bytes: number; width: number; height: number; durationMs?: number;
}
export interface RedactionReport {
  engineVersion: string; dropped: RuleCount[]; withheldOutputs: number; replaced: RuleCount[]; reviewedByPublisher: boolean;
}
export interface RuleCount { rule: string; count: number }
