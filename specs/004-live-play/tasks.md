---

description: "Task list for 004-live-play"
---

# Tasks: Live Play (match connection, private rooms, bots, clocks, reconnect, spectators)

**Input**: Design documents from `/specs/004-live-play/`

**Prerequisites**: plan.md, spec.md, research.md (R1-R20), data-model.md, contracts/realtime-protocol.md (version 1), quickstart.md. Features 001, 002 and 003 as listed under "Cross-feature dependencies" below.

**Tests**: Included. The constitution (principle IV) requires tests, and AGENTS.md requires a negative test for every trust boundary: what a seat must not see, what a spectator must not see, what a client must not be able to send.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested on its own. The waves in which they are built cut across the stories and are listed under "Waves"; the feature's issue says which wave is ready and who holds it.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US7)
- **⚑ Ask first**: the task changes a file listed under "Ask first" in AGENTS.md (lockfile or workspaces, a migration or the shared schema, the protocol schemas, a spec's `contracts/`). Ask on the feature's issue first, and land these tasks in their own PR so the lead reviews them alone
- Paths are relative to the repository root, following plan.md

## Cross-feature dependencies

| 004 needs | From | Needed by |
|---|---|---|
| Workspaces, shared TypeScript config, Vitest with two workers, the boundary check, the runtime adapter with `upgradeWebSocket`, `env.ts`, the Compose stack, migrations | 001 (merged) | Every task |
| The match host (`startHost`, `reduceHost`, `resumeHost`, `hostSync`), `checkConfig`, the registry with `offeredGames()`, the reference game with its two bots, the property kit's driver as a model for a shell | 002 (complete) | T009 onward |
| The session by cookie or bearer token (`resolveSession`), guests, profiles with handles, the origin rule, the Redis rate limiter, the web app's layout and identity | 003 waves 1 to 3 (merged) | T017 onward |
| The deletion hook `onUserDeleted` | 003 T066 (wave 7) | T071 only |
| The page-flow test setup of the web app (`bun run test:e2e`) | 003 wave 3 (merged) | Every Playwright task |

- **Nothing here waits for 003's remaining waves** except T071 (research R20).
- **Shared with 008**: `packages/ui-kit/src/match/` and the registry's `./ui` entry point are created here; 008's T024 and T025 mount Lanternreach through them.
- **Later features**: 005 adds `rated`, pools, settlement of the stored `result` and `ratingDeltas` in `match.end`; 006 adds the home socket and stored chat; 007 adds the load test.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: The new package and the small pure helpers everything else imports.

- [x] T001 ⚑ Ask first. Create the workspace `packages/protocol` (`package.json` named `@chosen8/protocol` with `zod` as its only dependency, `tsconfig.json`, `src/index.ts`, the `test` and `test:bun` scripts of the other packages) and add it to `bun.lock`; add it to the import rules in `.dependency-cruiser.cjs` so that it imports nothing of the repository (a client in another language is generated from it)
- [x] T002 [P] ULID for match ids (research R16) in `packages/platform/src/ids.ts`, with tests in `packages/platform/test/ids.test.ts`: 26 characters of the Crockford alphabet, sortable by time, 1,000 made in one millisecond all different, randomness from the runtime's cryptographic source and never `Math.random`
- [x] T003 [P] Room codes (research R12; data-model.md `matches.room_code`) in `packages/platform/src/room-codes.ts`: the 31-character alphabet, `makeRoomCode(randomBytes)`, `normaliseRoomCode(text)` (upper case, spaces and hyphens dropped, look-alikes not mapped: an unknown character is no code), with tests in `packages/platform/test/room-codes.test.ts`
- [x] T004 Server settings `ROOM_TOOL_GAMES` (off unless `1`) and `NODE_ID` (default `a`; lower-case letters and digits, 1 to 16) in `apps/server/src/env.ts` with tests in `apps/server/test/env.test.ts`; set `ROOM_TOOL_GAMES=1` in `deploy/compose.dev.yaml` and in the integration jobs of `.github/workflows/ci.yml` and `nightly.yml`; leave it out of `deploy/compose.yaml` and say why in `deploy/.env.example` (research R15). The lead adds both rows to `specs/001-foundation/contracts/operations.md` when this merges

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The protocol in code, the match tables, and the pure lobby. Every story builds on these.

**⚠️ CRITICAL**: No user story work can begin until T005 to T009 are merged

- [x] T005 ⚑ Ask first. Protocol version 1 as Zod schemas, exactly as contracts/realtime-protocol.md sections 3 to 6 and 8: the envelopes, every client message and every server message with its payload type, `Role`, `You`, `Occupant`, `LobbyState`, `MatchSync`, the host's `DecisionInfo` and `SeatInfo` written out as plain schemas (no import of the engine), in `packages/protocol/src/match.ts`; the error codes in `src/errors.ts`; the quick-phrase ids in `src/phrases.ts`; the HTTP payloads of section 1 in `src/http.ts`. Tests in `packages/protocol/test/match.test.ts`: one valid example of every message parses and comes out unchanged; an unknown `t`, a missing field, a wrong type, an `id` of 0 or 65 characters and a `seat` that is not a whole number from 0 to 7 are each refused; unknown keys in `d` are dropped, not passed on; a type-level test that the engine's `HostMessage`, `SyncInfo`, `DecisionInfo` and `SeatInfo` are assignable to the protocol's types and back, in `packages/protocol/test/engine-fit.test.ts` (a test may import the engine; the source may not)
- [x] T006 ⚑ Ask first. JSON Schema documents generated from T005 with Zod's own export, committed as `packages/protocol/schema/match.json` and `http.json`, each carrying `protocol: 1`; scripts `schema:generate` and `schema:check` in `packages/protocol/package.json` (the check fails when a committed document differs from what the definitions generate); run the check in the `checks` job of `.github/workflows/ci.yml` and from the root `package.json`'s scripts (contracts/realtime-protocol.md section 10; spec FR-014b). A test that no schema uses a construct a JSON Schema reader in another language cannot follow (no `$ref` to a missing definition, every union with its discriminator)
- [x] T007 ⚑ Ask first. The match tables and their migration in `packages/db/src/schema/matches.ts` and `packages/db/drizzle/`: `matches` (data-model.md `matches.id`, `matches.game_id`, `matches.rules_version`, `matches.rated`, `matches.options`, `matches.clock`, `matches.seat_count`, `matches.seed`, `matches.status`, `matches.room_code` with its partial unique index, `matches.host_user_id`, `matches.spectators_allowed`, `matches.spectator_delay_steps`, `matches.removed_user_ids`, `matches.lobby_changed_at`, `matches.node_id`, `matches.next_deadline_at` with its index, `matches.step`, `matches.created_at`, `matches.started_at`, `matches.ended_at`, `matches.end_reason`, `matches.outcome`, `matches.result`), `match_seats` (data-model.md `match_seats.match_id`, `match_seats.seat`, `match_seats.user_id` with its unique index, `match_seats.bot_id`, `match_seats.team`, `match_seats.joined_at`, `match_seats.controller_final`, `match_seats.left_how`, `match_seats.left_at_step`, `match_seats.missed_total`, `match_seats.placement`), `match_steps` (data-model.md `match_steps.step`, `match_steps.batch`, `match_steps.seats`, `match_steps.resolved_at`), `match_leaves` (data-model.md `match_leaves.seat`, `match_leaves.how`, `match_leaves.step`, `match_leaves.left_at`, `match_leaves.acted`) and `match_snapshots` (data-model.md `match_snapshots.step`, `match_snapshots.host_state`). Check constraints for `status`, `how` and the seat range; tests in `packages/db/test/matches.int.test.ts`: the migration applies to an empty database and on top of 003's, two open rooms cannot share a code and a closed room frees it, one user cannot hold two seats of a match, exactly one of `user_id` and `bot_id` once the match has started
- [x] T008 Persistence for a match in `apps/server/src/match/persistence.ts`, each function one transaction: create a room (match row, and a `match_seats` row for every seat of the lobby, the host's occupied and the others empty; data-model.md, As built), save a lobby change, start (seed, status `countdown`, the step-0 snapshot), `persistStep` (the step row and `matches.step` and `matches.next_deadline_at`; a step that is not the last one plus one is an error), `persistLeave` (a second insert for a seat changes nothing), `snapshot`, `finish` (status, `end_reason`, `outcome`, `result`, `ended_at`, and per seat `placement`, `controller_final`, `missed_total`, `left_how`, `left_at_step`; written once: a second call with the same result changes nothing, constitution V), `abort`, close a waiting room, and load for recovery (the newest snapshot, the steps after it in order, every leave). Tests against PostgreSQL in `apps/server/test/live/persistence.int.test.ts`, including: a gap in steps is refused, `finish` twice leaves one result, and no function returns the seed or a snapshot through a type a route could send
- [x] T009 [P] The lobby as a pure reducer (research R5) in `packages/platform/src/lobby.ts`: state (host, seats with occupants, options, clock preset, spectators, removed identities, last change), inputs `seat`, `leave`, `bot`, `remove`, `settings`, `start`, `tick`, each answered with the new state and one of the lobby codes of contracts/realtime-protocol.md section 6; hosting passes to the earliest-joined remaining player; a room with no player, or idle for 30 minutes, closes (FR-006); `start` needs every seat occupied and gives a `MatchConfig` (humans and bots by seat, teams as the game's table needs them, the options, the full clock of the preset, the entry's stand-in bot, `DEFAULT_HOST_SETTINGS` unless others are given, a seed handed in by the caller) that passes `checkConfig`. Which entries a room may be made for (research R15): `roomEntry(gameId, toolGames)` in the same file. Tests in `packages/platform/test/lobby.test.ts`: every input in every role (host, seated, visitor, removed), a removed identity cannot sit again, a bot cannot be put on an occupied seat, the seat count and options are held to the game's limits, a tool entry is refused unless tool games are on, and a property test that no sequence of inputs gives two occupants one seat or one identity two seats

**Checkpoint**: The protocol, the tables and the lobby exist; the server and the web client can be built side by side.

---

## Phase 3: User Story 1 - Play a private match with friends and bots (Priority: P1) 🎯 MVP

**Goal**: A player makes a room, friends join by code, the host adds bots and starts, and everyone plays the reference game in the browser to the final ranking.

**Independent Test**: Two browsers: one creates a room with 4 seats, the other joins by code, the host adds 2 bots and starts; both play the reference game to the final ranking.

### Tests for User Story 1

> **Write these tests first and see them fail before the implementation**

- [x] T010 [P] [US1] A scripted client for tests (asks `connect`, opens the socket with the ticket, sends commands with ids, collects every frame, waits for a message by type) in `apps/server/test/live/client.ts`, and a helper that starts the real server on `TEST_RUNTIME` against PostgreSQL and Redis with short host settings, in `apps/server/test/live/server.ts`
- [x] T011 [P] [US1] Room routes in `apps/server/test/live/rooms.int.test.ts`: a guest and an account each make a room and get a 6-character code and a link, and the match is unrated with no spectator delay (FR-007, FR-025); a signed-out caller gets `401`; a game not offered is refused with `ROOM_INVALID` and is accepted with tool games on; bad options, a seat count outside the game's range and an unknown preset are refused; the lookup finds a waiting and a running room and answers `404 ROOM_NOT_FOUND` for a closed one, an unknown one and a malformed one, with the same body; the 11th lookup in a minute is `429` with `Retry-After`, per identity and per client address (FR-003); the 11th room in an hour is `429`; a POST from an origin outside the list is refused
- [x] T012 [P] [US1] The upgrade in `apps/server/test/live/upgrade.int.test.ts`: a valid ticket connects and the server selects `chosen8.match.v1`; refused with `401` are no ticket, an unknown one, a used one, one older than 30 s and one for another match; `403` for an origin outside the list; a connection with no `Origin` and a valid ticket is accepted; `connect` gives a ticket to a session sent as a bearer token as well as to one sent as the cookie, and the socket works the same for both (FR-014a); the ticket never appears in a log line or in the URL; a frame over 16 KB closes with 1009; a binary frame and broken JSON get `BAD_MESSAGE` and the third within a minute closes with 1008; the 21st command in a second gets `RATE_LIMITED`
- [x] T013 [P] [US1] A whole match in `apps/server/test/live/play.int.test.ts`, on both runtimes: two scripted clients and two bots play the reference game (sealed, then sequential) from lobby to `match.end`; eight scripted clients do the same; every command gets exactly one `ack` or `err` (FR-009); a repeated `id` gets its first answer and is applied once (FR-010); an `act` for another step gets `STALE_STEP` (FR-011); `match.locked` names seats and carries no action (FR-012); the step row is in PostgreSQL before the first `match.step` for it is sent (FR-013; the test's persistence wrapper records the order); the final ranking shows ties as shared places
- [x] T014 [P] [US1] What a client must not be able to do, in `apps/server/test/live/boundaries.int.test.ts`: a seat's messages never contain another seat's hand or pending bid; a visitor and a spectator get `SEAT_NOT_CONTROLLED` for `act` in a running match, and a visitor's `act` in a waiting room gets `NOT_RUNNING` (ruling on PR #48); a player cannot act for another seat (there is no seat field to forge: the seat comes from the ticket's identity); a non-host gets `NOT_HOST` for `start`, `lobby.bot`, `lobby.remove` and `lobby.settings`; a removed player gets `REMOVED` for `lobby.seat`; lobby commands after the start get `MATCH_STARTED`; `start` with an empty seat gets `SEATS_EMPTY`
- [x] T015 [P] [US1] The room with fake I/O in `apps/server/test/match/room.test.ts`: effects are carried out in list order and the next input waits for them; `persistStep`, `persistLeave` and the step-0 `snapshot` are awaited before the sends that follow; a failed write drops the host state, rebuilds it with `resumeHost` and sends nothing of the failed step; one timer per match, replaced by each `schedule`; a seat's message reaches every connection of that seat and no other; `reply` reaches only the connection that sent the command; a bot's answer comes back as `botAction` on a later turn, and a bot that throws answers nothing
- [x] T016 [P] [US1] The socket client with a fake socket in `packages/ui-kit/test/match/socket.test.ts`: it asks for a ticket, offers both subprotocols, gives every command an id, resolves each command on its `ack` or `err`, keeps the latest `lobby.state` and `match.sync`, applies `match.step`, `match.locked` and `match.seat` to it, and asks `sync` when a step is skipped

### Implementation for User Story 1

- [x] T017 [US1] `MatchRoom` (research R3) in `apps/server/src/match/room.ts`: holds the lobby state while the room waits and the host state once it runs; one input queue; the effect executor of the host contract's section 12 over injected persistence, clock, timer and connections; `conn` inputs when a seat's first connection opens and its last closes; `match.end` only after `finish` or `abort` is stored; never reads the game state (`hostSync` for a joining connection); a `start` that the lobby refuses with `ROOM_INVALID` and `detail.config` is a fault of the server (its seed or host settings), logged as an error with the match id and the engine's code
- [x] T018 [P] [US1] Carrying out `runBot` (research R19) in `apps/server/src/match/bots.ts`
- [x] T019 [P] [US1] The rooms this process holds in `apps/server/src/match/manager.ts` (create, find by id, close, list for shutdown) and the room directory in `apps/server/src/match/directory.ts`: the Redis lease `room:{matchId}` held by `NODE_ID`, renewed every 5 s, the socket URL for a match (data-model.md, Redis keys; FR-023). A room that has failed (it closed its connections with 1012 after a write it could not recover from) is dropped, and the next connection rebuilds it from storage as recovery does (ruling on PR #46, 2026-12-17)
- [x] T020 [P] [US1] Connect tickets (research R14) in `apps/server/src/match/tickets.ts`: issue (32 random bytes, stored as SHA-256 with identity and match, 30 s) and redeem (one atomic get-and-delete)
- [x] T021 [US1] `POST /api/rooms` and `GET /api/rooms/:code` with their limits in `apps/server/src/routes/rooms.ts`, and `POST /api/matches/:id/connect` in `apps/server/src/routes/matches.ts`, mounted in `apps/server/src/app.ts`; the limits `roomCreation` and `codeLookup` added to `DEFAULT_LIMITS` in `packages/platform/src/ratelimit.ts` (contracts/realtime-protocol.md section 1)
- [x] T022 [US1] The gateway in `apps/server/src/ws/match-gateway.ts`: the upgrade through the runtime adapter (ticket, origin, subprotocol), the frame and message rules of section 2, the command limit, every inbound frame parsed with the protocol's schemas, the first picture sent unasked, `sync`, `ping` answered by `pong` with its `t0`, the lobby commands to the room, which runs the lobby reducer, remembers the answers per identity and sends `lobby.state` to everyone after each change (the gateway only parses and forwards; ruling on PR #46, 2026-12-17), `act` to the host's `submit`, the host's messages and replies mapped to `match.*`, `ack` and `err` unchanged, `you` and `players` from `match_seats` and `profiles` A `match.sync` of an ended match is followed by the stored `match.end`, and `chat.send` before the start is answered `NOT_RUNNING` (protocol sections 5 and 8; ruling on PR #45, 2026-12-17).
- [x] T023 [P] [US1] The client connection in `packages/ui-kit/src/match/socket.ts` (T016) as a small store the pages read: connection state, `you`, the lobby or the match picture, and functions for each command
- [x] T024 [P] [US1] ⚑ Ask first (new workspace, lockfile). The reference game's interface as the package `games/refbid/ui`: `Board.svelte` renders a seat's view or the spectator's, in both variants, for 2 to 8 seats, and gives back actions; every action by keyboard, targets of at least 44 px on a phone, seats told apart by name and symbol as well as colour, motion reduced when the device asks (FR-030); symbols drawn in-house (constitution VI). Component tests in `games/refbid/ui/test/`
- [x] T025 [P] [US1] The registry's interface entry point (research R17) in `packages/games-registry/src/ui.ts`, exported as `./ui`, with an import rule in `.dependency-cruiser.cjs` that only `apps/web` and `apps/demo` reach it and a fixture that proves the rule reports the server importing it
- [x] T026 [P] [US1] The match shell in `packages/ui-kit/src/match/`: `MatchShell.svelte` (owns the socket store, shows lobby, countdown, the game's component, the end), `SeatBar.svelte` (name, symbol, a bot marked by the word "Bot" and an icon and never by colour alone (FR-005), who has answered) and `FinalRanking.svelte` (ties as shared places), with component tests in `packages/ui-kit/test/match/`
- [ ] T027 [US1] The typed calls for rooms and `connect` in `packages/api-client/src/index.ts`, and the pages: `apps/web/src/routes/play/new/` (game, variant, seats, pace, spectators; works by keyboard), `apps/web/src/routes/r/[code]/` (resolve, then redirect; "no such room" for `404`) and `apps/web/src/routes/m/[id]/` (the shell with the game's interface from the registry's `./ui`; the lobby with the code and a copy-link button, seats to take, the host's controls for bots, removing a player and starting) The bot levels a lobby offers come from the game's entry in `@chosen8/games-registry/ui` (an id and a label per level), not from `LobbyState`, which carries only the placed bot's id (ruling on PR #45, 2026-12-17).
- [ ] T028 [US1] Page-flow test of the story's independent test in `apps/web/tests/live/two-players.spec.ts`: two contexts, one makes a 4-seat room, the other joins by code, the host adds two bots and starts, both play to the final ranking; a removed player is back in the lobby view and cannot sit (scenario 6); when every seat is taken a third context can only watch (scenario 2)

**Checkpoint**: A private match can be played from lobby to final ranking in the browser.

---

## Phase 4: User Story 2 - Clocks everyone can trust (Priority: P2)

**Goal**: Every screen shows the same remaining time, whatever the device's clock says, and a player whose time runs out is played by the stand-in.

**Independent Test**: Start a match with a short pace, let one player's time run out, and check that every screen shows the same remaining time and that the stand-in's move is applied at the deadline.

### Tests for User Story 2

- [x] T029 [P] [US2] In `apps/server/test/live/clocks.int.test.ts`: every server message carries `now`; `decision.clocks` gives each seat's `turnEndsAt` and `dueAt` on the server's clock; a seat that does not answer is played by the stand-in at `dueAt`, the step's `timedOut` names it for every viewer, and a submission 1 ms late gets `SEAT_NOT_CONTROLLED`; when every seat has answered the step resolves at once without waiting for the deadline (story 1, scenario 4)
- [x] T030 [P] [US2] The offset estimate in `packages/ui-kit/test/match/clock.test.ts`: with a device clock wrong by 10 minutes either way and round trips of 20 to 400 ms, the shown remaining time is within 0.5 s of the server's (FR-015, SC-006); the estimate uses the last 5 samples

### Implementation for User Story 2

- [x] T031 [US2] `ping` every 20 s with `t0`, the offset from each `pong` (research R7) and `remaining(dueAt)` in `packages/ui-kit/src/match/clock.ts`, used by `socket.ts`
- [x] T032 [P] [US2] `Clock.svelte` in `packages/ui-kit/src/match/` (turn time and bank for each seat, the countdown before the start, a "timed out" mark on a seat named in `timedOut`, text and not colour alone), in `SeatBar.svelte`
- [ ] T033 [US2] Page-flow test in `apps/web/tests/live/clocks.spec.ts`: a short pace, one context's clock moved by minutes with Playwright's clock API, the remaining time on two pages within 0.5 s of each other; the seat that runs out shows "timed out" on both

**Checkpoint**: Clocks agree and timeouts are visible.

---

## Phase 5: User Story 3 - Close the tab, come back, keep playing (Priority: P2)

**Goal**: A reload, a reopened tab, a changed network or a second tab puts the player back in the match quickly, with their own submitted move intact and nothing applied twice.

**Independent Test**: Mid-match, close a player's tab, reopen the match link, and time how long until the current position is shown; check the previously submitted move is still there.

### Tests for User Story 3

- [x] T034 [P] [US3] In `apps/server/test/live/reconnect.int.test.ts`: a client that is killed and connects again gets `match.sync` with the current step, the clocks and `mine` (scenario 1); a command sent, cut off before its answer and sent again with the same `id` is applied once (scenario 2); two connections of one seat both get `match.locked` when one acts, and `sync` on the other shows `mine` (scenario 3); a client away for several steps gets the latest position and no backlog (scenario 4); a connection silent for 40 s is closed; the seat is reported down only when its last connection closes
- [x] T035 [P] [US3] Backpressure with a fake socket in `apps/server/test/match/backpressure.test.ts`: a player's connection whose unsent data passes 1 MB has its queue dropped and gets one `match.sync`; a spectator's is closed with 1013; other connections get every message (FR-020)
- [x] T036 [P] [US3] The client's side in `packages/ui-kit/test/match/reconnect.test.ts`: reconnect delays of 0.5 s doubling to 10 s, each varied by ±50%; a new ticket for every attempt; unanswered commands sent again with the same ids; an acknowledged `act` sent again when `match.sync` shows `mine: null` for the same step (FR-018, FR-019)

### Implementation for User Story 3

- [x] T037 [US3] Liveness (close after 40 s without a frame) and backpressure (the 1 MB rule) in `apps/server/src/ws/match-gateway.ts` Also test the adapter's real `bufferedAmount` reading on both runtimes, not only fakes, and give Node an idle timeout so that a vanished client does not keep its seat connected; both are required before a public deployment (ruling on PR #48, 2026-12-17).
- [x] T038 [US3] Pending submissions (data-model.md, Redis keys, `m:{matchId}:pending`) in `apps/server/src/match/pending.ts`: written when the host accepts a `submit`, replaced by a revision, cleared when the step resolves, with the expiry the data model gives; used by `room.ts`. A test in `apps/server/test/live/pending.int.test.ts` that the key is never readable through any route
- [x] T039 [US3] Reconnect, resend and the "reconnecting" state in `packages/ui-kit/src/match/socket.ts` (T036), and the notice in `MatchShell.svelte`
- [ ] T040 [US3] Page-flow test in `apps/web/tests/live/reopen-tab.spec.ts` (SC-002): after a player submits, the page is closed and the match link opened again; from navigation start to the board showing the current step and the player's submitted bid is under 2,000 ms; a second tab of the same player shows the same submission

**Checkpoint**: A lost connection costs nothing.

---

## Phase 6: User Story 4 - Absent players never stall the table (Priority: P3)

**Goal**: Autopilot, taking the seat back, forfeit, no-show and resignation as 002 defines them, visible on every screen.

**Independent Test**: In a 4-seat match, disconnect one player for two decisions and check autopilot then bot takeover; reconnect another player after one miss and reclaim the seat.

### Tests for User Story 4

- [x] T041 [P] [US4] In `apps/server/test/live/absence.int.test.ts`, with short host settings: after one missed decision the seat is on autopilot and `match.seat` says so to everyone; `reclaim` gives control back from the next decision (scenario 1); two missed decisions in a row, or the offline limit, forfeit the seat: `match.seat` shows a bot and `left: 'forfeited'`, and the returning player's `act` gets `SEAT_NOT_CONTROLLED` while they still receive the match (scenario 2); a first decision without a move is a no-show (scenario 3); `resign` hands the seat to a bot (scenario 4); when the last human leaves after someone had acted, the match ends at once with `end: 'all-left'` and later leavers placed above earlier ones (scenario 5); when nobody ever acted it ends with `end: 'aborted'`, reason `never-started`, and no outcome (scenario 6); no match in the file is left running (SC-007)

### Implementation for User Story 4

- [x] T042 [US4] `resign` and `reclaim` from the gateway to the host's inputs in `apps/server/src/ws/match-gateway.ts`; the leave written by `persistLeave` before its `match.seat` (T017 already orders it). As built in PR #48, T041's test hooks live in the test server's entry, `apps/server/test/live/entry.ts`, not in the room
- [x] T043 [P] [US4] Seat states in `packages/ui-kit/src/match/SeatBar.svelte` (playing, autopilot, bot, left, each with a word and an icon), a "take back control" button, "resign" with a confirmation, and the notice a forfeited player sees ("you were away too long; a bot plays your seat; you can keep watching"), in `MatchShell.svelte`
- [ ] T044 [US4] Page-flow test in `apps/web/tests/live/absence.spec.ts`: a 4-seat match with short host settings; one context goes offline for two decisions (autopilot, then bot, and "forfeited" on return); another misses one and takes the seat back; a third resigns and sees their placement

**Checkpoint**: One absent player cannot stall or spoil a match.

---

## Phase 7: User Story 5 - A server restart does not end matches (Priority: P3)

**Goal**: Every running match and every waiting room survives a restart of the server, with no resolved round and no submitted move lost.

**Independent Test**: Kill the server process mid-round of a running match, start it again, and check that all players continue from the same round with their submitted moves intact.

### Tests for User Story 5

- [x] T045 [P] [US5] In `apps/server/test/live/restart.int.test.ts`, on both runtimes, with the server as a real process that is killed (not asked to stop) and started again: a match continues from its last resolved step and clients reconnect by themselves (scenario 1); the open decision starts again with its full time and never less than 15 s (scenario 2); a move submitted before the kill is counted, from the pending store, and when that store is emptied too, from the client's resend (scenario 3; FR-022); a restart during the countdown starts the countdown again; a waiting room keeps its seats, bots, settings and code; a match whose last step was stored but whose end was not is finished on boot with the same result, stored once; two server processes with different `NODE_ID` never both run one room (FR-023)
- [x] T046 [P] [US5] Asked to stop (SIGTERM) in `apps/server/test/live/shutdown.int.test.ts`: connections are closed with 1012, leases are released, the process exits within 5 s, and the next start takes the rooms over at once

### Implementation for User Story 5

- [x] T047 [US5] Boot recovery (research R4) in `apps/server/src/match/recovery.ts`: find matches in `waiting`, `countdown` or `running` whose lease is free, take the lease, rebuild a waiting room from its rows or a running one with `resumeHost` from the newest snapshot, the later steps and every leave, feed the pending submissions again as `submit` inputs, carry out a `finish` or `abort` that `resumeHost` returns; called from `apps/server/src/main.ts` before the server listens. A waiting room gets its `clockPreset` back from `matches.clock_preset`. Delayed spectators must never be ahead after a recovery: start the spectator feed from `hostSync(resumeHost(…steps up to n − delay), 'spectator')`, not from the live picture, and test it (ruling on PR #46, 2026-12-17)
- [x] T048 [US5] Losing a lease (a renewal that fails or finds another holder) drops the room without writing, and graceful shutdown closes every connection with 1012 and releases the leases, in `apps/server/src/match/manager.ts` and `directory.ts` As built in wave 6, a lease that has expired is renewed with `lease_lost` logged every 5 s per room for good; decide whether a node takes a free lease again. Closing a socket when its session ends is an in-process hook (wave 6); with more than one node it must reach the other nodes, for example through Redis pub/sub (ruling on PR #48, 2026-12-17).
- [ ] T049 [US5] Page-flow test in `apps/web/tests/live/server-restart.spec.ts` (SC-003), run with the server on Bun and on Node: the server is restarted mid-round; every page shows "reconnecting" and then the same step; bids submitted before the restart still show as submitted; no seat is timed out by the outage

**Checkpoint**: A deployment or a crash does not end a match.

---

## Phase 8: User Story 6 - Watch a match (Priority: P4)

**Goal**: Anyone with the link can watch when the host allows it, sees only the spectator view, with a delay where the match asks for one, and can see the whole match once it has ended.

**Independent Test**: Open a running match as a spectator and check that no seat's hidden information appears in anything the spectator receives; set a match to the rated delay and check the spectator lags by 2 rounds.

### Tests for User Story 6

- [x] T050 [P] [US6] The held messages (research R18) in `apps/server/test/match/spectators.test.ts`: with a delay of 0 everything passes at once; with 2, a message held at step `s` is released when `s + 2` steps have resolved, in order, `locked` and `seat` messages with their step; what is held at step 0 is released at once; the end releases everything and then `match.end`; the released picture a joining spectator gets is never ahead of what was released
- [ ] T051 [P] [US6] In `apps/server/test/live/spectators.int.test.ts`: someone without a seat watches a private match live (scenario 1); with `spectator_delay_steps` 2 set on a test match the spectator sees each round two rounds late and the rest at the end (scenario 2); with spectators off, `connect` answers `403 SPECTATORS_OFF` and no ticket (scenario 4); a spectator's `match.sync` has `mine: null` and a spectator never gets an event addressed to a seat; the replay route answers `403 MATCH_RUNNING` while the match runs and gives config with seed, steps, leaves and end afterwards; with spectators off only the players may read the replay
- [ ] T052 [P] [US6] The leak inspector (SC-005) in `apps/server/test/live/no-leak.int.test.ts`: 100 matches of the reference game in both variants with scripted players, bots and a spectator, every outgoing frame recorded per connection; no frame to a seat holds another seat's hand or pending bid, no frame to a spectator holds any hand, and no frame before `match.end` holds the seed or any 16 consecutive characters of it; the inspector is shown to work by a room that is made to leak on purpose in the test

### Implementation for User Story 6

- [x] T053 [US6] Held spectator messages and the released picture in `apps/server/src/match/spectators.ts`, used by `room.ts` for every `'spectator'` send and for a spectator's first picture and `sync`
- [ ] T054 [US6] The spectator role in the gateway and in `connect` (`SPECTATORS_OFF`), and `GET /api/matches/:id/replay` in `apps/server/src/routes/matches.ts` (contracts/realtime-protocol.md section 1; FR-026)
- [ ] T055 [P] [US6] Watching in the browser: the reference game's board for the spectator view, a "watching" mark and the spectator count in `MatchShell.svelte`, the page for "this match is not open to spectators" in `apps/web/src/routes/m/[id]/`
- [ ] T056 [P] [US6] The whole match after its end: `Replay.svelte` in `packages/ui-kit/src/match/` rebuilds every step in the browser from the replay route's answer with the engine's `initialState` and `applyStep` and shows the game's board with everything visible, one step at a time, by keyboard too; mounted on `/m/[id]` for a match that has ended, with a component test that the last step's ranking equals the stored outcome
- [ ] T057 [US6] Page-flow test in `apps/web/tests/live/spectate.spec.ts`: a context without a seat watches; with spectators off it is told so; after the end it steps through the whole match

**Checkpoint**: Matches can be watched without leaking anything.

---

## Phase 9: User Story 7 - Talk during a match (Priority: P5)

**Goal**: Players send quick phrases to the table; spectators talk among themselves in a channel players do not see.

**Independent Test**: Two players exchange messages during a match; a spectator's message is seen by spectators only.

### Tests for User Story 7

- [ ] T058 [P] [US7] In `apps/server/test/live/chat.int.test.ts`: a player's phrase reaches every player within 1 s (scenario 1) and no spectator; a spectator's reaches only spectators (scenario 2; a player's frames never contain it); a player sending to `spectators` and a spectator sending to `players` are refused; an unknown phrase id and any `text` field are refused with `BAD_MESSAGE` (scenario 3: phrases only, for everyone at this milestone); a second message within 1.5 s and the 6th within 10 s get `RATE_LIMITED` with `retryAfterMs` (scenario 4); nothing is stored

### Implementation for User Story 7

- [ ] T059 [US7] `chat.send` and `chat.msg` with the two channels and the per-sender limits in `apps/server/src/match/chat.ts`, wired in `apps/server/src/ws/match-gateway.ts` (research R9)
- [x] T060 [P] [US7] `ChatPanel.svelte` in `packages/ui-kit/src/match/`: the quick phrases as buttons with the client's own text for each id, the messages of the connection's channel, a "slow down" notice on `RATE_LIMITED`; by keyboard; announced to screen readers without stealing focus
- [ ] T061 [US7] Page-flow test in `apps/web/tests/live/chat.spec.ts`: two players exchange phrases; a spectator's phrase is seen by another spectator and by no player

**Checkpoint**: The chat hook exists for 006 to build on.

---

## Phase 10: Polish & Cross-Cutting Concerns

- [ ] T062 The acceptance check, part 1 (SC-001), in `apps/web/tests/live/eight-players.spec.ts`: one browser, 8 contexts, one worker; one makes a room for the reference game (sealed, 8 seats), seven join by code, the host starts, all play scripted legal bids to the end, all 8 pages show the same final ranking; again for the sequential variant
- [ ] T063 [P] SC-004 measured in `apps/server/test/live/latency.int.test.ts`: over 50 rounds with 8 scripted clients, the time from the last submission to the last client's `match.step` is under 1 s in 95% of rounds; the figures are printed
- [ ] T064 [P] Idle and empty rooms closed by a timer in `apps/server/src/match/manager.ts` (FR-006; the lobby's `tick`), `lobby.closed` sent, the code free again; test in `apps/server/test/live/lobby-close.int.test.ts` with a short limit
- [ ] T065 [P] The schema documents served at `/api/schema/match.json` and `/api/schema/http.json` from `apps/server/src/routes/matches.ts`, with a test that they equal the committed files (FR-014b)
- [ ] T066 [P] The live tests in CI: the server's `test/live` suite runs in `test (bun)` and `test (node)`; the page-flow tests of `apps/web/tests/live` run on both runtimes with one worker; changes in `.github/workflows/ci.yml` only where the existing steps do not already pick them up
- [ ] T067 [P] A no-JavaScript and small-screen pass over `/play/new`, `/r/[code]` and `/m/[id]`: the first two work without JavaScript; the match page says that it needs JavaScript; every control has a 44 px target on a phone and a visible focus (constitution VIII); making a room, adding bots and starting takes under a minute by the clock on a first try (SC-008); findings fixed in the pages
- [ ] T068 [P] Logs: the gateway and the room log a match id, a seat number and a reason code, never a view, an action, a ticket, a seed or a snapshot; a test in `apps/server/test/live/logs.int.test.ts` that plays a match with logging captured and searches it for the seed and for every card of a hand
- [ ] T069 Run quickstart sections B, C and D for real (D on both runtimes) and E, record the three page-flow runs, the measured resume time, the latency figures, the leak inspection and the browser and runtime versions in the milestone PR (quickstart section F); remove every container, volume and temp folder afterwards
- [ ] T070 Lead: write what was built into contracts/realtime-protocol.md (section 11), data-model.md and `specs/001-foundation/contracts/operations.md` (`ROOM_TOOL_GAMES`, `NODE_ID`), re-run the plan's Constitution Check and update plan.md
- [ ] T071 After 003's T066: a deleted account that sits in a running match forfeits its seat (the host's `resign` for that seat) and leaves a waiting room, through `onUserDeleted`, in `apps/server/src/match/manager.ts`, with a test in `apps/server/test/live/deletion.int.test.ts`. From the review of PR #50: `onUserDeleted` callbacks run before the deletion's locked re-check, so a callback can run for an identity that is then not deleted (a guest used again in that moment, or a database error). Forfeit only once the deletion has committed (for example from the deletion's outbox event or a check of `deleted_at`), or make the forfeit harmless for a player who stays, and test that case

---

## Waves

A wave is what one agent builds together, in one PR. The feature's issue holds the current state of each.

| Wave | Tasks | Needs |
|---|---|---|
| 1 The protocol in code ⚑ | T001, T005, T006 | nothing |
| 2 The match tables ⚑ | T007 | nothing |
| 3 The pure parts: ids, room codes, settings, the lobby | T002, T003, T004, T009 | nothing |
| 4 The room: persistence, the room with fake I/O, bots, held spectator messages | T008, T015, T017, T018, T050, T053 | waves 1, 2, 3 |
| 5 The interface parts, against a fake socket: the socket client, clocks, the match shell, the reference game's board, the registry's `./ui` | T016, T023, T024 ⚑, T025, T026, T030, T031, T032, T036, T039, T043, T060 | wave 1 |
| 6 A match on the server: routes, tickets, the gateway, play, clocks and absence | T010-T014, T019-T022, T029, T041, T042 | waves 3, 4 |
| 7 Reconnect and restart on the server | T034, T035, T037, T038, T045-T048 | wave 6 |
| 8 Spectators, replay, the leak inspector and chat on the server | T051, T052, T054, T058, T059, T063-T065, T068 | wave 6 |
| 9 The pages and their page-flow tests | T027, T028, T033, T040, T044, T055-T057, T061, T067 | waves 5, 6; T040 also 7; T055-T057 and T061 also 8 |
| 10 The acceptance check | T049, T062, T066, T069, T070 (the lead's), T071 (after 003's T066) | waves 7, 8, 9 |

Waves 1, 2 and 3 can be built at once by three agents; then 4 and 5 side by side; then 6; then 7, 8 and 9 side by side.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependency. T001 before T005.
- **Foundational (Phase 2)**: T005 before T006; T007 before T008; T009 needs only the engine and the registry. Blocks every story.
- **US1 (Phase 3)**: needs Phase 2. Everything else builds on it.
- **US2 (Phase 4)**: needs US1's gateway (T022, which answers `ping`) and socket client (T023).
- **US3 (Phase 5)**: needs US1. T038 before T045 (the restart test reads the pending store).
- **US4 (Phase 6)**: needs US1. The behaviour is the host's; this phase proves it through the socket and shows it.
- **US5 (Phase 7)**: needs US1 and T038.
- **US6 (Phase 8)**: needs US1. T050 and T053 need only the room (T017).
- **US7 (Phase 9)**: needs US1's gateway and the spectator role (T054).
- **Polish (Phase 10)**: T062 needs US1 to US4 in the browser; T069 needs everything but T071.

### Within Each User Story

- Tests first, and they fail before the implementation.
- Server before pages: a page-flow test needs the gateway.
- Pure parts (reducers, estimators, the held-message rule) with unit tests before the code that does I/O with them.

### Parallel Opportunities

- T002, T003 and T009 in parallel with T001 and T007.
- All of wave 5 (the interface against a fake socket) in parallel with waves 4 and 6.
- Within US1: T010 to T016 are separate files; T018, T019, T020 are separate files; T024, T025, T026 are separate packages.
- Waves 7, 8 and 9 touch different files of the server and the web app, except `match-gateway.ts` (T037 in wave 7; T054 and T059 in wave 8): whoever merges second rebases.

---

## Parallel Example: User Story 1

```text
# Tests, all separate files:
T010 scripted client and server helper   apps/server/test/live/{client,server}.ts
T011 room routes                          apps/server/test/live/rooms.int.test.ts
T012 the upgrade                          apps/server/test/live/upgrade.int.test.ts
T013 a whole match                        apps/server/test/live/play.int.test.ts
T014 what a client must not do            apps/server/test/live/boundaries.int.test.ts
T015 the room with fake I/O               apps/server/test/match/room.test.ts
T016 the socket client                    packages/ui-kit/test/match/socket.test.ts

# Implementation in separate files:
T018 bots   T019 manager and directory   T020 tickets
T024 games/refbid/ui   T025 registry ./ui   T026 the match shell
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phases 1 and 2 (waves 1 to 3).
2. Phase 3: the room, the gateway, the interface, the pages (waves 4, 5, 6 and the US1 part of 9).
3. **Stop and validate**: two browsers and two bots play the reference game to the final ranking.

### Incremental Delivery

1. US1: a private match can be played.
2. US2 and US3: clocks agree, and a lost connection costs nothing.
3. US4 and US5: absence and restarts do not hurt a match.
4. US6 and US7: watching and quick phrases.
5. The acceptance check of milestone M3 (T062, T040, T049, recorded by T069).

---

## Notes

- The match payloads are the host's (002). A task that finds it needs something the host does not give asks on the feature's issue; it does not read the host state in the room.
- Tests use made-up identities and hands; no real address, token or secret in a fixture or in test output (AGENTS.md, Privacy).
- Heavy runs on the shared development machine: at most two at once, Vitest with two workers, Playwright with one; check free RAM first; stop every server, browser and container a check started and remove its volumes.
- Never `bunx` or `npx`; the repository's scripts only.
- Free-text chat, the stand-in against the default move on a timeout, and whether the live site offers the reference game were decided by Mihailo on 2026-12-18 as built: quick phrases only until moderation exists, the stand-in plays the decision, and the live site never offers the reference game.
