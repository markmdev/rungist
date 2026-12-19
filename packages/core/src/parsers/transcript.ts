import type { RunStep, ToolCall } from '../schema.js';
import { assistantTitle, commitFromOutput, count, makeTool, newStep, number, parsedSession, record, string, titleFor } from './shared.js';
import { checkSteps, instant, json, Measurements, object, sessionTime, SessionParseError } from './import.js';
import type { ImportedSession, ImportOptions, Row } from './import.js';

export function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new SessionParseError('INVALID_RECORD', 'Expected a list of messages or calls.');
  return value;
}
function toolText(result: unknown): string | undefined {
  if (result == null) return;
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) return result.map(toolText).filter(Boolean).join('\n');
  const data = record(result);
  const body = record(data.functionResponse).response ?? data.output ?? data.text ?? data.content ?? data.stdout;
  if (body !== undefined) return toolText(body);
  return JSON.stringify(result);
}
export const timeOf = (o: Row) => o.timestamp ?? o.created_at ?? o.createdAt ?? o.created ?? o.time;

export class Transcript {
  readonly steps: RunStep[] = [];
  readonly drops = new Map<string, number>();
  readonly usage = new Measurements();
  readonly cwds = new WeakMap<ToolCall, string>();
  readonly commits = new Map<RunStep, string>();
  private readonly calls = new Map<string, { call: ToolCall; step: RunStep }>();
  private readonly dates: string[] = [];
  private at = '';
  private current?: RunStep;
  private model?: string;
  private provider?: string;
  private cwd?: string;

  metadata(data: Row): void {
    const provider = string(data.provider ?? data.model_provider);
    if (provider?.trim()) {
      if (this.provider && this.provider !== provider) throw new SessionParseError('INVALID_RECORD', 'Split the log by provider before importing.');
      this.provider = provider;
    }
    const model = string(data.requested_model ?? data.requestedModel ?? data.model);
    if (model?.trim()) {
      if (this.model && this.model !== model && /^(?:nexus[/-])/i.test(this.model) !== /^(?:nexus[/-])/i.test(model)) {
        throw new SessionParseError('INVALID_RECORD', 'Split Nexus and direct requests before importing.');
      }
      this.model ??= model;
    }
    const cwd = string(data.cwd ?? data.workingDirectory);
    if (cwd) this.cwd = cwd;
  }
  time(value: unknown): void {
    const time = instant(value);
    if (!time) return;
    this.dates.push(time);
    this.at = time;
  }
  private step(kind: RunStep['kind'], title: string): RunStep {
    this.current = newStep(this.at, kind, title);
    this.steps.push(this.current);
    return this.current;
  }
  private result(call: ToolCall, step: RunStep, value: unknown, raw: Row) {
    const out = toolText(value);
    if (out !== undefined) call.output = out;
    const exitCode = number(raw.exitCode ?? raw.exit_code ?? record(value).exitCode);
    if (exitCode !== undefined) call.exitCode = exitCode;
    const duration = number(raw.durationMs ?? raw.duration_ms);
    if (duration !== undefined && duration >= 0) call.durationMs = duration;
    if (this.at > step.endedAt) step.endedAt = this.at;
    const hint = /\bgit\s+commit\b/.test(call.input) && commitFromOutput(out);
    if (hint) { this.commits.set(step, hint); step.title = 'Commit changes'; }
  }
  private response(message: Row, value: unknown): void {
    const id = string(message.tool_call_id ?? message.toolCallId ?? message.id);
    const name = string(message.name);
    const match = id ? this.calls.get(id) : [...this.calls.values()].find(({ call }) => call.name === name && call.output === undefined);
    if (!match) throw new SessionParseError('INCOMPLETE_CALL', 'A tool result has no matching call.');
    this.result(match.call, match.step, value, message);
  }
  private tool(data: Row, context: Row) {
    const fn = data.function ? object(data.function) : data;
    const name = string(fn.name);
    if (!name?.trim()) throw new SessionParseError('INVALID_RECORD', 'Missing tool name.');
    const raw = fn.arguments ?? fn.args ?? fn.input ?? {};
    const args = object(typeof raw === 'string' ? json(raw) : raw);
    this.time(timeOf(data));
    const call = makeTool(name, args);
    const cwd = string(args.cwd ?? args.workdir ?? data.cwd ?? context.cwd) ?? this.cwd;
    if (cwd) this.cwds.set(call, cwd);
    const title = titleFor(call, cwd);
    const step = this.step('milestone', title === '…' ? 'Use tool' : title);
    step.tools.push(call);
    const id = string(data.id ?? data.call_id);
    if (id && this.calls.has(id)) throw new SessionParseError('INVALID_RECORD', 'Duplicate tool call identifier.');
    this.calls.set(id ?? '#' + this.calls.size, { call, step });
    this.result(call, step, data.result ?? data.output, data);
    return step;
  }
  message(data: Row): RunStep | undefined {
    this.time(timeOf(data));
    const role = string(data.role ?? data.type)?.toLowerCase();
    if (role && ['system', 'developer', 'info', 'warning', 'error', 'thinking', 'reasoning'].includes(role)) {
      count(this.drops, 'non-conversation-message');
      return;
    }
    const content = data.content ?? data.parts ?? data.text;
    if (role === 'tool' || role === 'function') {
      this.response(data, content ?? data.output);
      return;
    }
    const user = role === 'user' || role === 'human';
    if (!user && role !== 'assistant' && role !== 'gemini' && role !== 'model' && role !== 'agent') {
      throw new SessionParseError('INVALID_RECORD', 'Unknown message role.');
    }
    const calls = [...list(data.tool_calls ?? data.toolCalls ?? [])];
    if (data.function_call) calls.push(data.function_call);
    if (data.thoughts || data.reasoning_content) count(this.drops, 'reasoning');
    const text: string[] = [];
    let results = 0;
    const parts = record(content).parts ?? content ?? [];
    for (const part of Array.isArray(parts) ? parts : [parts]) {
      if (typeof part === 'string') { text.push(part); continue; }
      const p = object(part);
      if (p.thought || p.type === 'reasoning' || p.type === 'thinking') count(this.drops, 'reasoning');
      else if (p.functionCall) calls.push(p.functionCall);
      else if (p.functionResponse) {
        const response = object(p.functionResponse);
        this.response(response, response.response);
        results++;
      } else if (typeof p.text === 'string') text.push(p.text);
      else count(this.drops, 'non-text-part');
    }
    const body = text.join('\n').trim();
    if (!body && !calls.length) {
      if (results) return;
      throw new SessionParseError('INVALID_RECORD', 'Empty or unsupported message content.');
    }
    if (user) {
      if (calls.length) throw new SessionParseError('INVALID_RECORD', 'A user message cannot make tool calls.');
      const step = this.step('prompt', 'User prompt');
      step.prompt = body;
      return;
    }
    let step: RunStep | undefined;
    if (body) {
      step = this.current ?? this.step('milestone', 'Agent response');
      step.messages.push(body);
      if (this.at > step.endedAt) step.endedAt = this.at;
      if (step.title === 'Agent response' && !/^(?:[$>#]|(?:run\s+)?(?:python3?|bash|sh|git|ps|npm|cat|cd|ls|rg|grep|echo|curl|sed)\s)/i.test(body)) {
        const title = assistantTitle([body]);
        if (title && title !== '…') step.title = title;
      }
    }
    for (const candidate of calls) {
      const tool = this.tool(object(candidate), data);
      step ??= tool;
    }
    return step;
  }
  async finish<A extends 'gemini' | 'generic-jsonl'>(raw: string, agent: A, options: ImportOptions): Promise<ImportedSession<A>> {
    const { times, timeSource } = sessionTime(this.dates, options);
    for (const step of this.steps) {
      step.startedAt ||= times[0];
      step.endedAt ||= step.startedAt;
      if (step.endedAt < step.startedAt) throw new SessionParseError('INVALID_TIMESTAMP', 'A tool result precedes its call.');
    }
    const parsed: ImportedSession<A> = await parsedSession(raw, agent, this.provider ?? 'unknown', this.model ?? 'unknown',
      times, this.steps, this.drops, this.cwds, this.commits);
    this.usage.apply(parsed.session);
    if (timeSource) parsed.session.timeSource = timeSource;
    return checkSteps(parsed);
  }
}
