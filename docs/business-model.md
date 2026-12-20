# Business model

## The bet

People care more about how something was built than about the finished thing. A demo gets a like. The prompts, the wrong turns and the fix get read to the end, argued over and copied. Today that material is locked in a session log that is too large, too private and too easy to fake to share.

HowICooked makes the "how" a link. The free product is built to travel. The paid product is what a team needs once those links start to matter: privacy, enforcement and retention.

## Who pays, and for what

| | Free | Team | Enterprise |
| --- | --- | --- | --- |
| **Buyer** | An individual builder | An engineering lead with agents writing pull requests | A security or compliance owner |
| **Job** | Show how I built this | Know what an agent did before we merge it | Keep a record we can produce later |
| Public and unlisted traces | ✓ | ✓ | ✓ |
| In-browser verification, share card, badge, agent link | ✓ | ✓ | ✓ |
| Public Proof Boards | ✓ | ✓ | ✓ |
| PR receipt comment | ✓ | ✓ | ✓ |
| **Private Proof Boards** with sign-in | | ✓ | ✓ |
| **PR verification gate**: a required check that fails without a verified run covering the pull request's commits | | ✓ | ✓ |
| Organization-wide redaction rules | | ✓ | ✓ |
| **Retention policy, legal hold and audit export** | | | ✓ |
| Single sign-on, self-hosted storage | | | ✓ |
| **Planned price** | $0 | $20 per seat per month | Annual contract |

### What exists today

Everything in the Free column is built and running: publish from the CLI or the browser, the recipe view and replay, verification in the reader's browser, share cards and badges, public Proof Boards with JSON and CSV export, and the PR receipt with its GitHub Action.

The Action already has the seed of the gate: set `RUNGIST_REQUIRED` to `'true'` and a pull request without a HowICooked link fails.

### What is planned

Private boards, the hosted PR gate, organization redaction rules, retention controls and single sign-on are **not built**. Prices are our starting hypothesis and have not been tested with a paying customer.

## Why a team pays

**The reviewer's problem.** An agent opens a pull request with forty changed files. The diff shows what changed. It does not show what the agent was asked, which checks it ran, which failed first, or what it read on the way. A reviewer either trusts it or redoes the work. A HowICooked receipt puts the prompt, the tool calls and the recorded commits next to the diff, and the gate makes that the default instead of a favour.

**The compliance problem.** Once agents write production code, "who wrote this and what were they told to do" becomes a question an auditor asks. The session log that answers it sits on a laptop and is deleted on a schedule nobody chose. Retained, scrubbed, tamper-evident runs tied to commits are that answer.

**Why these are paid.** Privacy, enforcement and retention cost us real infrastructure, and each one is worth more the larger the team. None of them is needed to share a single build, so charging for them does not slow the free loop down.

## The free loop

The free product is the distribution.

```mermaid
flowchart LR
  a["A builder ships something"] --> b["Publishes the run<br/>(free, one command)"]
  b --> c["Shares the card, the post<br/>or a README badge"]
  c --> d["Readers open the link<br/>and read how it was built"]
  d --> e["Some of them copy the prompt<br/>or hand the .md link to their agent"]
  e --> f["They build something<br/>and publish their own run"]
  f --> c
  d --> g["One of them leads a team<br/>with agents writing pull requests"]
  g --> h["Team plan"]
```

Each part of the product does one job in that loop:

- **The recipe view** is why a reader stays. It leads with the prompt and the product, and keeps raw tool calls one click away.
- **The share card and the post** are why a link gets posted. They carry the run's real numbers and nothing else.
- **The README badge** is the durable placement. It sits on a repository's front page for as long as the project lives and links back to the run.
- **The agent link** is why a run gets reused. `/t/<id>.md` gives another coding agent the whole run as context.
- **The seal** is why any of it is believed. A reader recomputes the chain in their own browser instead of taking our word.
- **Proof Boards** are how a group arrives at once: a hackathon, a cohort or a team gets one page for every run, and every participant becomes a publisher.

## Costs

A trace contains up to 1.5 MB of JSON and up to 24 media files. Each image can be up to 1 MiB and each MP4 clip up to 8 MiB. We store identical files once and serve them from the edge. Verification runs in the reader's browser. Storage and delivery drive costs, especially for video. HowICooked runs no model inference.

## What we would need to be wrong about

- **That people will publish their prompts.** Some will not. `--public-prompt` lets a publisher replace the recorded prompts with one they are willing to share, and the page marks it as edited so the reader is not misled.
- **That scrubbing is trusted enough.** One leaked key would cost more than any feature earns. This is why scrubbing runs before upload, the bundle can be read before it is public, the Worker re-scans what it receives, and the limits are stated plainly in the README.
- **That reviewers want this in the pull request.** The receipt comment is the cheapest test: it is free, needs no secrets, and shows whether reviewers click through.
