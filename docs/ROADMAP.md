# Roadmap

The platform is built before the first game is polished. Each milestone is one feature in `specs/`, built in the order below. A milestone is reached when its acceptance check has been run for real and passed.

How work is claimed, reviewed and merged is in [AGENTS.md](../AGENTS.md). The principles every plan is checked against are in the [constitution](../.specify/memory/constitution.md).

## Where things stand (2026-12-17)

| Part | State |
|---|---|
| Lanternreach rules (draft 3), bots, simulator | Built and tested: `games/conquest`, `tools/sim` |
| Single-player demo against seven bots | Built: `apps/demo` |
| Specifications, plans, data models, contracts | Written for all eight features |
| Task lists | Written for 001, 002 and 008 |
| Everything else (engine, server, web, database, containers, CI) | Not started |

## Milestones

| # | Feature | Acceptance check | State |
|---|---|---|---|
| M0 | [001 Foundation](../specs/001-foundation/spec.md): workspaces, CI, import rules, Compose with Caddy, migrations, Bun and Node adapters, backups | `docker compose up` serves healthy HTTPS; CI green on both runtimes; a backup restores | **Ready to start** ([tasks](../specs/001-foundation/tasks.md), 56) |
| M1 | [002 Engine core](../specs/002-engine-core/spec.md): game contract, match state machine, reference game, bots, simulator | 10,000 simulated matches pass the determinism, round-trip, no-leak and termination tests on Bun and Node | Waits for the lead (see below); [tasks](../specs/002-engine-core/tasks.md), 47 |
| M2 | [003 Accounts and profiles](../specs/003-accounts-profiles/spec.md) | A guest upgrades keeping the same user id; a profile renders with JavaScript off | Needs tasks; after M0 |
| M3 | [004 Live play](../specs/004-live-play/spec.md): rooms, clocks, reconnect, spectators | 8 browsers finish a match; a reopened tab resumes within 2 s; a server restart mid-match resumes it | Needs tasks; after M1 and M2 |
| M4 | [005 Competitive play](../specs/005-competitive-play/spec.md): queue, settlement, ratings, history, replays, leaderboards | Crashing and retrying settlement gives exactly one rating event per player; every finished match replays | Needs tasks; after M3 |
| M5 | [006 Social](../specs/006-social/spec.md): friends, blocks, chat, presence, notifications, badges | A block applies everywhere; badge backfill equals live awards | Needs tasks; after M4 |
| M6 | [007 Safety and moderation](../specs/007-safety-moderation/spec.md): rate limits, reports, moderation, botting and collusion signals, account deletion, load | 2,000 sockets and 250 concurrent matches on a 4 vCPU / 8 GB VPS, p99 under 150 ms; 2-hour soak with memory growth under 10% | Needs tasks; after M5 |
| M7 | [008 Lanternreach](../specs/008-lanternreach/spec.md) on the platform: rules package on the engine contract, board, balance, closed beta | Only additive changes to the engine; balance targets met; closed beta | Rules, bots and demo done (15 of 86 tasks); the rest after M1 and M3 |

## What can start now

- **001 Foundation, all of it.** Nothing blocks it. Phases 1 and 2 (setup and shared prerequisites) come first; after them the five user stories are largely independent of each other.
- **008 Lanternreach, the tuning work that needs only simulation** (T041, T042, T047, and the simulation parts of T075-T079 and T082): it uses the existing rules, bots and simulator. Parts that need beta players wait for the beta. Every rule change needs simulation evidence in `games/conquest/RULES.md`, and the lead keeps that file.

## What waits

- **002 Engine core.** The lead writes the engine contract (`GameDefinition` and its types) and the pure match state machine itself; the draft in `specs/002-engine-core/contracts/` is version 0. The reference game, tests, bots and tooling around them are open to others once the contract is merged. Do not build against the draft.
- **003 to 007** get their task lists when their turn comes. 003 can be tasked as soon as M0 is under way.
- **008's platform parts** (porting the rules to the engine contract, the board as a platform game) wait for M1 and M3.

## Decisions waiting for the owner

| Where | Question | Default until decided |
|---|---|---|
| 001 FR-027 | Where off-server backup copies go | None: blocks only the backup story |
| 003 FR-030 | Minimum age for an account | At least 16 |
| 004 Story 7 | Free-text chat in private rooms before moderation exists | Quick phrases only |
| 005 FR-031 | Leaderboard order: shown rating, or a cautious estimate | Cautious estimate |
| 007 FR-028 | Which privacy laws the operator must follow | None: blocks the privacy policy |
| 008 | The names Lanternreach and CHOSEN8 need a trademark check before public launch | Working titles |
| 008 | A casual mode with the Tailwind and the double final Bell switched on | Not offered |

## Not planned yet

Native mobile clients (the web client is installable first; the protocol is kept client-neutral so a native client can be written later), further games, fog of war, pacts, variant maps and teams of two.
