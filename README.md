# RunGist

RunGist turns Codex (including Fireworks Nexus Auto) and Claude Code sessions into verifiable, Git-anchored timelines. It ships a shared bundle format, a CLI, a Worker API, and a web viewer that replays a run step by step and re-checks its SHA-256 chain in the browser. Boards group a team’s runs on one page that anyone can re-verify, and PR receipts put the same proof in front of a reviewer.

**Live:** [rungist.markmorgan-dev.workers.dev](https://rungist.markmorgan-dev.workers.dev)

Install the CLI with Git and Node.js 22+:

```sh
curl -fsSL https://rungist.markmorgan-dev.workers.dev/install.sh | sh
```

## Who it’s for

- **Engineering teams reviewing agent-authored PRs:** Inspect the prompts, tool waterfall, and Git-anchored diffs before merging. Copy the playbook to rerun the checks or repeat the work.
- **Contractors and agencies handing off work:** Give clients a tamper-evident build receipt instead of a raw transcript. RunGist scrubs known `.env` values and personal email addresses and withholds calls that name outside-workspace paths. Review the bundle before sharing it.
- **Hackathon organizers, DevRel and cohort leads:** Give every team one board. Each submission is a replayable run whose hash chain a judge can recompute in their own browser, with the board’s audit exported as JSON or CSV.

## How Fireworks Nexus is used

RunGist’s core engine, CLI, Worker API, and non-UI review fixes were built in coding sessions run through `nexus codex` with `provider: fireworks-ai` and `model: nexus/auto`. RunGist surfaces telemetry from those session logs: the sessions and their recorded tool calls, plus fresh-input, cache-read, and output token counts. In the [published self-build trace](https://rungist.markmorgan-dev.workers.dev/t/rungist-self-build-on-fireworks-nexus-auto-03c10d31d48edf53), cache reads account for about 96% of input tokens overall and between 96% and 97% in the initial core build. The share is cache reads divided by fresh input plus cache reads, not a cache-hit guarantee.

`nexus/auto` is the requested model. The local logs do not identify the routed model by name for each call, so RunGist does not invent those names.

## Local setup

Use Node.js 22+ and Git:

```sh
npm ci
npm run typecheck && npm run build && npm test
npm link --workspace @rungist/cli
```

## Record and review a run

```sh
rungist checkpoint 'Tests passed' --tests pass --test-summary 'Unit suite green' --image ./preview.png
rungist publish ./rollout.jsonl ./claude-session.jsonl --title 'Build the feature' --dry-run --out run.json
rungist verify run.json
```

Without a session path, `publish` attempts to find the most recently modified local Codex or Claude transcript matching the repository. Pass paths explicitly to combine runs. Use `--redact-literal` for additional literal values and `--public-prompt` to publish one replacement prompt instead of the recorded prompts.

Review `run.json` and screenshots before publishing. Redaction is conservative but cannot infer all private data (for example, a credential printed without a recognizable prefix, data in an image, or a shell command that constructs a path dynamically). The Worker rejects recognizable secrets but cannot know publisher-specific literals. Unlisted traces are not private: anyone with the URL can fetch them.

```sh
export RUNGIST_ENDPOINT=https://your-worker.example
rungist publish ./rollout.jsonl --title 'Build the feature'
rungist verify "$RUNGIST_ENDPOINT/t/<trace-id>" --github
rungist delete "$RUNGIST_ENDPOINT/t/<trace-id>" --token '<manage-token>'
```

Save the one-time management token somewhere private. `--write-trailer` adds a `RunGist:` entry to the Git notes ref `refs/notes/rungist`, without rewriting a commit the bundle may reference. `--github` checks recorded commit SHAs and committer dates with GitHub for sessions with recorded GitHub repository metadata; it accepts `GH_TOKEN` or `GITHUB_TOKEN` for authenticated requests.

Use `rungist backfill --repo . --bundle run.json --screenshots '<commit-sha>:preview.png' --out updated.json` to enrich a local bundle. `--out` writes a canonical JSON file and a `.sha256` sidecar. Keep the expected hash independently if you need to detect wholesale replacement of both files. The provenance chain is tamper-evident against a known hash, not a signature or proof that the transcript is authentic.

## Boards

A board is a public page at `/b/<slug>` that lists runs with live totals: runs, commits recorded, secrets and paths scrubbed, and the Fireworks Nexus cache-read share. `Verify All in Browser` fetches every run and recomputes its step hashes and root in the visitor’s browser. `Export JSON` and `Export CSV` download the audit, including each run’s check result.

Create one from `/boards` or with the API. The response carries the publish key once; the server stores only its SHA-256.

```sh
curl -sS -X POST "$RUNGIST_ENDPOINT/api/boards" -H 'Content-Type: application/json' -d '{"name":"Platform team","description":"Agent PRs for Q1"}'
RUNGIST_BOARD_KEY='<publish-key>' rungist publish ./rollout.jsonl --title 'Build the feature' --board platform-team
```

| Endpoint | What it does |
| --- | --- |
| `GET /api/boards` | Boards with their totals, most recently active first. |
| `POST /api/boards` | Creates a board from `name`, `description` and optional `slug` and `ownerLabel`. Returns `slug`, `url` and `publishToken`. |
| `GET /api/boards/<slug>` | The board, its totals and its runs, newest first. |
| `POST /api/boards/<slug>/traces` | Adds a published run by `id`. Needs `X-Board-Token`. |
| `POST /api/traces` with `X-Board-Slug` and `X-Board-Token` | Publishes a run straight onto the board. A wrong key stores nothing. |
| `DELETE /api/boards/<slug>/traces/<id>` | Takes a run off the board. Needs `X-Board-Token`, or the run’s own `X-Manage-Token`. |
| `DELETE /api/boards/<slug>` | Deletes the board. Its runs keep their own links. Needs `X-Board-Token`. |

Anyone with the link can read a board, and anyone can create one, within a per-network rate limit. Names and descriptions are refused if they hold anything shaped like a key. Deleting a run removes it from every board. A board holds up to 500 runs.

## PR receipts

`rungist pr-comment` renders a Markdown receipt for a pull request: the seal it recomputed, the root hash, recorded commits, what was scrubbed, Fireworks Nexus cache-read share and token counts when the run has them, files touched, and a `Replay Agent Run` link.

```sh
rungist pr-comment "$RUNGIST_ENDPOINT/t/<trace-id>" --pr https://github.com/owner/repo/pull/12 --github --out receipt.md
rungist pr-comment run.json --url "$RUNGIST_ENDPOINT/t/<trace-id>"
```

`--pr` asks GitHub for the pull request’s commits and reports how many of them the run records. `--github` also checks each recorded commit and its committer time. A receipt whose record does not hash to the ID in its link is marked VOID and carries no replay link.

[`.github/rungist-pr-receipt.example.yml`](.github/rungist-pr-receipt.example.yml) posts the receipt as one sticky comment. Copy it into your repository as `.github/workflows/rungist-pr-receipt.yml`, set `RUNGIST_ENDPOINT` to your RunGist origin, and put a RunGist link in the pull request description. It needs no secrets, passes with a notice when a pull request has no link, and skips the comment on pull requests from forks. Set `RUNGIST_REQUIRED` to `'true'` to fail pull requests without a link. In the viewer, `Share` → `PR Card` checks a public pull request from your browser and copies the same Markdown, or the workflow with the endpoint already filled in.

## Packages

- `packages/core`: schema, parsers, workspace redaction, validation, provenance and Markdown.
- `packages/cli`: checkpoint, publish, backfill, verify, pr-comment and delete commands.
- `packages/worker`: Cloudflare Worker with D1 metadata and R2 storage.
- `packages/web`: the viewer (React + Vite). `npm run build` writes it into `packages/worker/public`, which the Worker serves.

## Viewer

`/` opens the first featured trace; `/t/<trace-id>` opens any published one. A run opens on one column: the prompt, the screenshot or tool calls of the current step, one summary line, and a timeline along the bottom that replays the run (`←` `→` step, `Space` plays). `Inspect Diff & Tools` and the seal open the diff, tool calls, telemetry, agent playbook and proof in a side panel. The viewer recomputes every step hash and the root hash with `crypto.subtle`, and can ask GitHub directly whether each recorded commit exists with the same committer time (GitHub allows 60 anonymous lookups an hour per network; commits it could not look up are reported as not checked).

`Import` parses and scrubs a session of up to 50 MB inside the tab, shows before and after for what it removed with the exact counts, and publishes only when you press `Publish`, either as an unlisted link or onto a board whose key you hold. `Load sample dirty Codex/Nexus log` loads a synthetic session with fake keys, a fake email address and fake private paths so you can watch the scrubbing without a file of your own. A browser import has no repository, so it carries no git diffs or commits; publish with the CLI from the repo to attach them. The management token and any board key are shown once and kept in that tab's session storage.

For UI work, run the Worker with `npx wrangler dev --ip 127.0.0.1` in `packages/worker` and `npm run dev --workspace @rungist/web`; set `RUNGIST_DEV_WORKER` if the Worker is not on `http://127.0.0.1:8787`.

## Worker operations

`packages/worker/public` is build output and is not committed, so run `npm run build` from the repository root first. Then, from `packages/worker`, apply the D1 migrations (`0003_boards.sql` adds boards) to the configured database and deploy:

```sh
npx wrangler d1 migrations apply rungist --remote
npx wrangler deploy
```

Use a dedicated, initially empty R2 bucket for the storage ledger to be accurate. Set `ADMIN_TOKEN` to enable curated publication and administrative deletion, and `IP_HASH_SALT` to key the stored rate-limit identifiers. Both are optional Worker secrets. Exact duplicate traces return a conflict rather than minting another management token.

Deleting a trace removes its JSON and hides its trace URL; shared content-addressed images remain accessible. D1 reserves storage before each R2 write and keeps the reservation on ambiguous upstream failures so the quota fails closed. If a write is interrupted, reconcile `storage_objects` against R2 and trace metadata before removing any leftover reservation.
