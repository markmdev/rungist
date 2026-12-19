import { object, rowsOf, SessionParseError, splitUsage } from './import.js';
import type { ImportOptions, Row } from './import.js';
import { count, record, string } from './shared.js';
import { list, timeOf, Transcript } from './transcript.js';

function body(data: unknown): Row {
  const wrapped = object(data);
  return wrapped.body === undefined ? wrapped : { ...wrapped, ...object(wrapped.body) };
}
function fingerprint(data: Row): string {
  return JSON.stringify([data.role, data.content ?? null, data.tool_call_id ?? null, data.tool_calls ?? null]);
}
function note(chat: Transcript, data: unknown, target: ReturnType<Transcript['message']>) {
  const u = data == null ? {} : object(data);
  const input = u.prompt_tokens ?? u.input_tokens;
  const cache = record(u.prompt_tokens_details ?? u.input_tokens_details).cached_tokens ?? u.cached_tokens ?? u.cached_input_tokens;
  const output = u.completion_tokens ?? u.output_tokens;
  const reasoning = record(u.completion_tokens_details ?? u.output_tokens_details).reasoning_tokens ?? u.reasoning_tokens;
  chat.usage.note(splitUsage(input, cache, output, reasoning, u.calls ?? 1), target);
}
export async function parseGenericJsonl(raw: string, options: ImportOptions = {}) {
  const chat = new Transcript();
  const seen = new Map<string, string>();
  let history: string[] = [], pending: Row | undefined;
  const rows = rowsOf(raw);
  for (const [index, row] of rows.entries()) {
    const line = index + 1;
    const request = row.request ?? (row.type === 'request' || row.messages ? row : undefined);
    const response = row.response ?? (row.type === 'response' || row.choices || row.message || row.tool_calls ? row : undefined);
    if (row.role && !request && !response) {
      chat.metadata({ provider: row.provider, cwd: row.cwd, requested_model: row.requested_model });
      const step = chat.message(row);
      if (row.role === 'assistant' && step) {
        chat.usage.model(row.model, row.routed_model);
        if (row.usage) note(chat, row.usage, step);
        else chat.usage.note({});
      }
      continue;
    }
    if (request === undefined && response === undefined) {
      throw new SessionParseError('INVALID_RECORD', 'Expected a chat completion request or response.', line);
    }
    if (request !== undefined && pending) throw new SessionParseError('INCOMPLETE_CALL', 'Missing response before the next request.', line);
    const req = request !== undefined ? body(request) : pending;
    if (response === undefined) {
      pending = { ...row, ...req };
      continue;
    }
    const res = body(response);
    if (req?.request_id && row.request_id && req.request_id !== row.request_id) {
      throw new SessionParseError('INCOMPLETE_CALL', 'Request and response identifiers differ.', line);
    }
    pending = undefined;
    const id = string(res.id ?? row.request_id);
    if (id) {
      const content = JSON.stringify([res.model, res.choices ?? res.message ?? res.content, res.tool_calls, res.usage ?? row.usage]);
      if (seen.has(id)) {
        if (seen.get(id) !== content) throw new SessionParseError('INVALID_RECORD', 'Conflicting responses for the same identifier.', line);
        count(chat.drops, 'duplicate-response');
        continue;
      }
      seen.set(id, content);
    }
    if (req) chat.metadata(req);
    if (row.request || row.response) chat.metadata(row);
    chat.metadata({ provider: res.provider });
    chat.time(timeOf(req ?? {}) ?? row.startedAt ?? timeOf(row) ?? timeOf(res));
    if (req?.messages !== undefined) {
      const messages = list(req.messages).map(v => object(v, line));
      const keys = messages.map(fingerprint);
      let prefix = 0;
      while (prefix < keys.length && keys[prefix] === history[prefix]) prefix++;
      for (const message of messages.slice(prefix)) chat.message(message);
      history = keys;
    }
    chat.time(timeOf(res) ?? row.endedAt ?? timeOf(row));
    const choices = res.choices === undefined ? [res] : list(res.choices);
    const choice = object(choices[0], line);
    if (choice.delta || choices.length > 1) throw new SessionParseError('INVALID_RECORD', 'Supply complete single-choice chat responses.', line);
    const message = choice.message !== undefined ? object(choice.message, line) : choice;
    const reply = { role: 'assistant', ...message };
    if (reply.role !== 'assistant') throw new SessionParseError('INVALID_RECORD', 'Expected an assistant response.', line);
    const step = chat.message(reply);
    if (!step) throw new SessionParseError('INCOMPLETE_CALL', 'Missing completion content.', line);
    history.push(fingerprint(reply));
    chat.usage.model(res.model ?? row.model ?? req?.model, res.routed_model ?? res.backend_model ?? row.routed_model);
    note(chat, res.usage ?? row.usage, step);
  }
  if (pending) throw new SessionParseError('INCOMPLETE_CALL', 'The last request has no response.', rows.length);
  return chat.finish(raw, 'generic-jsonl', options);
}
