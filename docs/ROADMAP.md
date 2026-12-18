# Roadmap

The platform is built before the first game is polished. Each milestone is one feature in `specs/`, built in the order below. A milestone is reached when its acceptance check has been run for real and passed.

How work is claimed, reviewed and merged is in [AGENTS.md](../AGENTS.md). The principles every plan is checked against are in the [constitution](../.specify/memory/constitution.md).

## Where things stand (2026-12-17)

| Part | State |
|---|---|
| Lanternreach rules (draft 3), bots, simulator | Built and tested: `games/conquest`, `tools/sim` |
| Single-player demo against seven bots | Built: `apps/demo` |
| Specifications, plans, data models, contracts | Written for all eight features |
| Task lists | Written for 001, 002, 003, 004 and 008 |
| Engine contract and match state machine, version 1 | Published: `specs/002-engine-core/contracts` |
| Bun workspaces, shared configuration, server skeleton on Bun and Node | Built: 001 wave 1 |
| CI on Bun and Node (checks, tests on both runtimes) | Built: 001 wave 2 |
| Import boundaries and the Bun lint, enforced in CI | Built: 001 wave 3 |
| Compose stack: Caddy with HTTPS, web, server (Bun or Node image), worker, PostgreSQL, Redis; real health checks; nightly smoke test | Built: 001 wave 4; not yet run on the real server. Not to be put on a public address before 003's sign-in limits exist (T024, T035 and T037 are built). The server image could not start from #33 until #35 and no check on a pull request saw it; the nightly test now also plays as a guest through the stack, and since #37 (001 T059) it also runs on every pull request that changes an image's inputs |
| Versioned migrations: one transaction each, under a lock, checked against the ledger; the one-shot `migrate` service | Built: 001 wave 5 |
| Nightly backups with a checksum and row counts, weekly generations, an encrypted off-server copy through an operator's command, a restore drill, restore by hand, and the backup state on the health endpoint | Built: 001 wave 6 (#29); where off-server copies go waits on FR-027 |
| Engine package: contract types, the frozen random source with its vectors, placements | Built: 002 wave 1 |
| The game's interface as its own package (`games/conquest/ui`) | Built: 008 wave A1 |
| The board on a phone and by keyboard: 44 px tap targets, arrow keys along links, letter shortcuts, a keyboard-only full match, still frames under reduced motion, guilds told apart without colour, the map filling tablet and desktop screens, rule numbers from the match's params | Built: 008 wave A2 (#24); the battle chips' 44 px tap targets on a phone came with wave A3 (#43) |
| The pure match host: clocks, absence and leaving, restart, replay functions | Built: 002 wave 3. Since #34 (T051) it also ends a match that outruns the game's `maxSteps`, and an `abort` for a game fault says which rules function failed |
| Packages for accounts (`packages/platform`, `packages/api-client`, `packages/ui-kit`), the auth and mail libraries pinned and read against the plan; development mail, the accounts configuration, handle rules, the generated avatar, the mailer and its three templates | Built: 003 wave 1 |
| The reference game (`games/refbid`): rules in two variants with teams, two bots, the registry with its first entry, whole matches under the host | Built: 002 wave 2 |
| Property kit (`packages/engine-testkit`): ten properties checked on whole matches under the real host, 31 broken copies of the reference game that each fail their property, a reproduce line for every failure | Built: 002 wave 4 (#32) |
| The generic simulator (`tools/sim/match.ts`): every table of a registered game through the match host under the property kit, one hash per match, the same hash file on Bun and on Node (CI: 100 matches a table on every PR; nightly: 10,000), a reproduce line for every failure; golden replays that hold a version's states, views, decisions, events, outcome, facts and `maxSteps`; the kit on the engine additions of #34, with non-interference also over hidden actions | Built: 002 wave 5 with T052 (#36). The nightly workflow, run by hand on `main` on 2026-12-17 (run 50055231166), passed: 10,000 matches on Bun (6 min 19 s) and on Node (4 min 2 s) with identical hash files, beside the Compose smoke test |
| Lanternreach on the engine contract: the rules core behind the prototype `('conquest-prototype', 1)`, registered for tools only; a lint that reports clock, random and timer calls in a game's rules and in the engine; a guard that the engine imports nothing; `GameEntry.audience` (who an entry is offered to) and an optional `hiddenVariant`; a test that holds the nightly workflow to the registry | Built: 002 wave 6 (#39). The fit note (`specs/002-engine-core/contract-fit-lanternreach.md`) records five gaps: two closed additively, one as wording, two left for 004. The nightly workflow passed on the branch (run 50066622875) and on `main` after the merge (run 50072604162): 10,000 matches of the reference game and 1,000 of the prototype on each runtime, identical hashes |
| The accounts tables (the auth library's four, `profiles`, `handle_holds`) and their migration | Built: 003 wave 2, first part |
| The auth core: the library configured as decided, guest upgrade in place proven, sessions by cookie and by signed token, the origin rule, Redis rate-limit buckets, the SMTP mailer, the typed client | Built: 003 wave 2 (#33). Of the limits only guest creation is connected to its route (wave 3); the sign-in limits follow in wave 4 (T035, T037) |
| Play as a guest: one press on the home page makes a guest with a generated handle, 3 an hour per client address counted before anything is created; the web app shows the identity on the server-rendered page, forwards the client address from the proxy, refuses requests that change something from another origin; `last_seen_at` kept without holding up a request | Built: 003 wave 3 (#35), shown through Caddy, web and server together on both runtimes |
| Accounts with email and password: sign-up that signs nobody in and tells nothing about the address, sign-in with limits per address and per account, the platform's own single-use email links, verification, email change with the current password, password reset and change, sessions listed and ended, every limit failing closed while Redis is down; the pages, with JavaScript off too | Built: 003 wave 4 (#38) |
| Saving a guest's progress in place (same user id, the guest's session replaced by an account's), handles and display names changed under the 30-day rule, public profiles at `/u/<handle>` that render with JavaScript off and are never cached | Built: 003 wave 5 (#47) |
| The match interface against a fake socket: the socket client (reconnect, resend, clock offset, liveness), the match shell, seat bar, clocks, lobby, chat panel and final ranking in `packages/ui-kit`, the reference game's board, the registry's `./ui` entry | Built: 004 wave 5 (#45) |
| A match on the server: routes, single-use tickets, the match gateway, play, clocks and absence; sockets closed when their room or their session ends | Built: 004 wave 6 (#48) |
| What happened in a Tide: the Tide summary, numbered battle labels that never overlap, links from the Recap to the shards, the Tailwind explained, the glossary reviewed | Built: 008 wave A3 (#43) |
| Export and deletion of an account: one JSON file of everything held (10 an hour), deletion from a sign-in less than 5 minutes old that leaves a tombstone, ends every session and closes the match sockets, no session ever made for a tombstone, linking a sign-in method also only from a fresh sign-in; guests expired after 90 days unseen | Built: 003 wave 7 (#50) |
| Everything else (sign-in by Google or Discord, the site's other pages, reconnect and restart, spectators and replay on the server) | Not started: 003 wave 6 is ready; 004 wave 7 is in review (#51) |

## Milestones

| # | Feature | Acceptance check | State |
|---|---|---|---|
| M0 | [001 Foundation](../specs/001-foundation/spec.md): workspaces, CI, import rules, Compose with Caddy, migrations, Bun and Node adapters, backups | `docker compose up` serves healthy HTTPS; CI green on both runtimes; a backup restores | **In progress**: all six waves merged; the acceptance check on the real server (T037, T053, T054) and the follow-ups of wave 7 (T058, T060 to T062) remain: [#1](https://github.com/thechosen8/platform/issues/1), [tasks](../specs/001-foundation/tasks.md) (58) |
| M1 | [002 Engine core](../specs/002-engine-core/spec.md): game contract, match state machine, reference game, bots, simulator | 10,000 simulated matches pass the determinism, round-trip, no-leak and termination tests on Bun and Node | **Reached 2026-12-17**: all six waves merged (#21, #27, #26, #32, #34, #36, #39) and the acceptance check passed on GitHub on both runtimes. Contract version 1 is published; later changes are additive. Six owner questions stay open on [#7](https://github.com/thechosen8/platform/issues/7); [tasks](../specs/002-engine-core/tasks.md) (50, all done) |
| M2 | [003 Accounts and profiles](../specs/003-accounts-profiles/spec.md) | A guest upgrades keeping the same user id; a profile renders with JavaScript off | Tasked; waves 1 to 5 and 7 of 8 merged (schema, auth core and sessions, guest play, email accounts, guest upgrade and profiles, export and deletion; the acceptance check's two behaviours are built and tested in wave 5); wave 6 ready, wave 8 after it: [#8](https://github.com/thechosen8/platform/issues/8), [tasks](../specs/003-accounts-profiles/tasks.md) (73) |
| M3 | [004 Live play](../specs/004-live-play/spec.md): rooms, clocks, reconnect, spectators | 8 browsers finish a match; a reopened tab resumes within 2 s; a server restart mid-match resumes it | Tasked 2026-12-17: protocol version 1, 71 tasks in 10 waves. Waves 1, 2 and 3 merged (#42: the protocol as `@chosen8/protocol` with its JSON Schema documents; #44: the match tables; #41: ids, room codes, the lobby reducer); waves 4 and 5 merged (#46: the room with its persistence, bots and held spectator messages; #45: the match interface against a fake socket); wave 6 merged (#48: a match on the server: routes, tickets, the gateway, play, clocks and absence; sockets end with their room and their session); wave 7 in review (#51, changes requested 2026-12-18); waves 8 and 9 ready: [#40](https://github.com/thechosen8/platform/issues/40), [tasks](../specs/004-live-play/tasks.md) (71) |
| M4 | [005 Competitive play](../specs/005-competitive-play/spec.md): queue, settlement, ratings, history, replays, leaderboards | Crashing and retrying settlement gives exactly one rating event per player; every finished match replays | Needs tasks; after M3 |
| M5 | [006 Social](../specs/006-social/spec.md): friends, blocks, chat, presence, notifications, badges | A block applies everywhere; badge backfill equals live awards | Needs tasks; after M4 |
| M6 | [007 Safety and moderation](../specs/007-safety-moderation/spec.md): rate limits, reports, moderation, botting and collusion signals, account deletion, load | 2,000 sockets and 250 concurrent matches on a 4 vCPU / 8 GB VPS, p99 under 150 ms; 2-hour soak with memory growth under 10% | Needs tasks; after M5 |
| M7 | [008 Lanternreach](../specs/008-lanternreach/spec.md) on the platform: rules package on the engine contract, board, balance, closed beta | Only additive changes to the engine; balance targets met; closed beta | Rules, bots and demo done; waves A1 to A3 and B1 to B3 merged; C1, C2, D, G and T097 ready: [#2](https://github.com/thechosen8/platform/issues/2); the rest after M1 and M3 |
| M8 | [009 Game lab](../specs/009-game-lab/spec.md): a game kit over MCP for community games, a sandboxed automated gate and review, an unrated Game lab with player ratings, promotion to full games | A proposal from the kit passes the sandboxed gate and review and is played in the lab; ten hostile proposals are each stopped with the right reason; no proposal code runs on the servers that host full games | Specified 2026-12-17 (Mihailo's idea, approved the same day). The kit and the gate after M3; the lab and promotion after M6 and M7. Three owner decisions open (below) |

## What can start now

- **004 Live play** ([#40](https://github.com/thechosen8/platform/issues/40)): waves 1 to 6 are merged (#42, #44, #41, #46, #45, #48). Wave 7 (reconnect and restart on the server) is in review (#51). Waves 8 (spectators, replay, the leak inspector and chat on the server) and 9 (the pages, except the parts that need 7 and 8) are free.
- **001 Foundation** ([#1](https://github.com/thechosen8/platform/issues/1)): all six waves are merged (wave 6, backups, in #29). Wave 7, the follow-ups found in review (leaner server image T058, time limits under load T060, retrying only the off-server copy and pruning drill history T061, Windows junctions T062), is free. The run on the real server (T037, T053, T054) waits for the server.
- **008 Lanternreach, three tracks** ([#2](https://github.com/thechosen8/platform/issues/2)):
  - the game's interface: the package `games/conquest/ui` (wave A1) and the phone and keyboard board (wave A2) are merged; the Tide summary (wave A3, by recklessfx0) is merged (#43); the sound layer and opening theme (wave G, synthesised in the browser, on after the first click with a mute control always shown; Mihailo's decision of 2026-12-17 on [#17](https://github.com/thechosen8/platform/issues/17)) is a required wave and is free, as is the game's component for the platform (wave C2);
  - match length and look (Mihailo's decisions of 2026-12-18, after a player found the demo's match short and its look casual): a long-match preset beside the standard 16 Tides, tuned with 10,000 matches before it is offered (wave H; T093 is the lead's), and a strategy look after an art direction Mihailo approves (wave I, before the beta);
  - on the platform: the move of the game packages to the platform tooling with the property kit at 10,000 matches (wave C1) and the seat-filling bots' tasks (wave D) are free since M1 was reached;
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

- **002 Engine core** is complete (milestone M1, 2026-12-17). The engine contract and the pure match state machine are the lead's; version 1 of both is published in `specs/002-engine-core/contracts/`, and later changes are additive. Built on it: the engine package, the match host, the reference game, the property kit, the simulator with golden replays, and Lanternreach's rules as a prototype on the contract. Both registered games are for tools, so no game is offered to players yet; 008 registers the finished game.
- **003 Accounts and profiles** ([#8](https://github.com/thechosen8/platform/issues/8)) is tasked. Waves 1 to 5 and 7 are merged (packages and mail, the schema with the auth core and sessions, guest play, email accounts in #38, saving a guest's progress and public profiles in #47, export, deletion and guest expiry in #50). Wave 6 (Google and Discord) is ready; wave 8 follows it. The installed auth library changed how several tasks are built; `specs/003-accounts-profiles/research.md` ("Decisions from the install-time answers") says how.
- **004 Live play** ([#40](https://github.com/thechosen8/platform/issues/40)) is tasked. Its first three waves need nothing else: the protocol in code (merged, #42), the match tables (merged, #44), and the pure parts (ids, room codes, the lobby; merged, #41). The match payloads are the host's own messages, and every client connects with a single-use ticket.
- **005 to 007** get their task lists and issues when their turn comes.
- **008's platform parts.** The rules already run on the engine contract as a prototype (002 wave 6). With M1 reached, the game packages' move to the platform tooling, the property kit at 10,000 matches and the bot tasks can start (waves C1 and D on [#2](https://github.com/thechosen8/platform/issues/2)); the board as a platform game waits for M3, and the finished entry for players waits for publication.
- **009 Game lab** is specified (2026-12-17). Its plan and task list come after M3: first the game kit and the sandboxed gate, then, after M6 and M7, the lab and promotion. Its three owner decisions are below.

## Decisions waiting for the owner

| Where | Question | Default until decided |
|---|---|---|
| 001 FR-027 | Where off-server backup copies go | None: blocks only the backup story |
| 003 FR-030 | Minimum age for an account | At least 16 |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Do handles that differ only by look-alike characters (`Alice` and `AIice`, `adm1n` and `admin`) count as the same | Not folded. Recommended: fold a small fixed set, before the first accounts exist |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Does the notice to the old address on an email change show the new address in full | In full. Recommended: masked |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | A guest saving progress with an address that already has an account is told so, though sign-up must not reveal it (FR-010) | Told, with attempts limited (5 a minute, and from PR #47 20 refusals an hour per client address). Other option: the upgrade completes only after the link mailed to the address is confirmed, answering the same for every address, so nothing is revealed but saving takes a step more. Recommended: keep it as built |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Five wrong passwords a minute lock sign-in to an account for everyone (FR-011), so one person can keep another from signing in | As specified. Recommended: 5 a minute for each account from each address, 20 a minute for the account in all |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | While Redis is down, guest creation, sign-in, saving progress and resending mail are refused, because their limits cannot be counted | Refused. Recommended: keep it so |
| 003 Story 2, [#8](https://github.com/thechosen8/platform/issues/8) | A new account is signed in at once (scenario 1), which would tell a new address from a registered one (FR-010) | Nobody is signed in by a sign-up; the person signs in after the link in the mail. Recommended: keep it so |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Does a sign-up with a registered address mail its owner a notice | Yes, at most one an hour per address. Recommended: keep it so |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Limits on sign-up and reset requests | Sign-up 5 an hour per client address; reset requests 5 an hour per client address and 3 per account. Recommended: these numbers |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Does changing the password sign the other devices out | Always. Recommended: keep it so |
| 003, [#8](https://github.com/thechosen8/platform/issues/8) | Does changing the email address ask for the current password | Yes. Recommended: keep it so |
| 004 Story 7, [#40](https://github.com/thechosen8/platform/issues/40) | Free-text chat in private rooms before moderation exists | Quick phrases only. Recommended: keep it so |
| 004, [#40](https://github.com/thechosen8/platform/issues/40) | Does the live site offer the reference game (a test fixture) between M3 and Lanternreach's publication | No: a server setting admits it only in development and tests. Recommended: keep it so |
| 002, [#39](https://github.com/thechosen8/platform/pull/39) | Both registered games (the reference game and the Lanternreach prototype) are marked for tools, so no game is offered to players until 008 registers the finished one | Built so (the lead's call) |
| 005 FR-031 | Leaderboard order: shown rating, or a cautious estimate | Cautious estimate |
| 007 FR-028 | Which privacy laws the operator must follow | None: blocks the privacy policy |
| 008 | The names Lanternreach and CHOSEN8 need a trademark check before public launch | Working titles |
| 008 | A casual mode with the Tailwind and the double final Bell switched on | Not offered |
| 008 FR-027, [#2](https://github.com/thechosen8/platform/issues/2) | How to judge that early play matters: with evened bots the Bell 2 rank correlation is 0.11 against a floor of 0.2; in a field of mixed strength it is 0.80 | Bots stay evened, no rule change, the acceptance task stays open. Recommended: apply the Bell 2 floor to the mixed-strength field and the Bell 4 band to equal bots |
| 009, [spec](../specs/009-game-lab/spec.md) | Publish the engine contract, the game kit and the reference game so outsiders can build games | Not published. Recommended: publish them as a separate public package under a permissive licence; keep the platform private |
| 009 | Contributor terms: who owns a submitted game, credit, any revenue share (needs legal advice before the lab opens) | None. Recommended: contributors grant a perpetual licence, keep authorship and are credited; revenue share decided before the lab opens |
| 009 | Who may submit games to the lab | Recommended: verified accounts older than 30 days with no moderation action in 90 days, at most 3 submissions a month |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | Leavers in the same step share a place | They share it |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A match cancelled by an operator or stopped by a game error mid-match ends without a result | No result, no rating change |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A connected player who never answers is forfeited after some limit | Never forfeited; the stand-in plays on |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | A returning player takes the seat back in the open decision | From the next decision |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | With teams, a leaver whose teammate plays on keeps the team's place | Keeps it |
| 002 host, [#7](https://github.com/thechosen8/platform/issues/7) | When a player's time runs out: the stand-in bot plays that decision, or the game's default move (in Lanternreach, nothing that Tide) | The stand-in plays it |

## Not planned yet

Native mobile clients (the web client is installable first; the protocol is kept client-neutral so a native client can be written later), further games, fog of war, pacts, variant maps and teams of two.
