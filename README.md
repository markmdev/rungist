# RunGist

RunGist turns Codex (including Fireworks Nexus Auto) and Claude Code sessions into verifiable, Git-anchored timelines. It ships a shared bundle format, a CLI, a Worker API, and a web viewer that replays a run step by step and re-checks its SHA-256 chain in the browser.

**Live:** [rungist.markmorgan-dev.workers.dev](https://rungist.markmorgan-dev.workers.dev)

Install the CLI with Git and Node.js 22+:

```sh
curl -fsSL https://rungist.markmorgan-dev.workers.dev/install.sh | sh
```

## Who it’s for

- **Engineering teams reviewing agent-authored PRs:** Inspect the prompts, tool waterfall, and Git-anchored diffs before merging. Copy the playbook to rerun the checks or repeat the work.
- **Contractors and agencies handing off work:** Give clients a tamper-evident build receipt instead of a raw transcript. RunGist scrubs known `.env` values and personal email addresses and withholds calls that name outside-workspace paths. Review the bundle before sharing it.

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

## Packages

- `packages/core`: schema, parsers, workspace redaction, validation, provenance and Markdown.
- `packages/cli`: checkpoint, publish, backfill, verify and delete commands.
- `packages/worker`: Cloudflare Worker with D1 metadata and R2 storage.
- `packages/web`: the viewer (React + Vite). `npm run build` writes it into `packages/worker/public`, which the Worker serves.

## Viewer

`/` opens the first featured trace; `/t/<trace-id>` opens any published one. The viewer recomputes every step hash and the root hash with `crypto.subtle`, and can ask GitHub directly whether each recorded commit exists with the same committer time (GitHub allows 60 anonymous lookups an hour per network; commits it could not look up are reported as not checked).

`Import .jsonl` parses and scrubs a session of up to 50 MB inside the tab, shows the exact redaction counts, and publishes only when you press `Publish unlisted link`. A browser import has no repository, so it carries no git diffs or commits; publish with the CLI from the repo to attach them. The management token is shown once and kept in that tab's session storage.

For UI work, run the Worker with `npx wrangler dev --ip 127.0.0.1` in `packages/worker` and `npm run dev --workspace @rungist/web`; set `RUNGIST_DEV_WORKER` if the Worker is not on `http://127.0.0.1:8787`.

## Worker operations

`packages/worker/public` is build output and is not committed, so run `npm run build` from the repository root first. Then, from `packages/worker`, apply the D1 migration to the configured database and deploy:

```sh
npx wrangler d1 migrations apply rungist --remote
npx wrangler deploy
```

Use a dedicated, initially empty R2 bucket for the storage ledger to be accurate. Set `ADMIN_TOKEN` to enable curated publication and administrative deletion, and `IP_HASH_SALT` to key the stored rate-limit identifiers. Both are optional Worker secrets. Exact duplicate traces return a conflict rather than minting another management token.

Deleting a trace removes its JSON and hides its trace URL; shared content-addressed images remain accessible. D1 reserves storage before each R2 write and keeps the reservation on ambiguous upstream failures so the quota fails closed. If a write is interrupted, reconcile `storage_objects` against R2 and trace metadata before removing any leftover reservation.
