import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { agentPrompt, computeStepHashes, newReport, newStep, sha256, SITE, UNTRUSTED_HEADER, zeroUsage } from '@rungist/core';
import type { RunGistBundle } from '@rungist/core';
import { handleRequest } from '@rungist/worker';
import { memory } from './harness.js';

const at = '2025-12-16T01:00:00.000Z';
const origin = 'https://cooked.example.test';
const MD = { Accept: 'text/markdown' };
const BROWSER = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };

async function site(t: TestContext) {
  const { env, db } = memory(); t.after(() => db.close());
  const call = (path: string, options: RequestInit = {}) => handleRequest(new Request(origin + path, options), env);
  const publish = async (title: string, summary: string, headers: Record<string, string> = {}) => {
    const steps = [newStep(at, 'prompt', 'Build it')];
    const bundle: RunGistBundle = { schemaVersion: 'rungist.v1', title, summary, sessions: [{ agent: 'codex', requestedModel: 'nexus-auto', provider: 'fireworks', startedAt: at, endedAt: at, usage: zeroUsage(), rawSha256: 'a'.repeat(64) }], steps, assets: [], redaction: newReport(), provenance: { algorithm: 'sha256-chain-v1', stepHashes: await computeStepHashes(steps) } };
    const res = await call('/api/traces', { method: 'POST', body: JSON.stringify(bundle), headers });
    assert.equal(res.status, 201);
    return (await res.json() as { id: string }).id;
  };
  const made = await call('/api/boards', { method: 'POST', body: JSON.stringify({ name: 'Launch <Week>', description: 'Every run from launch week', slug: 'launch-week' }), headers: { 'CF-Connecting-IP': '192.0.2.31' } });
  assert.equal(made.status, 201);
  const board = await made.json() as { slug: string; publishToken: string };
  const featured = await publish('Orbital <Ricochet>: an arcade game', 'Three prompts & a sunlit table', { 'X-Admin-Token': env.ADMIN_TOKEN, 'X-Board-Slug': board.slug, 'X-Board-Token': board.publishToken });
  const unlisted = await publish('Private draft', 'Shared by link only');
  const rpc = async (body: unknown, raw?: string) => {
    const res = await call('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: raw ?? JSON.stringify(body) });
    return { res, reply: res.status === 202 ? undefined : await res.json() as { jsonrpc: string; id: unknown; result?: any; error?: { code: number; message: string } } };
  };
  return { call, rpc, featured, unlisted, board };
}
const visible = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const clean = (text: string, label: string): void => { assert.doesNotMatch(text, /—|\/Users\/|\/home\/|[\w.+-]+@[\w-]+\.[a-z]{2,}/, label); };

await test('llms.txt and SKILL.md teach an agent the install line, the commands, the API and the live examples for this origin', async t => {
  const { call, featured, unlisted } = await site(t);
  const llms = await call('/llms.txt'), skill = await call('/SKILL.md');
  for (const res of [llms, skill]) {
    assert.equal(res.status, 200); assert.equal(res.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*'); assert.equal(res.headers.get('X-Robots-Tag'), null);
  }
  const index = await llms.text(), manual = await skill.text();
  assert.match(index, /^# HowICooked\n\n> HowICooked turns Codex, Claude Code and Fireworks Nexus session logs/);
  assert.match(manual, /^---\nname: howicooked\ndescription: [^\n]{60,1024}\n---\n\n# HowICooked\n/);
  for (const [label, text] of [['llms.txt', index], ['SKILL.md', manual]] as const) {
    clean(text, label);
    assert.ok(text.includes(`curl -fsSL ${origin}/install.sh | sh`), label);
    const blocks = [...text.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(block => block[1]!.split('\n')), at = blocks.findIndex(lines => lines.includes(`curl -fsSL ${origin}/install.sh | sh`));
    const first = blocks[at]!.length > 1 ? blocks[at]!.slice(1) : blocks[at + 1]!;
    assert.ok(first.some(line => line.startsWith(`"$HOME/.local/bin/howicooked" publish --endpoint ${origin}`)), `${label} has no publish line after the install line`);
    for (const line of first) assert.match(line, /^"\$HOME\/\.local\/bin\/howicooked" /, `${label} calls a command a fresh shell cannot find: ${line}`);
    assert.match(text, /\n## When to use HowICooked\n/, label);
    for (const word of ['howicooked publish', 'howicooked checkpoint', 'howicooked verify', '--dry-run', `${origin}/api/traces`, 'list_recipes', 'get_recipe', 'get_board']) assert.ok(text.includes(word), `${label} lacks ${word}`);
    assert.ok(text.includes(`[Orbital \\<Ricochet\\>: an arcade game](${origin}/t/${featured}.md)`), label);
    assert.ok(text.includes(`[Launch \\<Week\\>](${origin}/b/launch-week)`), label);
    assert.ok(!text.includes(unlisted) && !text.includes('Private draft'), `${label} lists an unlisted run`);
  }
  for (const word of ['--board', '~/.codex/sessions/', '~/.claude/projects/', 'Content-Type: application/json', 'X-Board-Slug', 'X-Board-Token', '1,500,000 bytes', '400 steps', '24 media files', '1 MiB', '8 MiB', `PUT ${origin}/api/assets/<sha256>`, `GET ${origin}/api/health`, `${origin}/openapi.json`, 'manage token']) assert.ok(manual.includes(word), `SKILL.md lacks ${word}`);
  assert.equal(agentPrompt(origin), `Read ${origin}/SKILL.md and publish my latest coding-agent session to HowICooked.`);
  assert.equal((await call('/llms.txt', { method: 'HEAD' })).status, 200);
  assert.equal(await (await call('/llms.txt', { method: 'HEAD' })).text(), '');
});

await test('Accept: text/markdown turns the home, recipe, board and site pages into Markdown, and browsers keep HTML', async t => {
  const { call, featured, unlisted } = await site(t);
  const home = await call('/', { headers: MD });
  assert.equal(home.headers.get('Content-Type'), 'text/markdown; charset=utf-8'); assert.equal(home.headers.get('Vary'), 'Accept');
  assert.equal(await home.text(), await (await call('/llms.txt')).text());
  const recipe = await call(`/t/${featured}`, { headers: MD });
  assert.equal(recipe.headers.get('Content-Type'), 'text/markdown; charset=utf-8'); assert.equal(recipe.headers.get('Vary'), 'Accept'); assert.equal(recipe.headers.get('X-Robots-Tag'), null);
  assert.equal(await recipe.text(), await (await call(`/t/${featured}.md`)).text());
  const draft = await call(`/t/${unlisted}`, { headers: MD });
  assert.equal(draft.headers.get('X-Robots-Tag'), 'noindex'); assert.ok((await draft.text()).startsWith(UNTRUSTED_HEADER));
  const board = await call('/b/launch-week', { headers: MD }), runs = await board.text();
  assert.equal(board.headers.get('Content-Type'), 'text/markdown; charset=utf-8'); assert.equal(board.headers.get('Vary'), 'Accept'); assert.equal(board.headers.get('X-Robots-Tag'), 'noindex');
  assert.match(runs, /^# Launch \\<Week\\>\n\nEvery run from launch week\n\nA HowICooked Proof Board with 1 run\./);
  assert.ok(runs.includes(`](${origin}/t/${featured}.md)`) && runs.includes(`${origin}/api/boards/launch-week`));
  for (const [path, heading] of [['/about', '# About HowICooked'], ['/contact', '# Contact'], ['/privacy', '# Privacy']]) {
    const res = await call(path, { headers: MD }), text = await res.text();
    assert.equal(res.headers.get('Content-Type'), 'text/markdown; charset=utf-8'); assert.equal(res.headers.get('Vary'), 'Accept');
    assert.ok(text.startsWith(`${heading}\n`) && text.length > 650 && text.includes(`${origin}/llms.txt`), path);
    clean(text, path);
  }
  for (const path of ['/', `/t/${featured}`, '/b/launch-week', '/about', '/contact', '/privacy']) {
    for (const headers of [BROWSER, { Accept: '*/*' }, { Accept: 'text/html, text/markdown;q=0.5' }, { Accept: 'text/markdown;q=0' }, {}]) {
      const res = await call(path, { headers });
      assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/, `${path} ${JSON.stringify(headers)}`);
      assert.equal(res.headers.get('Vary'), 'Accept', path);
    }
  }
  assert.equal((await call('/', { headers: { Accept: 'text/html;q=0.8, text/markdown' } })).headers.get('Content-Type'), 'text/markdown; charset=utf-8');
});

await test('a missing page answers a Markdown request with a Markdown 404 that points to the index', async t => {
  const { call } = await site(t);
  for (const path of ['/no-such-page', '/t/copied-short', '/b/no-such-board', '/t/gone-0123456789abcdef', '/x/`evil`<b>)']) {
    const res = await call(path, { headers: MD }), text = await res.text();
    assert.equal(res.status, 404, path); assert.equal(res.headers.get('Content-Type'), 'text/markdown; charset=utf-8'); assert.equal(res.headers.get('Vary'), 'Accept'); assert.equal(res.headers.get('X-Robots-Tag'), 'noindex');
    assert.ok(text.length > 100 && text.startsWith('# Not found\n'), path);
    for (const link of [`${origin}/llms.txt`, `${origin}/sitemap.xml`, `(${origin}/)`]) assert.ok(text.includes(link), `${path} lacks ${link}`);
    assert.doesNotMatch(text, /evil`|<b>/);
  }
  const html = await call('/no-such-page', { headers: BROWSER });
  assert.equal(html.status, 404); assert.match(html.headers.get('Content-Type') ?? '', /^text\/html/); assert.equal(html.headers.get('X-Robots-Tag'), 'noindex');
  assert.match(await html.text(), /<h1>Not found<\/h1>/);
  assert.deepEqual(await (await call('/api/no-such-route', { headers: MD })).json(), { error: 'NOT_FOUND' });
});

await test('every HTML page carries its words without JavaScript, the agent Link header and escaped publisher text', async t => {
  const { call, featured, unlisted } = await site(t);
  const pages: [string, RegExp][] = [['/', /<h1>Share the recipe behind your AI build\.<\/h1>.*<h2>Install and publish<\/h2><pre><code>curl -fsSL https:\/\/[^\s<]+\/install\.sh \| sh\n&quot;\$HOME\/\.local\/bin\/howicooked&quot; publish --endpoint https:\/\/[^\s<]+<\/code><\/pre>/s], [`/t/${featured}`, /<h1>Orbital &lt;Ricochet&gt;: an arcade game<\/h1><p>Three prompts &amp; a sunlit table<\/p>/], ['/b/launch-week', /<h1>Launch &lt;Week&gt;<\/h1><p>Every run from launch week<\/p>/],
    ['/boards', /<h1>Proof Boards<\/h1>/], ['/about', /<h1>About HowICooked<\/h1>/], ['/contact', /<h1>Contact<\/h1>/], ['/privacy', /<h1>Privacy<\/h1>/], ['/t/copied-short', /<h1>Not found<\/h1>/]];
  for (const [path, heading] of pages) {
    const res = await call(path, { headers: BROWSER }), html = await res.text();
    const root = html.match(/<div id="root">(<main class="static">.*<\/main>)<\/div>/s)?.[1] ?? '';
    assert.match(root, heading, path);
    assert.ok(visible(root).length >= 800, `${path} has ${visible(root).length} characters of static text`);
    assert.equal(root.split('<h1>').length, 2, path); assert.ok(root.indexOf('<h1>') < root.indexOf('<h2>') && root.indexOf('<h2>') < root.indexOf('<h3>'), path);
    for (const link of ['href="/b/launch-week"', `href="/t/${featured}"`, 'href="/about"', 'href="/contact"', 'href="/privacy"', 'href="/llms.txt"']) assert.ok(root.includes(link), `${path} lacks ${link}`);
    assert.ok(!root.includes(unlisted), path);
    assert.doesNotMatch(html, /<noscript|JavaScript to|<(?:img|style)[\s>]|\sstyle=|\son[a-z]+=/, path);
    clean(visible(root), path);
    const link = res.headers.get('Link') ?? '';
    for (const rel of ['</llms.txt>; rel="alternate"; type="text/markdown"', '</openapi.json>; rel="service-desc"', '</.well-known/api-catalog>; rel="api-catalog"', '</.well-known/agent-skills/index.json>; rel="describedby"']) assert.ok(link.includes(rel), `${path} Link lacks ${rel}`);
    assert.match(res.headers.get('Content-Security-Policy') ?? '', /script-src 'self'; style-src 'self'/);
  }
  for (const path of ['/about', '/contact', '/privacy']) {
    const html = await (await call(path)).text();
    assert.ok(visible(html.match(/<main class="static">.*<\/main>/s)![0]).length >= 650, path);
    assert.ok(html.includes(`<link rel="canonical" href="${origin}${path}">`), path); assert.doesNotMatch(html, /noindex/, path);
  }
  assert.match(await (await call('/about')).text(), /<title>About HowICooked · HowICooked<\/title>/);
});

await test('the home page declares what the site is: canonical link, Open Graph, site type and one JSON-LD graph', async t => {
  const { call, featured } = await site(t);
  const html = await (await call('/')).text();
  for (const tag of [`<link rel="canonical" href="${origin}/">`, '<meta property="og:type" content="website">', `<meta property="og:image" content="${origin}/og-home.png">`, `<meta property="og:title" content="${SITE.title}">`, '<meta name="is-agentic-site-type" content="app">', '<meta name="twitter:card" content="summary_large_image">']) assert.ok(html.includes(tag), tag);
  assert.doesNotMatch(html, /noindex/);
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
  assert.equal(blocks.length, 1); assert.equal(html.split('<script').length, 2);
  const data = JSON.parse(blocks[0][1]) as { '@context': string; '@graph': { '@type': string; [key: string]: unknown }[] };
  assert.equal(data['@context'], 'https://schema.org');
  assert.deepEqual(data['@graph'].map(node => node['@type']), ['WebSite', 'SoftwareApplication', 'Organization']);
  const [web, app, org] = data['@graph'];
  assert.equal(web.url, `${origin}/`); assert.equal(app.applicationCategory, 'DeveloperApplication'); assert.deepEqual(app.offers, { '@type': 'Offer', price: '0', priceCurrency: 'USD' });
  assert.deepEqual(org.sameAs, [SITE.repo]); assert.deepEqual(web.publisher, { '@id': org['@id'] });
  clean(blocks[0][1], 'JSON-LD');
  assert.doesNotMatch(await (await call(`/t/${featured}`)).text(), /<script|is-agentic-site-type/);
});

await test('robots.txt welcomes the AI crawlers and the sitemap dates every indexed page and leaves out unlisted and noindex ones', async t => {
  const { call, featured, unlisted } = await site(t);
  const robots = await call('/robots.txt'), rules = await robots.text();
  assert.equal(robots.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  for (const agent of ['*', 'GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot']) assert.ok(rules.includes(`User-agent: ${agent}\nAllow: /\n`), agent);
  assert.doesNotMatch(rules, /Disallow/); assert.ok(rules.endsWith(`Sitemap: ${origin}/sitemap.xml\n`));
  const map = await call('/sitemap.xml'), xml = await map.text();
  assert.equal(map.headers.get('Content-Type'), 'application/xml; charset=utf-8');
  const entries = [...xml.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod><\/url>/g)].map(found => found[1]);
  assert.deepEqual(entries, ['/', '/boards', '/about', '/contact', '/privacy', '/llms.txt', '/SKILL.md', `/t/${featured}`].map(path => origin + path));
  assert.equal(xml.split('<url>').length - 1, entries.length);
  assert.ok(!xml.includes(unlisted) && !xml.includes('/b/'));
});

await test('the API description, API catalog, skills index and MCP server card are valid and point at this origin', async t => {
  const { call } = await site(t);
  const spec = await call('/openapi.json'), api = await spec.json() as { openapi: string; servers: { url: string }[]; paths: Record<string, Record<string, { operationId: string }>> };
  assert.match(spec.headers.get('Content-Type') ?? '', /^application\/json/); assert.equal(spec.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(api.openapi, '3.1.0'); assert.deepEqual(api.servers, [{ url: origin }]);
  assert.deepEqual(Object.keys(api.paths), ['/api/health', '/api/traces', '/t/{id}.json', '/t/{id}.md', '/api/boards', '/api/boards/{slug}', '/api/assets/{sha256}', '/mcp']);
  const operations = Object.values(api.paths).flatMap(item => Object.values(item).map(operation => operation.operationId));
  assert.equal(new Set(operations).size, operations.length); assert.ok(operations.includes('publishRecipe') && operations.includes('listRecipes'));
  assert.equal((await call('/api/health')).status, 200);

  const catalog = await call('/.well-known/api-catalog'), linkset = await catalog.json() as { linkset: Record<string, { href: string }[] | string>[] };
  assert.match(catalog.headers.get('Content-Type') ?? '', /^application\/linkset\+json/);
  assert.equal(linkset.linkset[0].anchor, `${origin}/`);
  assert.equal((linkset.linkset[0]['service-desc'] as { href: string }[])[0].href, `${origin}/openapi.json`);
  assert.equal((linkset.linkset[0]['service-doc'] as { href: string }[])[0].href, `${origin}/SKILL.md`);

  const skills = await (await call('/.well-known/agent-skills/index.json')).json() as { $schema: string; skills: { name: string; type: string; description: string; url: string; digest: string }[] };
  assert.equal(skills.$schema, 'https://schemas.agentskills.io/discovery/0.2.0/schema.json'); assert.equal(skills.skills.length, 1);
  const [skill] = skills.skills, served = await call(skill.url), body = await served.text();
  assert.deepEqual([skill.name, skill.type], ['howicooked', 'skill-md']); assert.equal(served.status, 200);
  assert.equal(skill.digest, `sha256:${await sha256(body)}`); assert.equal(body, await (await call('/SKILL.md')).text());
  assert.ok(body.includes(`description: ${skill.description}\n`));

  for (const path of ['/.well-known/mcp/server-card.json', '/mcp/server-card']) {
    const card = await (await call(path)).json() as { name: string; version: string; remotes: { type: string; url: string }[] };
    assert.equal(card.name, 'howicooked'); assert.match(card.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(card.remotes.map(remote => [remote.type, remote.url]), [['streamable-http', `${origin}/mcp`]]);
  }
});

await test('POST /mcp answers initialize, tools/list and the three read-only tools over JSON-RPC, and refuses the rest by the book', async t => {
  const { call, rpc, featured, unlisted } = await site(t);
  const hello = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  assert.equal(hello.res.status, 200); assert.match(hello.res.headers.get('Content-Type') ?? '', /^application\/json/);
  assert.deepEqual([hello.reply!.jsonrpc, hello.reply!.id], ['2.0', 1]);
  assert.equal(hello.reply!.result.protocolVersion, '2025-06-18'); assert.equal(hello.reply!.result.serverInfo.name, 'howicooked'); assert.deepEqual(hello.reply!.result.capabilities, { tools: { listChanged: false } });
  assert.equal((await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).reply!.result.protocolVersion, '2025-11-25');
  const badProto = await call('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '1999-01-01' }, body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/list' }) });
  assert.equal(badProto.status, 400);
  assert.equal((await badProto.json() as { error: { code: number } }).error.code, -32600);
  const okProto = await call('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/list' }) });
  assert.equal(okProto.status, 200);
  const ready = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(ready.res.status, 202); assert.equal(ready.reply, undefined);
  assert.deepEqual((await rpc({ jsonrpc: '2.0', id: 'p', method: 'ping' })).reply, { jsonrpc: '2.0', id: 'p', result: {} });

  const tools = (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).reply!.result.tools as { name: string; description: string; inputSchema: { type: string; required?: string[] }; annotations: { readOnlyHint: boolean } }[];
  assert.deepEqual(tools.map(tool => [tool.name, tool.inputSchema.type, tool.inputSchema.required ?? [], tool.annotations.readOnlyHint]), [['list_recipes', 'object', [], true], ['get_recipe', 'object', ['id'], true], ['get_board', 'object', ['slug'], true]]);
  const tool = async (name: string, args: Record<string, unknown> = {}) => (await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name, arguments: args } })).reply!;
  const listed = await tool('list_recipes'), rows = JSON.parse(listed.result.content[0].text) as { id: string; markdownUrl: string }[];
  assert.equal(listed.result.isError, false); assert.deepEqual(rows.map(row => [row.id, row.markdownUrl]), [[featured, `${origin}/t/${featured}.md`]]);
  const recipe = await tool('get_recipe', { id: featured });
  assert.equal(recipe.result.content[0].text, await (await call(`/t/${featured}.md`)).text()); assert.equal(recipe.result.isError, false);
  assert.ok((await tool('get_recipe', { id: unlisted })).result.content[0].text.startsWith(UNTRUSTED_HEADER));
  for (const args of [{}, { id: 7 }, { id: '../../etc' }, { id: 'gone-0123456789abcdef' }]) assert.equal((await tool('get_recipe', args)).result.isError, true);
  const board = await tool('get_board', { slug: 'launch-week' });
  assert.equal(board.result.content[0].text, await (await call('/b/launch-week', { headers: MD })).text());
  for (const args of [{}, { slug: 'no-such-board' }, { slug: 'Bad Slug' }]) assert.equal((await tool('get_board', args)).result.isError, true);
  assert.equal((await tool('delete_everything')).error!.code, -32602);

  assert.equal((await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' })).reply!.error!.code, -32601);
  const garbled = await rpc(undefined, '{');
  assert.equal(garbled.res.status, 400); assert.deepEqual(garbled.reply, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  for (const body of [[], 'text', { id: 6, method: 'ping' }, { jsonrpc: '2.0', id: 6 }]) assert.equal((await rpc(body)).reply!.error!.code, -32600);
  assert.equal((await rpc(undefined, JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping', params: { pad: 'x'.repeat(70_000) } }))).res.status, 413);
  const read = await call('/mcp');
  assert.equal(read.status, 405); assert.equal(read.headers.get('Allow'), 'POST, OPTIONS');
  const preflight = await call('/mcp', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*'); assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /Content-Type/);
});
