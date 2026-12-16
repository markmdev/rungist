import { parseClaude } from './parsers/claude.js';
import { parseCodex } from './parsers/codex.js';
import type { ParsedSession } from './parsers/shared.js';

export const isCodexSession = (raw: string): boolean => /(?:^|\n)[^\n]*"type"\s*:\s*"(?:session_meta|turn_context|response_item|token_usage_record)"/.test(raw);
export const parseSessionText = (raw: string): Promise<ParsedSession> => isCodexSession(raw) ? parseCodex(raw) : parseClaude(raw);
export function* sessionCwds(raw: string): Generator<string> {
  for (const line of raw.split('\n')) {
    try {
      const row = JSON.parse(line);
      const cwd: unknown = row?.type === 'session_meta' || row?.type === 'turn_context' ? row.payload?.cwd : row?.type === 'user' && !row.isSidechain ? row.cwd : undefined;
      if (typeof cwd === 'string') yield cwd;
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
}
