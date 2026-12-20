# HowICooked

**AI demos look fake. Show the recipe.**

Every day someone posts a demo of what a coding agent made, and the first reply is always the same: *how?* The honest answer lives in a session log nobody can share. It is tens of megabytes of JSON, it is full of home-directory paths and API keys, and a screenshot of it proves nothing.

HowICooked turns that log into a link. One command, or one drag into the browser, scrubs a coding-agent session on your machine (Codex, Claude Code, Aider, Gemini CLI, or any chat-completions log) and publishes a page that reads like a recipe: the prompt, what the product looked like, what the agent committed, and every tool call behind a click. Each step is chained with SHA-256, so anyone who opens the link can recompute the whole run in their own browser and see that nothing was edited after the fact.

[![The share card for HowICooked's own build: 19 steps, 4 commits, 3 checkpoints, 96.1% of input tokens were cache reads on Fireworks Nexus](docs/images/share-card.png)](https://howicooked.markmorgan-dev.workers.dev/t/rungist-self-build-on-fireworks-nexus-auto-b4033cd81a57a4fe)

| | |
| --- | --- |
| **Live** | [howicooked.markmorgan-dev.workers.dev](https://howicooked.markmorgan-dev.workers.dev) |
| **HowICooked building itself** | [The self-build trace](https://howicooked.markmorgan-dev.workers.dev/t/rungist-self-build-on-fireworks-nexus-auto-b4033cd81a57a4fe): two Codex sessions on Fireworks Nexus Auto, 19 steps, 4 commits |
| **Install** | `curl -fsSL https://howicooked.markmorgan-dev.workers.dev/install.sh \| sh` |
| **Deeper** | [Architecture](docs/architecture.md) · [Business model](docs/business-model.md) |

HowICooked was first published as RunGist. The installer links one command under two names, `howicooked` and `rungist`, and the examples below use `rungist`. The workspace packages, the `rungist.v1` bundle schema and the Git notes ref keep the old name, so every published trace, link and verify command still works. The self-build trace carries the old name in its title because a sealed record cannot be retitled.

## Who needs this

- **Builders sharing their work.** The prompt and the path are more interesting than the result. A HowICooked link shows both, with a share card, a post that quotes only measured numbers, and a README badge.
- **Teams reviewing agent-written pull requests.** A reviewer sees the prompts, the tool calls and the commits the agent recorded, next to the diff they are about to approve.
- **Contractors and agencies handing work over.** A client gets a tamper-evident record of the build instead of a raw transcript.
- **Hackathon organizers and cohort leads.** One board per event. Every submission is a replayable run a judge can re-verify.

## Try it in two minutes

### In the browser

1. Open the [self-build trace](https://howicooked.markmorgan-dev.workers.dev/t/rungist-self-build-on-fireworks-nexus-auto-b4033cd81a57a4fe). Replay it step by step with `←` `→` and `Space`, or switch to `Read Recipe` and read it top to bottom, or to `Gallery` to pick another published build; `Prompts only` leaves just what the builder asked for. Every step has its own link: add `#s12` to open step 12.
2. Open the seal to watch your browser recompute all 19 step hashes and the root hash with `crypto.subtle`. From the same panel it can ask GitHub directly whether each recorded commit exists with the same committer time.
3. Press `Publish yours` (`Drop a log` on the home page) and drop in a session log, or load a built-in sample. It reads Codex and Claude Code `.jsonl`, Aider's `.aider.chat.history.md`, a Gemini CLI session `.json`, and any chat-completions `.jsonl`. The session is parsed and scrubbed inside the tab, and you see exactly what was removed before anything leaves your machine. Nothing is uploaded until you choose to publish.
4. Press `Share` for the card, the post, the badge, a link to the exact step and the link for agents.

### From the terminal

Requires Git and Node.js 22 or newer.

```sh
curl -fsSL https://howicooked.markmorgan-dev.workers.dev/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
export RUNGIST_ENDPOINT=https://howicooked.markmorgan-dev.workers.dev

rungist publish --title 'Build the feature' --dry-run --out run.json
rungist verify run.json
rungist publish --title 'Build the feature'
rungist verify "$RUNGIST_ENDPOINT/t/<trace-id>" --github
```

Run inside the repository the agent worked in. Without a session path, `publish` picks the most recently modified local Codex or Claude Code transcript for that repository; pass paths to combine several sessions into one run, or to publish an Aider history, a Gemini CLI session or a chat-completions log. `--dry-run --out` writes the scrubbed bundle to a file so you can read it before it is public.

While the agent works, record what the product looked like:

```sh
rungist checkpoint 'Tests passed' --tests pass --test-summary 'Unit suite green' --image ./preview.png
rungist checkpoint 'First cut' --image ./frame.png --video ./cut.mp4
```

A checkpoint can carry a short MP4 (up to 8 MB) next to its still. The still is the poster and the link preview; the clip plays in the Time Machine and in the recipe.

Other commands:

| Command | What it does |
| --- | --- |
| `rungist publish --redact-literal '<value>'` | Also removes a value only you know is private. |
| `rungist publish --public-prompt '<text>'` | Publishes your replacement instead of a recorded prompt. Repeat it to replace prompts in order; recorded prompts beyond the last replacement are left out. The page marks each one as edited by the publisher. |
| `rungist publish --keep-literal '<value>'` | Leaves one automatically hidden value in place, for an account name that is also an ordinary word in your code. |
| `rungist publish --write-trailer` | Adds a `RunGist:` entry to the Git notes ref `refs/notes/rungist`, without rewriting a commit the bundle refers to. |
| `rungist backfill --repo . --bundle run.json --screenshots '<commit-sha>:preview.png' --videos '<commit-sha>:cut.mp4' --out updated.json` | Attaches screenshots, and clips for commits that have one, after the fact. They are labelled as rendered later. A screenshot or clip that a newer one replaces leaves the bundle unless another checkpoint still shows it. Backfill reads the commits' diffs again, so repeat any `--redact-literal` and `--keep-literal` you published with. |
| `rungist delete "$RUNGIST_ENDPOINT/t/<trace-id>" --token '<manage-token>'` | Takes a trace down. The management token is shown once at publish. |

### Proof Boards

A board is one public page at `/b/<slug>` for a team, a cohort or an event. It lists every run with live totals, and `Verify All in Browser` recomputes every run's hash chain in the visitor's browser. The search box filters the runs by title, summary, agent, model, repository or hash. `Export JSON` and `Export CSV` download the audit.

```sh
curl -sS -X POST "$RUNGIST_ENDPOINT/api/boards" -H 'Content-Type: application/json' \
  -d '{"name":"Platform team","description":"Agent PRs for Q1"}'
RUNGIST_BOARD_KEY='<publish-key>' rungist publish --title 'Build the feature' --board platform-team
```

The response carries the board's publish key once. The server stores only its SHA-256.

### GitHub PR receipts

`rungist pr-comment` writes a Markdown receipt for a pull request: the seal it recomputed, the root hash, how many of the pull request's commits the run records, what was scrubbed, and a `Replay Agent Run` link.

```sh
rungist pr-comment "$RUNGIST_ENDPOINT/t/<trace-id>" --pr https://github.com/owner/repo/pull/12 --github --out receipt.md
```

To post it automatically, copy [`.github/rungist-pr-receipt.example.yml`](.github/rungist-pr-receipt.example.yml) to `.github/workflows/rungist-pr-receipt.yml` set `RUNGIST_ENDPOINT` in it to the host your runs are published on, and put a link from that host in the pull request description. The template ships with a placeholder host, and a link on any other host is ignored, so an unset endpoint finds nothing. `Share` → `Open PR Card` → `Copy GitHub Action YAML` gives the same file with the host already filled in. It needs no secrets and keeps one sticky comment up to date. Set `RUNGIST_REQUIRED` to `'true'` to fail pull requests that carry no link. A receipt whose record does not hash to the ID in its link is marked VOID.

## Share kit

Every published trace has five ways out:

| | |
| --- | --- |
| **Card** | `/t/<trace-id>/card.svg`, a 1200 × 630 card drawn by the Worker from the stored facts. `Download PNG receipt` renders it in your browser at 2400 × 1260, ready to attach to a post. |
| **Post** | A post for X that fits the limit and quotes only numbers measured from the run. |
| **Step link** | `/t/<trace-id>#s12` opens the run at step 12. `?step=12` works too, and the address follows you as you step. |
| **Badge** | `[![HowICooked verified](https://howicooked.markmorgan-dev.workers.dev/t/<trace-id>/badge.svg)](https://howicooked.markmorgan-dev.workers.dev/t/<trace-id>)` ![HowICooked badge: Fireworks Nexus, 19 steps, 4 commits, 96.1% cached](docs/images/badge.svg) |
| **For agents** | `/t/<trace-id>.md` is the same run as Markdown: paste the link into any coding agent to repeat or review the work. `/t/<trace-id>.json` is the canonical bundle. |

The card and the badge never state a number the run does not hold. The cache figure appears only when the session log recorded cache reads, and Fireworks Nexus is named only when every session in the run went through it. The seal on the card is drawn from the run's root hash: its curves are set by the first bytes and its ring of 256 ticks is the hash itself, one tick per bit, so two runs never share a seal. The badge is 20 pixels tall, too small for that ring, so its emblem is the seal's inner rose alone: the root hash sets how many petals it has and how far it is turned, and the first 16 characters of the hash are in the badge's title.

## How Fireworks Nexus Auto powers this

HowICooked was built on Nexus Auto, and it is the tool we used to prove it.

- **Built with it.** The core engine, the CLI, the Worker API and the review fixes were written in `nexus codex` sessions with `provider: fireworks-ai` and `model: nexus/auto`. So was Site2API, a second project the team built the same week.
- **Made for it.** HowICooked reads the session logs those runs leave behind and shows what Nexus did: sessions, tool calls, and fresh-input, cache-read and output tokens. A run that went through Nexus says so on its page, its card and its badge.
- **Published, not claimed.** Both builds are public traces. Open either one and recompute it.

| Published trace | Sessions | Steps | Tool calls | Fresh input | Cache read | Output | Cache-read share |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [HowICooked self-build](https://howicooked.markmorgan-dev.workers.dev/t/rungist-self-build-on-fireworks-nexus-auto-b4033cd81a57a4fe) | 2 | 19 | 80 | 179,011 | 4,362,613 | 77,126 | **96.1%** |
| [Site2API](https://howicooked.markmorgan-dev.workers.dev/t/site2api-browser-workflow-compiler-on-fireworks-nexus-auto-1ee3ecfaaa2c60a7) | 3 | 28 | 172 | 375,161 | 14,146,412 | 117,702 | **97.4%** |

Those two traces hold 19.3 million tokens. Across every Nexus session the team ran that week, our own count is over 130 million tokens. Most of those sessions were never published, so that total is our figure and not one you can recompute from this repository. The table is.

What the logs prove, and what they do not:

- **Cache-read share** is cache-read tokens divided by fresh input plus cache-read tokens, summed over the sessions in a run. It is a measurement of these runs, not a cache-hit guarantee.
- **`nexus/auto` is the requested model.** The local logs do not name the model each call was routed to, so HowICooked does not invent one.
- **Not everything was Nexus.** The viewer's interface polish was done in Claude Code. That run is [published too](https://howicooked.markmorgan-dev.workers.dev/t/rungist-web-viewer-claude-code-ui-polish-pass-3c1ce88ee3453241) and its page does not mention Nexus.

## What the seal means, and what it does not

HowICooked is careful about this, because a proof product that overstates its proof is worth nothing.

**It does**

- Chain every step: `hash[i] = SHA-256(hash[i-1] + canonical JSON of step i)`. The trace ID ends in the first 16 hex characters of the root hash, so a link names exactly one record.
- Refuse a bundle whose chain does not recompute, at publish and again in every viewer's browser.
- Scrub on your machine, before upload: private keys, bearer tokens, vendor API tokens, AWS and Google keys, JWTs, `SECRET=`-style assignments, email addresses, and home-directory paths. Paths inside the repository become relative. A tool call that names a path outside the workspace is withheld whole.
- Show the redaction counts on the published page. The CLI, the browser import and the Worker each scan the finished bundle and refuse one that still holds a credential, an email address or a path outside the workspace. The refusal names the kind of value and where it is, never the value.
- Serve the viewer under a strict Content Security Policy: no inline script or style, no third-party origin except `api.github.com`.

**It does not**

- Prove a transcript is authentic. The chain shows a record has not changed since it was sealed. It is not a signature, and it cannot show that the session log was genuine before sealing.
- Verify commits on the server. Commit checks run from your browser or the CLI against GitHub, and commits that could not be looked up are reported as not checked.
- Find every secret. A credential printed without a recognizable prefix, text inside a screenshot, or a path a shell command builds at run time can get through. Read the dry-run bundle and its images before publishing.
- Keep an unlisted trace private. Anyone with the link can read it.

## Run it yourself

```sh
npm ci
npx playwright install chromium
npm run typecheck && npm run build && npm test
npm link --workspace @rungist/cli
```

The suite includes browser tests: they start the Worker in-process on `127.0.0.1`, publish the showcase film to it and drive the built viewer in headless Chromium.

| Package | What is in it |
| --- | --- |
| `packages/core` | The bundle schema, the five session parsers, run comparison, workspace redaction and the leak scan, validation, the hash chain and the Markdown renderer. |
| `packages/cli` | `checkpoint`, `publish`, `backfill`, `verify`, `pr-comment` and `delete`. |
| `packages/worker` | The Cloudflare Worker: D1 for metadata, R2 for bundles, images and clips, share cards and badges. |
| `packages/web` | The viewer (React and Vite). `npm run build` writes it into `packages/worker/public`, which the Worker serves. |

For interface work, run the Worker with `npx wrangler dev --ip 127.0.0.1` in `packages/worker` and `npm run dev --workspace @rungist/web`. Set `RUNGIST_DEV_WORKER` if the Worker is not on `http://127.0.0.1:8787`.

To deploy your own, run `npm run build` from the repository root, then from `packages/worker`:

```sh
npx wrangler d1 migrations apply rungist --remote
npx wrangler deploy
npx wrangler deploy --config wrangler.howicooked.toml
```

The two configs differ only in the Worker name. Both serve the same build from the same D1 database and R2 bucket, so a trace or board published on one host opens on the other.

Use a dedicated, initially empty R2 bucket so the storage ledger is accurate. `ADMIN_TOKEN` enables curated publication and administrative deletion, and `IP_HASH_SALT` keys the stored rate-limit identifiers. Both are optional Worker secrets. Storage, limits and the delete path are described in [docs/architecture.md](docs/architecture.md).

## License

MIT. See [LICENSE](LICENSE).
