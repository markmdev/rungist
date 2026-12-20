export const SITE = {
  name: 'HowICooked',
  title: 'HowICooked: show how you cooked it',
  tagline: 'Show how you cooked it.',
  headline: 'Share the recipe behind your AI build.',
  pitch: 'Turn a Codex, Claude Code or Fireworks Nexus session into a link that replays your prompts, diffs and visual checkpoints. Log text is scrubbed on your machine first.',
  trust: ['Log text scrubbed on your machine', 'No login', 'SHA-256 re-checked in every browser'],
  repo: 'https://github.com/markmdev/rungist',
} as const;
export const ISSUES_URL = `${SITE.repo}/issues`;
export const installCommand = (origin: string): string => `curl -fsSL ${origin}/install.sh | sh`;
// WHY: the installer links the command into ~/.local/bin, which a shell that was open before the install does not have on PATH yet.
export const INSTALLED_CLI = '"$HOME/.local/bin/howicooked"';
export const publishCommand = (origin: string): string => `${INSTALLED_CLI} publish --endpoint ${origin}`;
export const agentPrompt = (origin: string): string => `Read ${origin}/SKILL.md and publish my latest coding-agent session to HowICooked.`;

export interface SitePage { title: string; lead: string; sections: { heading: string; body: string[] }[] }
export const SITE_PAGES = {
  about: {
    title: 'About HowICooked',
    lead: 'HowICooked turns a coding-agent session log into a page anyone can replay: the prompts, the tool calls, the diffs and the visual checkpoints, in the order they happened.',
    sections: [
      { heading: 'Why it exists', body: ['A finished demo shows the answer. The session log shows the work, but it is full of keys, emails and file paths, so nobody shares it. HowICooked scrubs the log on your machine and publishes what is left as a recipe that other people and other agents can read, copy and check.'] },
      { heading: 'How it works', body: ['Drop a Codex, Claude Code, Fireworks Nexus, Gemini CLI or Aider session into the browser, or run the CLI in your repository. Keys, email addresses and paths outside the workspace are removed before anything is uploaded.', 'Each step is hashed into a SHA-256 chain. Every reader’s browser recomputes that chain and compares it with the hash carried in the link.'] },
      { heading: 'What the seal means', body: ['An unaltered seal means the record has not changed since it was published. It does not prove the log was genuine before that, and it does not say which model answered a call.'] },
      { heading: 'Open source', body: [`HowICooked is MIT licensed. The viewer, the CLI and the Cloudflare Worker live in one repository at [github.com/markmdev/rungist](${SITE.repo}). No login is needed to read or to publish.`, 'Agents can start from [llms.txt](/llms.txt) or [SKILL.md](/SKILL.md).'] },
    ],
  },
  contact: {
    title: 'Contact',
    lead: 'The way to reach the people who maintain HowICooked is a GitHub issue. There is no support inbox, chat widget or account system.',
    sections: [
      { heading: 'Bugs and questions', body: [`Open an issue at [github.com/markmdev/rungist/issues](${ISSUES_URL}). Say what you did, what you expected and what happened. A link to the recipe helps. Never paste a manage token or a board key into an issue.`] },
      { heading: 'Something private got published', body: ['Delete the recipe yourself right away. Open it in the tab you published from and press Delete trace, or run `howicooked delete <recipe-url> --token <manage-token>`. The manage token is shown once, when you publish.', 'If you no longer hold the token, open an issue that names the recipe link and the kind of value. Do not repeat the value itself.'] },
      { heading: 'Security reports', body: ['For a security problem, open an issue that says you have a report and asks for a private channel. Please do not post the details in public.'] },
      { heading: 'Why GitHub only', body: ['Keeping support in one public place means answers stay searchable, and nobody has to hand over an email address to ask a question.'] },
    ],
  },
  privacy: {
    title: 'Privacy',
    lead: 'HowICooked has no accounts, no cookies and no analytics. This page says what leaves your machine and what the server keeps.',
    sections: [
      { heading: 'Before you publish', body: ['A session you drop into the browser is parsed and scrubbed inside that tab, and the CLI does the same on your machine. Nothing is uploaded until you press Publish, or run the publish command without `--dry-run`.', 'Key shapes, email addresses, your account name and paths outside the workspace are removed. Output from commands that touched outside paths is withheld, and you can list more values to remove.'] },
      { heading: 'What the server stores', body: ['The scrubbed log record, its screenshots and clips, and a SHA-256 hash of the manage token, never the token itself. A published recipe is public to anyone who has its link.', 'The server scans every JSON record again and refuses one that still looks like it holds a key or a private path. Screenshots and clips are checked for format, size and digest only, so inspect your media before publishing.'] },
      { heading: 'Rate limiting', body: ['To stop abuse, the server keeps a salted hash of the network address for each write, in one-minute buckets that are cleared on a rolling basis. It is not joined to anything else.'] },
      { heading: 'What your browser does', body: ['Verification runs in your browser: it downloads the record and recomputes every hash. Tokens you hold stay in that tab’s session storage and are gone when you close it. If you ask to check commits or a pull request, your browser calls api.github.com directly.'] },
      { heading: 'No tracking', body: ['No third-party scripts, fonts or pixels are loaded. The site runs on Cloudflare Workers, which handles requests as the hosting provider.'] },
      { heading: 'Deleting', body: ['Delete a recipe with its manage token, from the tab that published it or with `howicooked delete`. Deletion removes the record and any media that no other recipe uses.', `Questions go to [GitHub Issues](${ISSUES_URL}).`] },
    ],
  },
} as const satisfies Record<string, SitePage>;
export type SitePageId = keyof typeof SITE_PAGES;
export const isSitePage = (id: string): id is SitePageId => Object.hasOwn(SITE_PAGES, id);

export type InlinePart = { kind: 'text' | 'code'; text: string } | { kind: 'link'; text: string; href: string };
export function inlineParts(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let at = 0;
  for (const found of text.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`/g)) {
    if (found.index > at) parts.push({ kind: 'text', text: text.slice(at, found.index) });
    parts.push(found[3] !== undefined ? { kind: 'code', text: found[3] } : { kind: 'link', text: found[1], href: found[2] });
    at = found.index + found[0].length;
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) });
  return parts;
}
export function sitePageMarkdown(page: SitePage, origin: string): string {
  const absolute = (text: string): string => text.replace(/\]\(\//g, `](${origin}/`);
  return [`# ${page.title}`, '', absolute(page.lead), ...page.sections.flatMap(section => ['', `## ${section.heading}`, ...section.body.flatMap(line => ['', absolute(line)])]), ''].join('\n');
}
