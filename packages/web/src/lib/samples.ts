const home = ['', 'Users', 'alex'].join('/');
const repo = `${home}/code/landing`;
const demoKey = ['fw', '3xDEMO0not0a0real0key0k9Qd'].join('_');
const projectKey = ['sk', 'proj', 'DEMO0not0a0real0key0Zx81Lm'].join('-');
const demoEmail = ['alex.dev', 'example.test'].join('@');
const SAMPLE_START = Date.UTC(2026, 11, 17, 9, 0, 0);

export function sampleCodex(startedAt: number = SAMPLE_START): string {
  const rows: string[] = [];
  let clock = 0, calls = 0;
  const push = (type: string, payload: unknown) => rows.push(JSON.stringify({ timestamp: new Date(startedAt + (clock += 7) * 1000).toISOString(), type, payload }));
  const usage = (input: number, cached: number, output: number) => push('token_usage_record', { usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } });
  const run = (cmd: string, output: string, exit = 0, ms = 400) => {
    const id = `call_${++calls}`;
    push('response_item', { type: 'function_call', name: 'exec_command', call_id: id, arguments: JSON.stringify({ cmd }) });
    push('event_msg', { type: 'item_completed', item: { id, aggregated_output: output, exit_code: exit, duration: { secs: Math.floor(ms / 1000), nanos: ms % 1000 * 1e6 }, cwd: repo } });
    push('response_item', { type: 'function_call_output', call_id: id, output: `Process exited with code ${exit}\n${output}` });
    usage(18_400 + calls * 2_100, 16_900 + calls * 1_900, 310);
  };
  push('session_meta', { cwd: repo, cli_version: '0.177.1', model_provider: 'fireworks-ai' });
  push('turn_context', { model: 'nexus/auto', cwd: repo });
  push('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Add a pricing page with three tiers and wire the checkout button to the billing API. Run the tests before you commit, and mail ${demoEmail} if the billing sandbox is down.` }] });
  run(`ls ${repo}/src`, 'App.tsx\npages\nlib');
  run(`cat ${home}/private/customers/renewals-2027.md`, '# Renewals 2027\nInternal: renewal terms and partner margins.');
  run(`cat ${repo}/.env.example`, `BILLING_URL=https://billing.example.test\nFIREWORKS_API_KEY=${demoKey}\nOPENAI_API_KEY=${projectKey}\nBILLING_OWNER=${demoEmail}`);
  run(`cat > ${repo}/src/pages/Pricing.tsx <<'EOF'\nexport function Pricing() {\n  return <Tiers plans={['Starter', 'Team', 'Scale']} />;\n}\nEOF`, '');
  run('npm test', `FAIL src/pages/Pricing.test.tsx\n  expected 3 tiers, received 0\n  at ${repo}/src/pages/Pricing.test.tsx:14:5\n1 failed, 13 passed`, 1, 4200);
  run(`sed -i '' 's/plans=/tiers=/' ${repo}/src/pages/Pricing.tsx`, '');
  run('npm test', '14 passed', 0, 3900);
  run('git commit -am "Add pricing page with three tiers"', '[feat/pricing 9be01f4] Add pricing page with three tiers\n 3 files changed, 86 insertions(+)');
  push('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `The pricing page is in with three tiers. One test failed on the first run because the component read the wrong prop; it passes now. The sandbox was up, so ${demoEmail} did not need a mail.` }] });
  push('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Highlight the middle tier and re-run the tests.' }] });
  run(`sed -i '' 's/featured={false}/featured/' ${repo}/src/pages/Pricing.tsx`, '');
  run(`curl -s -H "Authorization: Bearer ${demoKey}" https://billing.example.test/plans`, '{"plans":3}', 0, 900);
  run('npm test', '14 passed', 0, 3700);
  return rows.join('\n') + '\n';
}
export const SAMPLE_SUMMARY = 'Synthetic sample session. Every key, email address and path in it is fake.';

export function sampleClaude(): string {
  const rows: string[] = [];
  let clock = 0, previous: string | null = null;
  const push = (type: 'user' | 'assistant', message: unknown, extra: Record<string, unknown> = {}) => {
    const uuid = `row-${rows.length + 1}`;
    rows.push(JSON.stringify({ type, uuid, parentUuid: previous, timestamp: new Date(SAMPLE_START + (clock += 9) * 1000).toISOString(), cwd: repo, version: '2.4.1', ...extra, message }));
    previous = uuid;
  };
  const usage = (fresh: number, cached: number, output: number) => ({ input_tokens: fresh, cache_creation_input_tokens: 0, cache_read_input_tokens: cached, output_tokens: output });
  const tool = (id: string, name: string, input: Record<string, unknown>, result: string, raw: Record<string, unknown>, tokens: [number, number, number]) => {
    push('assistant', { id: `msg-${id}`, model: 'claude-fable-5-2', usage: usage(...tokens), content: [{ type: 'tool_use', id, name, input }] }, { provider: 'anthropic' });
    push('user', { content: [{ type: 'tool_result', tool_use_id: id, content: result }] }, { toolUseResult: raw });
  };
  push('user', { content: 'The retry helper gives up after one attempt. Make it back off three times, then prove it with the tests.' });
  tool('t1', 'Read', { file_path: `${home}/.config/billing/credentials.json` }, '{"account":"acme-prod"}', {}, [700, 22_100, 90]);
  tool('t2', 'Bash', { command: 'npm test -- retry' }, 'FAIL src/retry.test.ts\n  expected 3 attempts, received 1', { stdout: 'FAIL src/retry.test.ts\n  expected 3 attempts, received 1', exitCode: 1, durationMs: 2600 }, [900, 21_400, 140]);
  tool('t3', 'Edit', { file_path: `${repo}/src/retry.ts` }, 'Edited src/retry.ts', { filePath: `${repo}/src/retry.ts`, structuredPatch: [{ oldStart: 4, oldLines: 4, newStart: 4, newLines: 7, lines: [' export async function retry<T>(run: () => Promise<T>): Promise<T> {', '-  try { return await run(); }', '-  catch (error) { throw error; }', '+  for (let attempt = 1; ; attempt++) {', '+    try { return await run(); }', '+    catch (error) { if (attempt === 3) throw error; }', '+    await sleep(200 * 2 ** attempt);', '+  }', ' }'] }] }, [1_200, 23_800, 420]);
  tool('t4', 'Bash', { command: 'npm test -- retry' }, 'PASS src/retry.test.ts\n  6 passed', { stdout: 'PASS src/retry.test.ts\n  6 passed', exitCode: 0, durationMs: 2400 }, [800, 24_900, 110]);
  push('assistant', { id: 'msg-end', model: 'claude-fable-5-2', usage: usage(600, 25_300, 160), content: [{ type: 'text', text: 'retry() now backs off three times before it rethrows. The retry tests pass: 6 of 6.' }] }, { provider: 'anthropic' });
  return rows.join('\n') + '\n';
}
