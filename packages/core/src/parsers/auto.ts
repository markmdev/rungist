import type { AiderReport } from './aider.js';
import { isAiderHistory, parseAider } from './aider.js';
import { parseClaude } from './claude.js';
import { parseCodex } from './codex.js';
import { parseGemini } from './gemini.js';
import { parseGenericJsonl } from './generic-jsonl.js';
import { checkSteps, instant, json, Measurements, object, rowsOf, SessionParseError } from './import.js';
import type { ImportedSession, ImportOptions, Row, SessionFormat } from './import.js';
import { array, record } from './shared.js';

export { parseAider, parseGemini, parseGenericJsonl, SessionParseError };
export type { AiderReport } from './aider.js';
export type { ImportedSession, ImportOptions, Recording, SessionFormat } from './import.js';

const codex = (row: Row) => ['session_meta', 'turn_context', 'response_item', 'token_usage_record', 'event_msg'].includes(String(row.type));
const claude = (row: Row) => (row.type === 'user' || row.type === 'assistant') && !!row.message;
const completion = (row: Row) => !!(row.request || row.response || row.choices || row.usage || row.role || row.tool_calls ||
  row.type === 'request' || row.type === 'response');
const gemini = (row: Row) => !!(row.turns || row.contents || row.usageMetadata || row.messages && !completion(row));

export function detectSessionFormat(rawText: string, filename?: string): SessionFormat {
  const text = rawText.trimStart();
  if (!text) throw new SessionParseError('EMPTY_INPUT', 'The session file is empty.');
  if (!text.startsWith('{') && !text.startsWith('[')) {
    if (isAiderHistory(text, filename)) return 'aider';
    throw new SessionParseError('UNKNOWN_FORMAT', 'Expected a coding session JSON, JSONL or Aider history.');
  }
  if (text.startsWith('[')) {
    const items = array(json(text));
    if (items.some(item => record(item).role || record(item).type === 'gemini')) return 'gemini';
  } else {
    const rows = rowsOf(rawText);
    const native = rows.find(row => codex(row) || claude(row));
    if (native) {
      const format = codex(native) ? 'codex' : 'claude-code';
      for (const [i, row] of rows.entries()) {
        if (!row.type || (format === 'codex' ? claude(row) : codex(row))) {
          throw new SessionParseError('INVALID_RECORD', 'Mixed or untyped session records.', i + 1);
        }
        if (row.timestamp !== undefined) instant(row.timestamp);
        if (codex(row)) {
          const payload = object(row.payload, i + 1);
          if (row.type === 'response_item') {
            if (!payload.type || (payload.type === 'message' && !payload.content)) throw new SessionParseError('INVALID_RECORD', 'Incomplete Codex response item.', i + 1);
            if (payload.type === 'function_call' && typeof payload.arguments === 'string') object(json(payload.arguments, i + 1), i + 1);
          }
        } else if (row.type === 'user' || row.type === 'assistant') {
          if (object(row.message, i + 1).content == null) throw new SessionParseError('INVALID_RECORD', 'Incomplete Claude message.', i + 1);
        }
      }
      return format;
    }
    if ((rows.length === 1 && gemini(rows[0])) || rows.some(r => r.type === 'gemini' || r.sessionId && r.projectHash)) return 'gemini';
    if (rows.some(completion)) return 'generic-jsonl';
  }
  throw new SessionParseError('UNKNOWN_FORMAT', 'No recognized coding session records found.');
}

export async function parseAnySession(rawText: string, options: ImportOptions = {}): Promise<ImportedSession & { usageReports?: AiderReport[] }> {
  const format = detectSessionFormat(rawText, options.filename);
  if (format === 'aider') return parseAider(rawText, options);
  if (format === 'gemini') return parseGemini(rawText, options);
  if (format === 'generic-jsonl') return parseGenericJsonl(rawText, options);
  const measurements = new Measurements();
  try {
    const parsed = await (format === 'codex' ? parseCodex : parseClaude)(rawText, measurements);
    if (parsed.dropped.some(d => d.rule === 'invalid-jsonl')) throw new SessionParseError('INVALID_JSON', 'Native transcripts must use one JSON record per line.');
    measurements.apply(parsed.session);
    return checkSteps(parsed);
  } catch (error) {
    if (!(error instanceof Error) || error instanceof SessionParseError) throw error;
    if (error.message === 'Session contains no valid timestamps') throw new SessionParseError('MISSING_TIMESTAMP', error.message);
    if (error.message === 'Claude transcript has no main chain') throw new SessionParseError('INVALID_RECORD', error.message);
    throw error;
  }
}
