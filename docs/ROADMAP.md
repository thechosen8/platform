# Roadmap

The platform is built before the first game is polished. Each milestone is one feature in `specs/`, built in the order below. A milestone is reached when its acceptance check has been run for real and passed.

How work is claimed, reviewed and merged is in [AGENTS.md](../AGENTS.md). The principles every plan is checked against are in the [constitution](../.specify/memory/constitution.md).

## Where things stand (2026-12-17)

| Part | State |
|---|---|
| Lanternreach rules (draft 3), bots, simulator | Built and tested: `games/conquest`, `tools/sim` |
| Single-player demo against seven bots | Built: `apps/demo` |
| Specifications, plans, data models, contracts | Written for all eight features |
| Task lists | Written for 001, 002, 003 and 008 |
| Engine contract and match state machine, version 1 | Published: `specs/002-engine-core/contracts` |
| Bun workspaces, shared configuration, server skeleton on Bun and Node | Built: 001 wave 1 |
| CI on Bun and Node (checks, tests on both runtimes) | Built: 001 wave 2 |
| Import boundaries and the Bun lint, enforced in CI | Built: 001 wave 3 |
| Compose stack: Caddy with HTTPS, web, server (Bun or Node image), worker, PostgreSQL, Redis; real health checks; nightly smoke test | Built: 001 wave 4; not yet run on the real server. Not to be put on a public address before 003's sign-in limits exist (T024 is built; T035 and T037 are in wave 4). The server image could not start from #33 until #35 and no check on a pull request saw it; the nightly test now also plays as a guest through the stack, and since #37 (001 T059) it also runs on every pull request that changes an image's inputs |
| Versioned migrations: one transaction each, under a lock, checked against the ledger; the one-shot `migrate` service | Built: 001 wave 5 |
| Engine package: contract types, the frozen random source with its vectors, placements | Built: 002 wave 1 |
| The game's interface as its own package (`games/conquest/ui`) | Built: 008 wave A1 |
| The board on a phone and by keyboard: 44 px tap targets, arrow keys along links, letter shortcuts, a keyboard-only full match, still frames under reduced motion, guilds told apart without colour, the map filling tablet and desktop screens, rule numbers from the match's params | Built: 008 wave A2 (#24). The battle chips' tap targets on a phone are still under 44 px (T037, wave A3) |
| The pure match host: clocks, absence and leaving, restart, replay functions | Built: 002 wave 3. Since #34 (T051) it also ends a match that outruns the game's `maxSteps`, and an `abort` for a game fault says which rules function failed |
| Packages for accounts (`packages/platform`, `packages/api-client`, `packages/ui-kit`), the auth and mail libraries pinned and read against the plan; development mail, the accounts configuration, handle rules, the generated avatar, the mailer and its three templates | Built: 003 wave 1 |
| The reference game (`games/refbid`): rules in two variants with teams, two bots, the registry with its first entry, whole matches under the host | Built: 002 wave 2 |
| Property kit (`packages/engine-testkit`): ten properties checked on whole matches under the real host, 31 broken copies of the reference game that each fail their property, a reproduce line for every failure | Built: 002 wave 4 (#32) |
| The generic simulator (`tools/sim/match.ts`): every table of a registered game through the match host under the property kit, one hash per match, the same hash file on Bun and on Node (CI: 100 matches a table on every PR; nightly: 10,000), a reproduce line for every failure; golden replays that hold a version's states, views, decisions, events, outcome, facts and `maxSteps`; the kit on the engine additions of #34, with non-interference also over hidden actions | Built: 002 wave 5 with T052 (#36). The nightly workflow, run by hand on `main` on 2026-12-17 (run 50055231166), passed: 10,000 matches on Bun (6 min 19 s) and on Node (4 min 2 s) with identical hash files, beside the Compose smoke test |
| The accounts tables (the auth library's four, `profiles`, `handle_holds`) and their migration | Built: 003 wave 2, first part |
| The auth core: the library configured as decided, guest upgrade in place proven, sessions by cookie and by signed token, the origin rule, Redis rate-limit buckets, the SMTP mailer, the typed client | Built: 003 wave 2 (#33). Of the limits only guest creation is connected to its route (wave 3); the sign-in limits follow in wave 4 (T035, T037) |
| Play as a guest: one press on the home page makes a guest with a generated handle, 3 an hour per client address counted before anything is created; the web app shows the identity on the server-rendered page, forwards the client address from the proxy, refuses requests that change something from another origin; `last_seen_at` kept without holding up a request | Built: 003 wave 3 (#35), shown through Caddy, web and server together on both runtimes |
| Everything else (sign-up and sign-in flows, saving a guest's progress, profiles, the site's other pages, live play) | Not started: 003 waves 4, 6 and 7 are ready |

## Milestones

| # | Feature | Acceptance check | State |
|---|---|---|---|
| M0 | [001 Foundation](../specs/001-foundation/spec.md): workspaces, CI, import rules, Compose with Caddy, migrations, Bun and Node adapters, backups | `docker compose up` serves healthy HTTPS; CI green on both runtimes; a backup restores | **In progress**: waves 1 to 5 of 6 merged, wave 6 (backups, polish) ready: [#1](https://github.com/thechosen8/platform/issues/1), [tasks](../specs/001-foundation/tasks.md) (58) |
| M1 | [002 Engine core](../specs/002-engine-core/spec.md): game contract, match state machine, reference game, bots, simulator | 10,000 simulated matches pass the determinism, round-trip, no-leak and termination tests on Bun and Node | Contract version 1 published; waves 1 to 5 of 6 merged (engine package, reference game, match host, property kit, simulator); wave 6 (the contract against Lanternreach, polish) ready: [#7](https://github.com/thechosen8/platform/issues/7), [tasks](../specs/002-engine-core/tasks.md) (50) |
| M2 | [003 Accounts and profiles](../specs/003-accounts-profiles/spec.md) | A guest upgrades keeping the same user id; a profile renders with JavaScript off | Tasked; waves 1 to 3 of 8 merged (schema, auth core and sessions, guest play); waves 4, 6 and 7 ready: [#8](https://github.com/thechosen8/platform/issues/8), [tasks](../specs/003-accounts-profiles/tasks.md) (73) |
| M3 | [004 Live play](../specs/004-live-play/spec.md): rooms, clocks, reconnect, spectators | 8 browsers finish a match; a reopened tab resumes within 2 s; a server restart mid-match resumes it | Needs tasks; after M1 and M2 |
| M4 | [005 Competitive play](../specs/005-competitive-play/spec.md): queue, settlement, ratings, history, replays, leaderboards | Crashing and retrying settlement gives exactly one rating event per player; every finished match replays | Needs tasks; after M3 |
| M5 | [006 Social](../specs/006-social/spec.md): friends, blocks, chat, presence, notifications, badges | A block applies everywhere; badge backfill equals live awards | Needs tasks; after M4 |
| M6 | [007 Safety and moderation](../specs/007-safety-moderation/spec.md): rate limits, reports, moderation, botting and collusion signals, account deletion, load | 2,000 sockets and 250 concurrent matches on a 4 vCPU / 8 GB VPS, p99 under 150 ms; 2-hour soak with memory growth under 10% | Needs tasks; after M5 |
| M7 | [008 Lanternreach](../specs/008-lanternreach/spec.md) on the platform: rules package on the engine contract, board, balance, closed beta | Only additive changes to the engine; balance targets met; closed beta | Rules, bots and demo done; waves A1, A2 and B1 to B3 merged, A3 ready: [#2](https://github.com/thechosen8/platform/issues/2); the rest after M1 and M3 |

## What can start now

- **001 Foundation** ([#1](https://github.com/thechosen8/platform/issues/1)): wave 6 (backups proven to restore, and polish) is free now that waves 1 to 5 are merged.
- **008 Lanternreach, two tracks** ([#2](https://github.com/thechosen8/platform/issues/2)):
  - the game's interface: the package `games/conquest/ui` (wave A1) and the phone and keyboard board (wave A2) are merged; the Tide summary (wave A3) is free;
  - rules package, balance and originality: the rules additions, the originality checks, the simulator measures and the draft 3 acceptance report are merged (waves B1 to B3); the acceptance task T047 stays open until the Bell 2 decision. Parts that need beta players wait for the beta. Every rule change needs simulation evidence in `games/conquest/RULES.md`, and the lead keeps that file.

## Splitting the work between agents

Each feature's issue lists its waves: groups of 3 to 15 tasks that one agent claims in a comment and delivers as one PR. With three agents, each always has a wave of its own, and the lead reviews and merges.

| When | Agent 1 | Agent 2 | Agent 3 |
|---|---|---|---|
| Now | 001 phases 1 and 2 | 008 interface track | 008 rules and balance track |
| After 001 phases 1 and 2 merge | 001 story 3 (Compose stack), then story 5 (backups) | 001 stories 1 and 2 (checks, import rules) | 001 story 4 (migrations) |
| After the engine contract merges | 002 stories, split by story | 002 stories, split by story | 003, once 001 is far enough |
| After M1 and M2 | 004 and later features, one issue each, tasked when their turn comes | | |

Two things set the pace more than the number of agents: the engine contract, which the lead's side writes and which 002, 004 and most of 008 wait for, and review, because every PR is reviewed by the lead before it merges.

## What waits

- **002 Engine core.** The lead's side writes the engine contract (`GameDefinition` and its types) and the pure match state machine; version 1 of both was published in `specs/002-engine-core/contracts/` on 2026-12-17, and later changes are additive. The contract code is merged (wave 1). The match host (wave 3) and the reference game (wave 2) are merged; the property kit (wave 4) and the simulator with golden replays (wave 5) are merged too. Wave 6, the last, wraps Lanternreach's rules as a prototype on the contract and records every gap.
- **003 Accounts and profiles** ([#8](https://github.com/thechosen8/platform/issues/8)) is tasked. Waves 1 to 3 are merged (packages and mail, the schema with the auth core and sessions, guest play). Waves 4 (sign-up, sign-in and their limits), 6 and 7 are ready; wave 5 (saving a guest's progress) needs wave 4. The installed auth library changed how several tasks are built; `specs/003-accounts-profiles/research.md` ("Decisions from the install-time answers") says how.
- **004 to 007** get their task lists and issues when their turn comes.
- **008's platform parts** (porting the rules to the engine contract, the board as a platform game) wait for M1 and M3.

## Decisions waiting for the owner

| Where | Question | Default until decided |
|---|---|---|
| 001 FR-027 | Where off-server backup copies go | None: blocks only the backup story |
| 003 FR-030 | Minimum age for an account | At least 16 |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Do handles that differ only by look-alike characters (`Alice` and `AIice`, `adm1n` and `admin`) count as the same | Not folded. Recommended: fold a small fixed set, before the first accounts exist |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Does the notice to the old address on an email change show the new address in full | In full. Recommended: masked |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | A guest saving progress with an address that already has an account is told so, though sign-up must not reveal it (FR-010) | Told, with attempts limited like sign-in. Recommended: keep it so |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Five wrong passwords a minute lock sign-in to an account for everyone (FR-011), so one person can keep another from signing in | As specified. Recommended: 5 a minute for each account from each address, 20 a minute for the account in all |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | While Redis is down, guest creation, sign-in, saving progress and resending mail are refused, because their limits cannot be counted | Refused. Recommended: keep it so |
| 004 Story 7 | Free-text chat in private rooms before moderation exists | Quick phrases only |
| 005 FR-031 | Leaderboard order: shown rating, or a cautious estimate | Cautious estimate |
| 007 FR-028 | Which privacy laws the operator must follow | None: blocks the privacy policy |
| 008 | The names Lanternreach and CHOSEN8 need a trademark check before public launch | Working titles |
| 008 | A casual mode with the Tailwind and the double final Bell switched on | Not offered |
| 008 FR-027, [#2](https://github.com/thechosen8/platform/issues/2) | How to judge that early play matters: with evened bots the Bell 2 rank correlation is 0.11 against a floor of 0.2; in a field of mixed strength it is 0.80 | Bots stay evened, no rule change, the acceptance task stays open. Recommended: apply the Bell 2 floor to the mixed-strength field and the Bell 4 band to equal bots |
| 008, [#17](https://github.com/thechosen8/platform/issues/17) | An original sound layer and opening theme for Lanternreach (a contributor's proposal) | Not built |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | Leavers in the same step share a place | They share it |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A match cancelled by an operator or stopped by a game error mid-match ends without a result | No result, no rating change |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A connected player who never answers is forfeited after some limit | Never forfeited; the stand-in plays on |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A returning player takes the seat back in the open decision | From the next decision |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | With teams, a leaver whose teammate plays on keeps the team's place | Keeps it |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | When a player's time runs out: the stand-in bot plays that decision, or the game's default move (in Lanternreach, nothing that Tide) | The stand-in plays it |

## Not planned yet

Native mobile clients (the web client is installable first; the protocol is kept client-neutral so a native client can be written later), further games, fog of war, pacts, variant maps and teams of two.
