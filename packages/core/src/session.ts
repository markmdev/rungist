import { parseAnySession } from './parsers/auto.js';

export const parseSessionText = parseAnySession;
export function* sessionCwds(raw: string): Generator<string> {
  for (const line of raw.split('\n')) {
    try {
      const row = JSON.parse(line);
      const cwd: unknown = row?.type === 'session_meta' || row?.type === 'turn_context' ? row.payload?.cwd : row?.type === 'user' && !row.isSidechain ? row.cwd : undefined;
      if (typeof cwd === 'string') yield cwd;
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
}
