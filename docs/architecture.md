# Architecture

RunGist has one idea at its centre: a coding-agent session becomes a **bundle**, a single canonical JSON document whose steps are chained with SHA-256. Everything else exists to make a bundle safely, store it cheaply, and let a stranger check it without trusting the server.

## The system

```mermaid
flowchart LR
  subgraph machine["Publisher's machine"]
    logs["Agent session log<br/>.jsonl, .json or .md"]
    cli["rungist CLI"]
    tab["Browser import"]
    logs --> cli
    logs --> tab
  end

  subgraph core["@rungist/core (runs in all three places)"]
    parse["Parse"] --> scrub["Scrub"] --> seal["Seal: hash chain"]
  end

  cli --> parse
  tab --> parse

  subgraph edge["Cloudflare Worker"]
    api["Publish API<br/>validate, re-scan, rate limit"]
    d1[("D1<br/>metadata, quota ledger")]
    r2[("R2<br/>bundles, images")]
    pages["Viewer, .json, .md,<br/>card.svg, badge.svg"]
    api --> d1
    api --> r2
    d1 --> pages
    r2 --> pages
  end

  seal -- "sealed bundle only" --> api

  subgraph reader["Anyone with the link"]
    viewer["Viewer recomputes<br/>every hash in the tab"]
    agent["Coding agent<br/>reads .md"]
  end

  pages --> viewer
  pages --> agent
  viewer -. "commit exists? committer time?" .-> gh["api.github.com"]
```

The raw session log never leaves the publisher's machine. Parsing, scrubbing and sealing run in `@rungist/core`, the same code in the CLI, in the browser import, and again in the Worker when it validates what it received.

| Package | Runs | Responsibility |
| --- | --- | --- |
| `packages/core` | Node, browser, Worker | Bundle schema, parsers for Codex, Claude Code, Aider, Gemini CLI and chat-completions logs, redaction, the leak scan, validation, hash chain, Markdown renderer. |
| `packages/cli` | Publisher's terminal | Reads local sessions and Git, attaches diffs, commits and screenshots, publishes, verifies. |
| `packages/web` | Reader's browser | Recipe view, step-by-step replay, in-tab verification, in-tab import, share kit. |
| `packages/worker` | Cloudflare edge | Publish API, storage, the HTML shell with its security headers, share cards and badges. |

## The bundle

A bundle holds the run's title and summary, its sessions (agent, provider, requested model, token usage, repository), its steps, the image and clip assets the steps refer to, a redaction report, and its provenance.

A step is one beat of the story: a prompt, a milestone or a checkpoint. It carries the agent's messages, its tool calls with input and output capped at 4 KB each, and optionally a commit, the files that changed, and a screenshot with a test result.

| Limit | Value |
| --- | --- |
| Bundle size | 1.5 MB |
| Steps | 400 |
| Media per bundle | 24 files: images up to 1 MB (PNG, JPEG or WebP), clips up to 8 MB (MP4) |
| Diff kept per file | 12 KB |
| Session read in the browser | 50 MB |

## The hash chain

```
hash[0] = SHA-256( "000…0" + canonical(step 0) )
hash[i] = SHA-256( hash[i-1] + canonical(step i) )
root    = SHA-256( canonical(whole bundle, including every hash[i]) )
id      = slug(title) + "-" + first 16 hex characters of root
```

**Canonical JSON** is what makes this reproducible across runtimes: object keys sorted, no whitespace, integers only, plain objects and arrays only. Two machines that hold the same bundle produce the same bytes, so they produce the same hashes.

What follows from the construction:

- Changing any step changes its hash and every hash after it.
- Changing anything outside the steps (the title, a session's token counts, the redaction report) changes the root.
- The trace ID contains the root's prefix, so a link names one exact record. The Worker derives the ID from the bundle it receives and never accepts one from the client.
- Images are content-addressed by their own SHA-256 and referenced from steps, so a swapped screenshot no longer matches the hash its step names.

The chain is checked three times: by the publisher's tool when it seals, by the Worker before it stores, and by the viewer in every reader's tab using `crypto.subtle`. The viewer shows the result per step, and a tamper demonstration changes one letter of one step's title to show the chain breaking from that step on.

**What the chain is not.** It is tamper-evidence against a known root, not a signature. It shows that a record has not changed since it was sealed. It cannot show that the session log was genuine before sealing, or who sealed it. Commit checks narrow that gap from the outside: the viewer and the CLI ask GitHub whether each recorded commit exists and whether its committer time matches, which is the only third-party clock in the system. The Worker does not make that call, and commits that could not be looked up are reported as not checked.

## Redaction runs before upload

Scrubbing happens on the publisher's machine, in the CLI or inside the browser tab. A browser import reads the file with the File API, parses and scrubs it in memory, and shows the result. No request is made until the publisher presses publish.

| Rule | What happens |
| --- | --- |
| Private keys, bearer tokens, vendor API tokens (`sk-`, `fw_`, `ghp_`, `xox…` and others), AWS keys, Google keys, JWTs, `SECRET=`-style assignments | Replaced with `[REDACTED]` |
| Email addresses | Replaced with `[REDACTED]` |
| Paths inside the repository | Rewritten relative to the repository root |
| Paths outside the workspace, home-directory paths included | Replaced with `[OUTSIDE_WORKSPACE]` |
| A tool call that names a path outside the workspace | Withheld whole: input replaced with a notice, output dropped |
| Values the publisher lists | Replaced with `[REDACTED]` |

Every replacement is counted per rule and the counts are sealed into the bundle, so a reader sees what was removed and how much. Diffs are scrubbed by the exact-shape rules only (keys, email addresses, publisher values), so the path rules cannot rewrite source code.

One leak scan then reads the finished bundle in three places: the CLI before it seals, the browser import before it offers to publish, and the Worker before it stores. Each refuses a bundle that still holds a credential, an email address, a publisher value or a path outside the workspace, and reports the kind of value and its location, never the value.

**The limits are real.** Pattern-based scrubbing cannot find a credential with no recognizable shape, text inside a screenshot, or a path a shell command assembles at run time. The CLI's `--dry-run --out` exists so the publisher can read the exact bundle before it is public.

## The viewer's security headers

The Worker serves the viewer with:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self'; connect-src 'self' https://api.github.com; font-src 'self';
  base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

A trace is untrusted content written by an agent and published by a stranger, so the page that renders it allows no inline script, no inline style, no third-party origin except GitHub's API, and no framing. Unlisted traces and missing pages carry `X-Robots-Tag: noindex`.

Published images and clips are served with `Content-Security-Policy: default-src 'none'; sandbox`, and an upload is accepted only if its bytes parse as a well-formed PNG, JPEG, WebP or MP4 whose SHA-256 matches the name it was uploaded under. A clip is stored with its frame size and length, must travel with a still poster on the same checkpoint, and is hashed by the viewer like every image when a reader verifies the run.

Share cards and badges are built to live under the same policy. They are SVG drawn by the Worker from stored facts, with every string XML-escaped, no script, no external reference and no embedded font. The share kit previews the same-origin `card.svg` and draws it to a canvas in the tab to produce the PNG.

## Storage

**R2** holds the bytes: `traces/<id>.json` for each canonical bundle and `assets/<sha256>` for each image or clip. Writes are create-only, so a stored bundle is never overwritten.

**D1** holds what the Worker needs without opening a bundle:

| Table | Purpose |
| --- | --- |
| `traces` | One row per trace: ID, root hash, title, summary, per-session facts, step, checkpoint and commit counts, token totals, the featured flag, and the SHA-256 of the management token. Share cards and badges are drawn from this row alone. |
| `trace_assets` | Which images each trace refers to. |
| `storage_objects`, `storage_usage` | A ledger of every R2 object and a running total, kept by triggers. |
| `rate_limits` | Per-minute counters keyed by a salted hash of the caller's address. |
| `boards`, `board_traces` | Proof Boards and the runs on them. A board stores the SHA-256 of its publish key. |

Design choices worth knowing:

- **The quota fails closed.** The Worker reserves bytes in D1 before each R2 write and keeps the reservation if the write's outcome is ambiguous, up to a global ceiling of 5 GB. If a write is interrupted, reconcile `storage_objects` against R2 before removing a leftover reservation.
- **Tokens are stored as hashes.** The management token and a board's publish key are shown once and only their SHA-256 is kept.
- **Publishing is rate limited** to 10 traces and 60 media uploads a minute per network.
- **Deleting a trace** removes its JSON and hides its URL. Content-addressed images stay available, because another trace may refer to the same bytes. A clip is served only through a trace that refers to it, so it goes with the trace.
- **An exact duplicate** returns a conflict and does not mint a second management token.

## Routes

| Route | Returns |
| --- | --- |
| `/t/<id>` | The viewer, with link-preview tags filled from the trace's row. |
| `/t/<id>.json` | The canonical bundle. Its SHA-256 is the root hash. |
| `/t/<id>.md` | The run as Markdown, for coding agents. |
| `/t/<id>#s12`, `/t/<id>?step=12` | The viewer, opened at that step. |
| `/t/<id>/card.svg`, `/t/<id>/badge.svg` | The share card and the README badge. |
| `/b/<slug>/card.svg` | The share card for a Proof Board. |
| `/a/<sha256>` | A published image. |
| `/t/<id>/media/<sha256>` | A clip or image of that trace, with byte ranges (`206`) so a browser can seek. |
| `/b/<slug>` | A Proof Board. |
| `POST /api/traces`, `PUT /api/assets/<sha256>`, `DELETE /api/traces/<id>` | Publish, upload an image or clip, take down. |
| `/install.sh` | The CLI installer. |
