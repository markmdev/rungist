import { json, object, rowsOf, SessionParseError, splitUsage } from './import.js';
import type { ImportOptions, Row } from './import.js';
import { count, record, string } from './shared.js';
import { list, timeOf, Transcript } from './transcript.js';

function usage(value: unknown, calls?: number) {
  const u = object(value);
  return splitUsage(u.promptTokenCount ?? u.input, u.cachedContentTokenCount ?? u.cached,
    u.candidatesTokenCount ?? u.output, u.thoughtsTokenCount ?? u.thoughts, u.calls ?? calls);
}

function nativeLog(rows: Row[], chat: Transcript): Row {
  let metadata: Row = {};
  const messages = new Map<string, Row>();
  const id = (key: unknown) => {
    if (typeof key !== 'string' || !key) throw new SessionParseError('INVALID_RECORD', 'Expected a Gemini message ID.');
    return key;
  };
  function get(key: unknown) {
    const message = messages.get(id(key));
    if (!message) throw new SessionParseError('INVALID_RECORD', 'Gemini update refers to a missing message.');
    return message;
  }
  for (const row of rows) {
    if (row.$rewindTo !== undefined) {
      get(row.$rewindTo);
      let remove = false;
      for (const key of messages.keys()) {
        if (key === row.$rewindTo) remove = true;
        if (remove) { messages.delete(key); count(chat.drops, 'rewound-message'); }
      }
    } else if (row.$patch !== undefined) {
      const patch = object(row.$patch);
      const updates = list(patch.updates ?? []);
      for (const value of patch.id ? [patch, ...updates] : updates) {
        const update = object(value), message = get(update.id);
        if ('content' in update) message.content = update.content;
        for (const change of list(update.toolCalls ?? []).map(record)) {
          const call = list(message.toolCalls).map(record).find(c => c.id === id(change.id));
          if (!call) throw new SessionParseError('INVALID_RECORD', 'Gemini update refers to a missing tool call.');
          call.result = change.result;
        }
      }
      for (const key of list(patch.removeIds ?? [])) {
        if (messages.delete(id(key))) count(chat.drops, 'removed-message');
      }
      for (const key of list(patch.orderIds ?? [])) {
        const message = get(key);
        messages.delete(id(key));
        messages.set(id(key), message);
      }
    } else if (row.$set !== undefined || row.sessionId && row.projectHash) {
      const data = object(row.$set ?? row);
      metadata = { ...metadata, ...data };
      if (data.messages !== undefined) {
        messages.clear();
        for (const message of list(data.messages).map(record)) messages.set(id(message.id), message);
      }
    } else {
      if (messages.has(id(row.id))) count(chat.drops, 'superseded-message');
      messages.set(id(row.id), row);
    }
  }
  return { ...metadata, messages: [...messages.values()] };
}

export async function parseGemini(raw: string, options: ImportOptions = {}) {
  const chat = new Transcript();
  const rows = raw.trimStart().startsWith('[') ? [{ messages: json(raw.trimStart()) }] : rowsOf(raw);
  const root = rows.length === 1 && (rows[0].messages || rows[0].turns || rows[0].contents) ? rows[0] : nativeLog(rows, chat);
  chat.metadata(root);
  chat.time(root.startTime ?? root.startedAt ?? timeOf(root));
  const messages = list(root.messages ?? root.turns ?? root.contents);
  const aggregate = root.usageMetadata ?? root.tokens;
  let recorded = false, missing = false;
  for (const item of messages) {
    const turn = object(item);
    if (turn.prompt !== undefined || turn.user !== undefined) {
      const prompt = turn.prompt ?? turn.user;
      chat.message({ role: 'user', content: record(prompt).content ?? prompt, timestamp: timeOf(turn) });
    }
    const reply = turn.response ?? turn.assistant;
    const data: Row = reply === undefined ? turn : { ...turn, role: 'model', content: reply, ...record(reply) };
    const role = string(data.role ?? data.type)?.toLowerCase();
    const step = chat.message(data);
    if (!step || !role || !['model', 'assistant', 'agent', 'gemini'].includes(role)) continue;
    chat.metadata(data);
    chat.usage.model(data.modelVersion ?? data.model, data.routedModel);
    const tokens = data.usageMetadata ?? data.tokens;
    if (tokens == null) missing = true;
    else {
      recorded = true;
      chat.usage.note(usage(tokens, 1), step);
    }
  }
  if (!recorded && aggregate != null && chat.steps.length) chat.usage.note(usage(aggregate), chat.steps.at(-1));
  else if (missing) chat.usage.note({});
  chat.time(root.lastUpdated ?? root.endTime ?? root.endedAt);
  return chat.finish(raw, 'gemini', options);
}
