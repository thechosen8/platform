# Research: Live Play

**Feature**: 004-live-play | **Date**: 2026-12-17

Library details (Hono WebSocket helpers, permessage-deflate support per runtime, Playwright flags) are confirmed at install time.

## R1. Transport

- **Decision**: One WebSocket per match at `/ws/m/{node}/{matchId}`, served by Hono through 001's runtime adapter (Bun's native WebSocket on Bun, `@hono/node-ws` on Node). `POST /api/matches/:id/connect` returns the URL from the room directory and a ticket (R14). The home socket (`/ws/home`) is not part of this milestone.
- **Rationale**: Architecture draft section 3. Path-based routing through Caddy is the "sticky by match id" mechanism and needs no load-balancer state; at launch there is one node.
- **Alternatives considered**: Colyseus rooms (would bring its own state-sync and room model; rejected in 002 R1); Server-Sent Events plus POST (two channels, harder ordering).

## R2. Full views, no diffs

- **Decision**: Every resolved step sends each connection its full filtered view (`match.step`), compressed with permessage-deflate. A connection gets `match.sync` right after the upgrade; a client that detects a gap sends `sync` and gets it again.
- **Rationale**: Views of the reference game and Lanternreach are small; full views make resync trivial and avoid a whole class of diff bugs.
- **Check**: measure the Lanternreach view size compressed once its view exists; revisit only if it exceeds about 16 KB per step.
- **Check at install time**: permessage-deflate support on both runtimes' WebSocket servers; if one lacks it, compress only on the other and record the difference.

## R3. Match room shell

- **Decision**: `MatchRoom` in `apps/server/src/match/room.ts` holds one `HostState` in memory, serialises inputs through a single queue (so `reduceHost` sees one input at a time), and executes effects in list order as 002's host contract (section 12) requires: `persistStep`, `persistLeave` and the step-0 `snapshot` await their PostgreSQL insert before the next effect; `schedule` replaces the match's one timer; `runBot` runs the named bot (in-process at launch) on the view and seed carried by the effect and feeds `botAction` back; `send` delivers the host's finished message to the connections of that audience; `reply` answers the connection that sent the command; `finish` stores the result before announcing it. The room never calls `view()` and never reads the game state: the host builds every payload, and a joining connection gets its picture from `hostSync`. If a write fails, the room drops its `HostState` and rebuilds it with `resumeHost`.
- **Rationale**: 002 made all decisions pure and builds everything that leaves a room; the shell only does I/O, in order.
- **Alternatives considered**: Running bots in worker threads from the start (more moving parts; the reference game's bots are trivial). Revisit when Lanternreach bots are heavier (008).

## R4. Persistence and recovery

- **Decision**: At creation, `matches` and `match_seats` rows. At start: seed and a snapshot at step 0 in `match_snapshots`. Each resolved step: insert into `match_steps`, with every seat's ledger, before the step is sent. Each leave: insert into `match_leaves` at once, before the seat message. Snapshot every 25 steps. Pending submissions: Redis hash `m:{id}:pending` (seat → `{action, cmdId, step, at}`) with a TTL of the decision's deadline plus 10 minutes. Room directory: Redis key `room:{id} = nodeId` with a 15 s lease renewed every 5 s. On boot, the server finds `matches` with status `countdown` or `running` whose lease has expired, takes the lease, and calls 002's `resumeHost` with the latest snapshot, the later step records and every leave record of the match. The host reopens the current decision as new, with full turn time from the moment of the restart (a countdown starts again), so nobody is timed out by the outage; the match cap keeps counting from the original start. The room then feeds the stored pending submissions again as `submit` inputs. If the stored steps had already ended the match, `resumeHost` returns the `finish` again and settlement (005) counts it once.
- **Rationale**: Architecture draft section 2 (persistence points, boot recovery); spec FR-021 to FR-023; 002 host contract, sections 10 and 11.
- **Note**: the reviewed plan's table list omits `match_snapshots`, which the draft's persistence points require; it is included here (see data-model.md).

## R5. Lobby

- **Decision**: The lobby is a pure reducer in `packages/platform/src/lobby.ts` (seat, leave, remove, add bot, set options, start), held by the same `MatchRoom` while the match's status is `waiting` (the 002 host has no waiting phase and does not exist yet). On start it builds the `MatchConfig` (seats as humans or bots, options, clock, a fresh 32-byte seed, the entry's stand-in bot, host settings), checks it with `checkConfig` and calls `startHost`. Lobby state is stored on the `matches` row (`options`, `seats` via `match_seats`) on each change so a restart keeps the lobby.
- **Rationale**: 002 assumes the lobby lives in 004; keeping it pure makes it testable like the host.

## R6. Protocol schemas

- **Decision**: Zod schemas for every message in `packages/protocol/src/match.ts`; the server validates every inbound frame and the client validates every outbound one in development builds. Error codes in `packages/protocol/src/errors.ts`.
- **Rationale**: Architecture draft section 6 (validation at the edge).

## R7. Clock synchronisation

- **Decision**: Every server message carries `now`. The client keeps an offset estimate from the `ping`/`pong` round trip (offset = server `now` + RTT/2 − local time, smoothed over the last 5 samples) and renders `deadline − (local time + offset)`.
- **Rationale**: Spec FR-015 and SC-006; works regardless of the device clock.

## R8. Spectator delay

- **Decision**: The room keeps a ring buffer of the last `delay` step messages the host addressed to `'spectator'`; spectators receive the entry from `delay` steps ago, and a joining spectator is answered from this buffer, not from `hostSync` (002 host contract, section 12). On `finish`, the buffer is flushed. `spectatorDelaySteps` is stored on `matches` (0 for private unrated, 2 for rated).
- **Rationale**: Architecture draft; spec FR-025.

## R9. In-match chat hook

- **Decision**: `chat.send` on the match socket with `channel: 'players' | 'spectators'`; messages are broadcast and not stored. Rate limit per sender in memory (1 per 1.5 s, 5 per 10 s). Content: quick-phrase ids only, until the owner answers the spec's clarification; if free text is allowed in private rooms, a length cap of 200 characters and the word filter from 007 apply when that ships.
- **Rationale**: Constitution VIII forbids public chat before blocking, reporting and moderation; quick phrases carry no moderation risk.

## R10. Browser game client

- **Decision**: `games/refbid/ui` exports a Svelte component that renders a view and produces actions; `packages/ui-kit` provides the seat bar (name, symbol, controller state, submitted mark), clocks, chat panel and a match shell that owns the socket. Route `apps/web/src/routes/m/[id]/+page.svelte` mounts the shell with the game's UI from `packages/games-registry`. The client reuses the game's `validate` on its own view for instant feedback.
- **Rationale**: Constitution layout (`games/<game>/ui`, `ui-kit`); same rules code in client previews (constitution I).

## R11. End-to-end test for 8 players

- **Decision**: Playwright with one Chromium process and 8 browser contexts (separate cookies, separate guest identities), one worker. The test creates a room, joins 7 contexts by code, starts, plays scripted legal moves to the end, then checks the final ranking on all 8 pages. A second test closes and reopens one context mid-match and measures time to `match.sync` rendered. A third kills the server container mid-round and restarts it.
- **Rationale**: The development machine is shared and memory-constrained; 8 contexts in one browser are independent sessions without 8 browser processes.

## R12. Room codes

- **Decision**: 6 characters from a 31-character alphabet without `0 O 1 I L` (about 887 million codes); generated randomly with retry on collision among open rooms; a partial unique index on `matches.room_code` where status is `waiting`, `countdown` or `running` (the room's link keeps working for spectators during play, and a closed room frees its code); lookup rate-limited (FR-003).
- **Rationale**: With few open rooms and 10 lookups per minute, guessing a live code is impractical.

## R13. Native-client readiness for connections and protocol

- **Context**: A later native client, whether a rewrite in another framework (possibly not in TypeScript) or a shell around the web interface, must be able to connect and play.
- **Decision (auth)**: Settled in R14: every client, browser or native, gets a single-use ticket from `POST /api/matches/:id/connect`, which takes the session as cookie or bearer token (003 research R10). The `Origin` check uses the allow-list (`ALLOWED_ORIGINS`) shared with 003; a client that sends no origin is accepted on its ticket.
- **Decision (language-neutral contract)**: JSON Schema documents are generated from the Zod definitions in `packages/protocol` (Zod's JSON Schema export or a converter; confirm at install time) for every socket message and every HTTP payload, published with each release (for example under `/api/schema/`), so a client in another language can generate its types. The protocol avoids TypeScript-specific behaviour: no `undefined` versus missing distinctions, integers only where JSON numbers are exact, times as epoch milliseconds, discriminated unions by an explicit `t` field. A CI check fails if the generated schemas change without a protocol version bump.
- **Rationale**: Owner direction: store apps are most likely a rewrite in a game framework chosen later; the protocol must not assume a TypeScript client.

## Settled when the feature was tasked (2026-12-17, lead)

Feature 002 is complete and 003 has its auth core and guests, so the details the plan left for "install time" are decided here, against what is built.

## R14. One way to authenticate a socket: a single-use ticket

- **Decision**: `POST /api/matches/:id/connect` (session by cookie or bearer token, behind 003's origin rule like every POST) returns the socket URL and a ticket: 32 random bytes, base64url, stored in Redis as its SHA-256 with the identity and the match, valid 30 s, deleted at the upgrade that uses it. The client offers the subprotocols `chosen8.match.v1` and `ticket.<ticket>`; the server selects the first. The upgrade handler reads no cookie and no bearer token.
- **Rationale**: One path for browsers and native clients means one set of negative tests. A browser cannot set headers on an upgrade, and a token in the URL would be logged by proxies; a subprotocol value is not. The ticket is useless after 30 s or one use, so even a logged one is harmless. FR-014a holds: the session is accepted as cookie or token, at the route that issues the ticket.
- **Cost**: one extra HTTP round trip per connect and reconnect, inside SC-002's 2 s.
- **Alternatives considered**: the cookie on the upgrade for browsers and a ticket only for token clients (two paths to test and to keep equal); the bearer token as a subprotocol (a long-lived secret in a header).

## R15. Which games a room can be made for

- **Decision**: Entries the registry offers to players (`offeredGames()`, 002's `GameEntry.audience`), in their newest rules version. `ROOM_TOOL_GAMES=1` also admits entries registered for tools. The development Compose file, the tests and the acceptance check set it; production does not.
- **Rationale**: The reference game is a test fixture (`audience: 'tools'`), and M3's acceptance check plays it. Without the setting no room could be made until 008 registers the finished game; with it always on, a fixture would be offered on the live site.
- **Decided by Mihailo on 2026-12-18**: the live site never offers the reference game to players.

## R16. Match ids

- **Decision**: A ULID (26 characters, Crockford base 32, 48 bits of milliseconds and 80 random bits from the runtime's cryptographic source) made by a function of about 20 lines in `packages/platform/src/ids.ts`. No library.
- **Rationale**: Sortable by creation time, safe in a URL, and constitution VII prefers no dependency for 20 lines. The id is public (it is in the match link); it gives access to nothing by itself.

## R17. A game's interface is looked up beside the registry, not in it

- **Decision**: `packages/games-registry` gets a third entry point, `@chosen8/games-registry/ui`, mapping a game id and rules version to a lazy import of the game's `ui` package. The web app imports it; the server and the tools import only the root entry point, as they do today, so no Svelte code reaches them. An import rule holds that only `apps/web` and `apps/demo` reach the `ui` entry point.
- **Rationale**: The plan said the registry "adds UI lookup". Inside the root entry point that would make the server load interface code, and the simulator with it.

## R18. Releasing held spectator messages

- **Decision**: As the protocol contract, section 7: each `'spectator'` message is held with the number of steps resolved when it was sent and released once that number plus the delay have resolved; what was held at step 0 goes out at once; the end releases everything. The room keeps the released picture (last released step message, seats and locked seats as released) and answers a joining spectator from it.
- **Rationale**: One rule for `step`, `locked` and `seat` messages, so a delayed spectator never learns from a seat change or a lock what the delayed rounds have not shown yet. R8's ring buffer held step messages only.

## R19. Bots run in the server process

- **Decision**: The room carries out `runBot` by calling the entry's bot with the view, the seat, `createRng(rngSeed)` and the budget from the effect, on a later turn of the event loop (never inside the effect loop), and feeds the answer back as `botAction`. A bot that throws answers nothing; the host's budget then gives the seat the default action (host contract, section 7).
- **Rationale**: R3. The reference game's bots answer in microseconds; Lanternreach's took 0.07 ms on average and 30 ms at worst (002 fit note). Worker threads wait until a bot needs them.

## R20. What the first wave must not wait for

- **Decision**: 004 needs from 003 only what is merged: the session by cookie or token (`resolveSession`), guests, the origin rule and the Redis rate limiter. Handles come from `profiles`; an identity without a profile cannot make or join a room (003's `401 UNAUTHENTICATED` for no session; a signed-in identity always has a profile since 003's wave 3).
- **Rationale**: 003's remaining waves (email accounts, upgrade, profile pages, deletion) change nothing 004 reads. Deletion of an account that sits in a running match (003 edge case) is 003's hook; 004 subscribes to it in its last wave.

## Choices made while building wave 1

Recorded by the implementer of wave 1 (T001, T005, T006; 2026-12-17), and brought in line with the rulings of review round 1 of PR #42, which also corrected the contract.

- **One schema for a whole frame.** `ClientMessage` and `ServerMessage` in `packages/protocol/src/match.ts` are unions over the whole frame, envelope and payload together, told apart by `t`: each message is `{ id, t: <literal>, d: <its payload> }` (or `{ t, re?, now, d }`), built by one helper for each direction. One `safeParse` of the parsed JSON gives a value that narrows on `t` to its own `d`. The alternative, an envelope schema and a table of payload schemas by `t`, needs two parses and a cast.
- **`readClientFrame(value)`** wraps that for the server and answers the one question the union cannot: which command to answer when the frame is refused. It gives the message; or `{ ok: false, id }` for any JSON object with a usable `id` (text of 1 to 64 characters), whatever else is wrong with it (no `t`, an unknown `t`, no `d`, a `d` that fails its schema): the answer is `BAD_MESSAGE` with `re`; or `{ ok: false }` when there is no `id` to answer (`BAD_MESSAGE` without `re`; contract section 3, as corrected after review round 1 of PR #42). `ClientEnvelope` and `ServerEnvelope` are exported as the envelopes alone: a client that gets a `t` it does not know reads the envelope and ignores the message.
- **Unknown keys are dropped everywhere**: in `d` (the task says so), in the envelope and in every object the protocol defines. A later additive field then breaks no reader of version 1, and nothing a sender adds is passed on (a `seat` on `act`, a `text` on `chat.send`). The generated JSON Schema documents describe the same thing: they are generated for input, so no object is closed with `additionalProperties: false`.
- **What is the game's stays `unknown`**: `view`, `events` (a list of unknown), `action`, `options`, `outcome`, `detail` and `mine` (contract section 10). Such a key must be present where the contract does not mark it optional, and its value is passed through untouched, `null` included.
- **`re` is on `ack`, `err` and `pong` and on no other message** (contract section 3, ruled in review round 1 of PR #42). It is required on `ack` and on `pong` (the one answer to a `ping`, which gets no `ack`) and optional on `err` (a frame without a usable `id`). The other eight server messages define no `re`, so one that arrives is dropped like any unknown key. `ServerEnvelope` keeps it optional.
- **An optional field is left out, never `null` or `undefined`** (section 10): the optional fields (`re`, `startsAt` on `match.step`, `turnMs`, `reason`, `clockPreset`, `spectatorsAllowed`, `firstTurnMs`, `matchCapMs`) use Zod's `exactOptional`, which also gives the same TypeScript type as the engine's under `exactOptionalPropertyTypes`.
- **Limits**, each a named constant, so that a schema does bounded work on a 16 KB frame (`MAX_FRAME_BYTES`): `ID_MAX` 64 for every identifier (the command id of section 3, and by the same number user, game, bot and match ids, handles and preset keys); `TEXT_MAX` 1024 for text the server or a game writes (`message`, `reason`, a bot's `label`); `MAX_SEATS` 8 for every list of seats, players, clocks and seat states, and `MIN_SEATS` 2 with it for a `seatCount` (a table has 2 to 8 seats; review round 1, finding 9); `ROOM_CODE_MAX` 16 for a room code; `URL_MAX` 2048 for an address (now also in contract section 10). Whole numbers are JSON-exact (`z.int()`), times and steps are not negative. No client message carries a list of the protocol's own; the game's values are not walked at all. Two lists have no limit because their length is the game's or the match's: `events` in `match.step` and `steps` in the replay; both are only ever sent by the server.
- **Formats stated elsewhere are checked**: the seed is 64 lower-case hex characters (002 engine contract), the ticket 43 base64url characters (32 bytes; contract section 2). A match id, a room code and a handle are held only to their length here: their alphabets belong to T002, T003 and 003.
- **Quick phrases**: `gl`, `wp`, `moment`, `thanks`, `oops`; the list is now stated in contract section 8.
- **The HTTP error body is `{ code, message, detail? }`**, 003's body (`apps/server/src/errors.ts`, 003's `contracts/http-api.md`), as contract section 1 now says. `code` is text, not a closed list, because these routes also answer with the codes of 003's layer: a caller without a session gets 003's `UNAUTHENTICATED`, which is not among the codes the room routes add (`ROOM_HTTP_ERROR_CODES`). With `ROOM_INVALID`, `detail` is a `RoomInvalidDetail`, `{ field }` naming one of `gameId`, `options`, `seatCount`, `clockPreset`; it is a named definition of the HTTP document.
- **The replay's records** (`MatchConfig`, `StepRecord`, `LeaveRecord`, with `ClockSpec`, `HostSettings` and `SeatLedger`) are written out in `http.ts` like the host's messages in `match.ts`, and `test/engine-fit.test.ts` holds all of them against the engine's types in both directions, with the same keys.
- **The JSON Schema documents** are a set of named definitions under `$defs` (one for each message and each shared object, named by a small registry in `src/names.ts`) with `$schema`, `title`, `description` and `protocol: 1`; they have no root schema, because a document covers several payloads. They use only `$ref` into their own `$defs`, `type`, `properties`, `required`, `items`, the length and range keywords, `pattern`, `const`, `enum`, `oneOf` for a union with a discriminator and `anyOf` for "or null". The file text has its keys in UTF-16 code-unit order at every level, two spaces, `\n` and one final newline, so Node and Bun on any system write the same bytes; `schema:check` runs the comparison under both.
- **`schema:check` also compares hashes** (contract section 10, as corrected). Section 11 of the contract has one line for each document, `- **Document `match.json`**: SHA-256 `<64 hex>``; the check computes the SHA-256 of each committed file and fails when it is not the recorded one, when a line is missing and when a document is recorded twice. `schema:generate` prints the lines. The comparison is `checkDocuments` in `packages/protocol/scripts/documents.ts`, tested in `test/schema-check.test.ts`; it is outside `src/` because it needs a hash function, and the source imports only zod.

## Choices made while building wave 3

Made by the implementer of wave 3 (T002, T003, T004, T009) where the documents left a detail open (AGENTS.md, Open details). Each is the lead's to overrule.

### Team tables in the lobby

- **Decision**: The lobby has two layouts and no command to choose a team: no teams, or two teams that alternate by seat (seat 0 in team 0, seat 1 in team 1, seat 2 in team 0, and so on). A player chooses a side by choosing a seat, and a seated player who asks for another free seat moves to it (see below). `tableTeams(entry, options, seatCount)` picks the layout: a game with `teams: 'ffa'` gets none, a game with `teams: 'teams'` gets the two teams, and a game with `teams: 'both'` gets the first of the two, in that order, that its `setup` accepts for the options (tried through the engine's `initialState` with a fixed seed). `start` copies each seat's team into `MatchConfig.seats[].team`, so the config has a team for every seat or for none, as `checkConfig` asks, and the layout the game's own `setup` accepted.
- **Rationale**: The lobby knows no game, so it cannot read the reference game's option `teams`. The engine contract gives a game no place to refuse a table before the match (section 13), and the reference game says which table its options need by throwing in `setup` (its rule R1); asking `setup` is the one game-neutral way to learn it. Protocol version 1 has no team command, and `LobbyState.seats[].team` already shows the side of every seat.
- **Limits**: Uneven sides come only from an odd seat count; three or four teams, which the reference game allows, cannot be made in a room. A game with both kinds of table that accepts either for the same options gets no teams. Options for which the game sets up neither layout are refused with `ROOM_INVALID` (field `options`), at creation and in `settings`.
- **Alternatives considered**: reading a member `teams` of the options (a convention about a game's options that the contract does not have); a team command in the lobby (a protocol change).

### A seated player may take another free seat

- **Decision**: `seat` from a seated player moves them to the free seat they ask for, in one step, and keeps the time they joined; asking for their own seat changes nothing and is accepted. The protocol's table names a visitor as the sender of `lobby.seat`.
- **Rationale**: With teams by seat this is how a side is chosen. Leaving and sitting again would lose the place in the order of joining, and for a host alone in the room it would close the room. The protocol has no code for refusing it either.

### What `settings` may change once players are seated

- **Decision**: Everything it could change before: the options, the pace and whether spectators may watch. Nobody is unseated. When new options change the table (teams on or off), every seat gets the team of the new layout and its occupant stays. A `settings` command is checked in full before any of it is taken, so one bad field leaves the lobby as it was. The seat count cannot change (protocol contract, section 4).
- **Rationale**: The seat count is fixed, so a seat always exists in the new table; unseating players for a change of variant would punish them for the host's click. Turning spectators off while spectators are connected is the room's to handle (wave 4); the lobby only holds the flag.

### Bot levels

- **Decision**: The levels a host can choose are the keys of the entry's `bots`, listed by `botLevels(entry)` from the weakest to the strongest (`strength` ascending), equally strong ones by their key. The lobby stores the key and the bot's `label`. A bot is put only on a free seat: changing a bot seat's level is clearing it and filling it again. Clearing an empty seat is accepted and changes nothing; clearing a player's seat is refused with `SEAT_TAKEN` (removing a player is `lobby.remove`).

### The idle limit

- **Decision**: `changedAt` is the time of the last accepted command that changed the lobby (a seat taken or given up, a bot, a removal, settings), and `closesAt` is `changedAt` plus 30 minutes. A refused command, a command that changed nothing and `tick` do not count as use. `tick` at or after `closesAt` in a waiting room answers `{ ok: true, changed: true, closed: 'idle' }` with the lobby's status `closed`; the seats, the host and `changedAt` stay as they were. Before that, and in a room that has started or closed, it answers with the same lobby and `changed: false`. Only `tick` closes an idle room: a command that arrives after `closesAt` but before the room's timer is carried out, and if it changes the lobby the room lives on.
- **Rationale**: FR-006 and data-model.md (`matches.lobby_changed_at`, "closes 30 minutes after it, also across a restart"): the stored time and the rule give the same answer after a restart.

### Smaller ones

- **A room closed without a match answers every command** with `ROOM_INVALID` and `detail: { closed: 'empty' | 'idle' }`: the protocol has no code for it, and the room closes the connections anyway.
- **The host cannot remove themselves** (`ROOM_INVALID`, `detail: { field: 'userId' }`): the host leaves with `lobby.leave`, which passes hosting on.
- **`start` with a seed or host settings the engine refuses** answers `ROOM_INVALID` with `detail: { config: <the engine's code> }` and stays in the lobby; both come from the caller, never from a player.
- **Hosting passes** to the remaining player with the earliest `joinedAt`, the lower seat first when two joined in the same millisecond. Bots never host and do not keep a room open.
- **`ROOM_TOOL_GAMES`** is on only for the exact value `1`; any other value is off, not an error, so a mistyped value fails towards the live site's behaviour.
- **`normaliseRoomCode`** drops every white-space character and hyphen, and upper-cases the letters a to z only, so no other character becomes a letter of the alphabet.
- **`makeRoomCode`** takes a byte source (a function), not a fixed number of bytes: it reads 5 bits of a byte and draws again for the one value of 32 without a character, which needs more bytes now and then.
- **fast-check** is a development dependency of `packages/platform` (the same version the property kit uses) for the lobby's property test.

## Choices made while building wave 2

The match tables and their migration (T007). The data model names the columns; these are the details it left open, decided against what is built.

### A started match has no empty seat: two triggers

- **Decision**: A `match_seats` row may have neither `user_id` nor `bot_id` while the match is `waiting` (the lobby of wave 3 holds every seat, the empty ones too) and never both (the check `match_seats_one_occupant`). Once the match is `countdown`, `running` or `finished`, every seat row of it has exactly one. That rule reads two tables, which a check constraint cannot, so two triggers hold it, written by hand at the end of `0002_matches.sql`: `matches` refuses one of the three statuses while a seat row of the match is empty, and `match_seats` refuses an empty row, inserted or updated, for a match in one of them. Both answer as a check does (SQLSTATE 23514, constraint name `match_seats_occupied_once_started`). The seat's trigger locks the match row (`FOR SHARE`), so a start and a seat change in two transactions at once cannot each miss the other.
- **Rationale**: T007 asks for a database test of "exactly one of `user_id` and `bot_id` once the match has started", and the data model says "at start", so empty rows before the start stay possible. `aborted` is left out: a waiting room that closes is aborted with whatever seats it had.
- **Not held by the database**: that a started match has a row for each of its `seat_count` seats, and that a seat number is below `seat_count`. The data model does not say that an empty seat has a row at all, so persistence (T008) may store only the occupied ones before the start; the lobby's `start` already needs every seat occupied.
- **Cost**: the generator does not know triggers. `drizzle-kit generate` neither writes nor drops them, so a later migration that changes the rule writes its own SQL.

### Nothing is removed along with something else

- **Decision**: No reference of the five tables cascades: `match_seats.user_id`, `matches.host_user_id` and every `match_id`. Removing a user who holds a seat or hosts a room is refused, and so is removing a match that has a seat, a step, a leave or a snapshot.
- **Rationale**: The data model says nothing about deleting. A `user` row is never removed (003 keeps a tombstone, research R7 there), so the question does not arise in normal running, and `profiles.user_id` already refuses the same way. A match with rows under it is what 005 settles and replays from; a stray delete should fail, not take the record with it.
- **`removed_user_ids`** is a plain list of ids, not references, as the data model's `text[]` says.

### Nullability and defaults the data model leaves unsaid

- **Not null with `now()` as the default**: `matches.created_at`, `match_snapshots.created_at`.
- **Not null, no default** (the writer says which): `matches.status`, `matches.spectator_delay_steps`, `matches.lobby_changed_at`, and `match_steps.batch`, `match_steps.seats`, `match_steps.resolved_at`, `match_snapshots.host_state`, which the data model lists without a rule and which a row is useless without.
- **Nullable**: `matches.started_at`, `matches.ended_at`, and `match_seats.joined_at`, which is null for an empty seat as `LobbySeat.joinedAt` is.

### Checks beyond the three the task names

Each restates a rule the data model gives in words, so that a write that breaks it fails wherever it comes from:

- `matches.seat_count` is 2 to 8 (the game's own limits stay the lobby's); `matches.seed` is 64 lower-case hex characters (002's data model says lower case); `matches.room_code` is 6 characters of the room alphabet, the same set as `ROOM_CODE_ALPHABET`; `matches.step` and `matches.spectator_delay_steps` are not negative.
- `match_seats.controller_final` is `human`, `autopilot` or `bot`; `match_seats.left_how` is one of the three ways of leaving, as `match_leaves.how` is.
- `match_steps.step` is at least 1; `match_leaves.step` and `match_snapshots.step` are not negative. That steps have no gap, and that snapshots fall on 0 and every 25, is the writer's to hold (`persistStep` in T008, the host's `snapshotEvery`).
- Not checked: the form of `matches.id` (26 characters), `end_reason`, `placement`, `team`, `left_at_step`, `missed_total`, and anything inside a JSON column.

### Smaller ones

- **The room code's index** covers `waiting`, `countdown` and `running`, as the data model says (R12 says the same since the review of PR #44).
- **`matches.next_deadline_at`** has a plain index over every row; most rows of a finished match hold null there, and a partial index can replace it when the table is large enough to matter.
- **The JSON columns are untyped** in `packages/db` (`unknown`): the package does not import the engine. The server's persistence gives them their 002 types.
- **The tests of `0001_accounts`** now run that migration from a copy of the folder cut after it, so they keep describing 003's tables alone; the helpers both schema tests use moved to `packages/db/test/helpers/schema-facts.ts`.

## Choices made while building wave 4

The room (T008, T015, T017, T018, T050, T053), recorded by its implementer where the documents left a detail open (AGENTS.md, Open details). Each is the lead's to overrule.

### Persistence

- **Over the platform's database handle, with Drizzle.** `createMatchPersistence(database)` takes 003's `DatabaseHandle`, so a match's writes share the pool and the transactions of the rest of the server. The server now lists `drizzle-orm` (0.45.4, the version `packages/db` and `packages/platform` use) beside the four workspace packages it needed; nothing new is installed.
- **What the database is asked to hold, and what persistence holds.** `persistStep` moves `matches.step` from `n - 1` to `n` in the same transaction as the insert, and refuses (`STEP_OUT_OF_ORDER`) when the stored step is not `n - 1` or the match is not open: a gap, a repeat and a step after the end fail and change nothing. `finish` and `abort` change a match only while it is open (`countdown` or `running`; `abort` also `waiting`, for a game whose `setup` failed at the start) and answer `{ written: false }` otherwise, whatever the second result says. `persistLeave` and `snapshot` insert with `ON CONFLICT DO NOTHING`.
- **A match counts as `running` from its first stored step**, not from the end of its countdown. Ending the countdown writes nothing in the host contract, and `resumeHost` cannot tell a countdown from an open first decision either (host contract, section 11), so a match whose first decision is open but unresolved stays `countdown` in storage.
- **`matches.next_deadline_at`** is the `at` of the last `schedule` in the same effect list as the `persistStep` (and as the start's snapshot); `null` once the match has ended.
- **Seats are written whole.** `saveLobby` and the start empty every seat row of the match and fill them again in one transaction, so a player moving to a lower seat never holds two rows at once for the unique index on the user. The start locks the match row first and refuses (`NOT_WAITING`) unless the room still waits; the migration's trigger then refuses a start over an empty seat, and the transaction leaves nothing behind.
- **A closed waiting room** is `aborted` with the lobby's reason (`empty` or `idle`) in `end_reason`.
- **A room code taken by another open room** is `createRoom`'s answer `{ ok: false, reason: 'CODE_TAKEN' }` (the partial unique index), so the route (T021) draws another code.
- **Nothing secret comes back in a sendable type.** `load` returns the public columns plainly and the snapshot, the later steps and the leaves inside `ServerOnly`: `reveal()` gives them to the room and recovery, `JSON.stringify` throws on it (so no JSON response or socket frame can carry it), and printing it shows `[server-only]`. No other function returns anything but `{ ok }` or `{ written }`.
- **The preset name and the fault (migration 0003, approved by the lead on PR #46).** `matches.clock_preset` (text, null only for rows made before 0003) is written by `createRoom`, `saveLobby` and the start, and returned by `load`. `matches.end_fault` (jsonb `{ fn, message }`, null unless a `game-fault` abort) is written once by `abort` with the status; it is server-only like `seed` and `result`, and nothing reads it back: `load` does not return it, no route reads it, and the room logs the fault's `fn` only.
- **`load` also returns how a match ended** (`endReason`, `endedAt`), so a room rebuilt after a lost answer can end as storage has it (below).

### The room

- **The room holds the lobby commands too.** `MatchRoom` answers `sync`, every `lobby.*` command, `start`, `act`, `resign` and `reclaim`, and remembers the last 32 lobby command ids of each identity; the gateway (T022) parses frames and hands the room `RoomConnection`s and parsed commands, and answers `ping` and chat itself. Its interface: `join` (answers with the role, or `SPECTATORS_OFF` / `ROOM_CLOSED`), `leave`, `command`, `tickLobby` (the lobby's idle check, for T064's timer), `cancel` (the host's `cancel`), `settled` and `dispose`.
- **A lobby change is stored before it is answered**, then every connection gets `lobby.state`. A room that closes is stored as closed, then `lobby.closed` goes out and every connection is closed with 1000.
- **The start.** The seed is drawn only when the host of a waiting room sends `start`. The start is answered once the start is stored (seats, seed, status, the step-0 snapshot), before the host's first `match.step`; clients then switch from the lobby to the match on that `match.step`, as section 5 of the protocol says, not on a `match.sync`. With spectators off, the visitors are closed with 1000 at the start, and a spectator who joins later is turned away (`SPECTATORS_OFF`).
- **A failed write is rebuilt once, in place.** The rest of the effect list is dropped, the match is loaded, `resumeHost` runs at the current time, its effects are carried out, every seat with a connection is reported up again, the spectator feed drops what the undone decision showed (`rewind`), every connection gets its picture, and a command that had not been answered, or a `cancel`, is fed to the rebuilt host so that it gets its one answer (a `cancel` whose `abort` failed is not lost). A seat whose connection is joining while its `conn` input fails a write counts as connected in the rebuild. Storage decides whether the match is over: a write can be stored with its answer lost, so a match stored as `aborted` (a cancel or a game fault, which `resumeHost` does not repeat) is ended from storage with the stored reason, and one stored as `finished` by the `finish` that `resumeHost` repeats; either repeated write changes nothing. A submission already acknowledged before the failed write is lost with the step; the client sends it again when its `match.sync` shows `mine: null` (protocol, section 7). If the rebuild fails too, or a write of the lobby or of the start fails, the room gives up: every connection is closed with 1012, the room reports `failed`, and the match is taken up from storage (T047).
- **One connection cannot stop the room.** A connection whose `send` throws is logged (`connection_failed`, the error's kind only), closed with 1012 and dropped, and its seat is reported down if that was its last connection; one whose `close` throws is logged. No input's promise rejects: a fault of the room fails the room, and a log or a manager callback that throws is ignored.
- **`dispose()` is final.** After it no input is taken (a queued one included), no timer is armed and no bot answer is fed.
- **Remembered lobby answers** are kept per identity (32 each), for the seated only once the match has started (spectators' commands are refused the same way every time and are not counted), and for nobody once the room has closed, ended or failed.
- **Checkpoints are written in the background.** A snapshot after step 25, 50 and so on is not awaited (host contract, section 10: durable before nothing); a failed one is logged as a warning.
- **Bot answers carry a generation.** After a rebuild or a stop, an answer to an older `runBot` is dropped; the rebuilt host asks again. The bot gets a copy of the effect's view.
- **Spectators always get their picture from the feed**, also with a delay of 0, where it equals the host's `hostSync` for `'spectator'` (the test compares them). A `locked` or `seat` message for spectators is held with the room's last stored step.
- **Logs** carry the match id, a seat or a step, a reason or code, and the kind of an error, never an error's text: a database error quotes its parameters, and a game's error can quote hidden state.

### Spectator delay after a restart (for wave 7)

The held messages live in memory. A room rebuilt in place keeps them; a room recovered on boot (T047) starts a new feed from the resumed host, whose picture is the live one, so a delayed spectator of a recovered match could see up to `delay` steps early. T047 should start such a feed from the picture of `delay` steps back (rebuilt from the stored steps) or hold the spectators' picture until `delay` steps have resolved.

## Choices made while building wave 5

Made by the implementer of wave 5 (T016, T023 to T026, T030 to T032, T036, T039, T043, T060; 2026-12-17) where the documents left a detail open (AGENTS.md, Open details). Each is the lead's to overrule. Nothing here changes the protocol: every item is the client's own behaviour inside version 1.

### The connection as a store

- **A plain store, not runes.** `createMatchConnection` in `packages/ui-kit/src/match/socket.ts` gives an object with `subscribe` (the Svelte store contract), `get` and one function for each command. The file is a `.ts` file as the task names it, so it holds no `$state`; a component reads it as `$connection`. It also runs without Svelte, which is how its tests drive it.
- **Everything outside it is handed in:** `fetch`, a function that opens a socket, the device's clock, the random source and the id maker, each with the browser's own as the default. The tests hand in fakes; the timers are the globals, faked by Vitest.
- **Every frame is checked against the protocol's schemas, in every build.** An inbound frame is parsed with `ServerMessage` and a command is built through `ClientMessage`; a frame that fails is ignored (inbound) or answered locally with `BAD_MESSAGE` and not sent (outbound). R6 asked for this in development builds only. Importing any value of `@chosen8/protocol` (`SUBPROTOCOL`, `QUICK_PHRASES`) already loads zod and every schema, because the package builds them when it is imported, so the check costs no extra code; and the package has no build flag a plain `.ts` file could read. The cost is zod in the page's bundle. If that weight matters later, the protocol package needs an entry point with the constants and the types alone.
- **A command returns a promise that settles on its one answer:** `{ ok: true }` on `ack`, `{ ok: false, code, local: false, error }` on `err`. The client answers by itself, with `local: true` and without sending, in these cases: a connection without a seat asking `act`, `resign` or `reclaim` (`SEAT_NOT_CONTROLLED`), `act` outside a running match (`NOT_RUNNING`), a chat phrase that is not one of the list or a frame that fails its schema (`BAD_MESSAGE`), and a visitor asking to chat (`NOT_SEATED`). A command whose connection ends for good before an answer gets the client's own code `DISCONNECTED`.
- **Command ids** are six random bytes in hex chosen once for the connection object, a hyphen and a counter (for example `a41f09c27be3-17`): unique within the page and across its reconnects, and 64 characters are never reached.

### The picture

- **`match.step` for a connection that holds no match picture** (it sat in the lobby when the host pressed start) cannot be applied: the step message has no `you`, no `players` and no `seats`. The client sends `sync` and takes the `match.sync`. This costs every lobby connection one round trip at the start; a room that sent `match.sync` to each connection at the start would save it, and the client would work unchanged.
- **A step is applied** when it is the held step plus one, or the held step again (the first decision opening after the countdown). Then `locked` and `mine` are emptied for a new step and kept for the same one. Anything else sends one `sync`; while that `sync` has no answer no second one is sent, and nothing of the skipped messages is applied.
- **`match.locked` for a later step** also sends `sync`; for an earlier step it is ignored.
- **A second tab.** `match.locked` that names this connection's own seat, while the connection holds no submission and has sent none for this step, sends `sync`: contract section 5 says that `sync` gives the other tab `mine`.
- **An acknowledged `act` is shown as `mine` at once,** without a `sync`: the `ack` says the server holds it. `sync` would say the same.
- **The phase after a step.** A step message with `startsAt` is the countdown; one without is `running`. The match is `finished` or `aborted` only by `match.end` or a `match.sync` that says so.
- **`match.end` gives the ranking; `match.sync` does not.** A connection that gets its first picture of a match already `finished` has `end` but no outcome until the stored `match.end` follows it (contract section 5, ruling on PR #45). The client takes that `match.end` like any other and shows the ranking; between the two messages the shell says that the match is over, without a ranking.
- **What the last step added** is kept beside the picture: `events` (for the board) and `timedOut` (for the seat bar). A `match.sync` has neither, so they are empty after one, except that `timedOut` is kept when the step is the one already held.
- **Chat:** the last 50 lines are kept in memory. The channel follows the role: a player sends to `players`, a spectator to `spectators`, a visitor to none.

### Reconnecting

- **Delays** (contract section 7 as amended by the ruling on PR #45): the base `b` is 0.5 s and doubles up to 10 s; each delay is drawn uniformly from [max(0.5 s, b/2), min(10 s, 1.5·b)], so none is under 0.5 s or over 10 s. After close code 1013 the client waits at least 5 s, and after a `429` from `connect` at least what `Retry-After` names (seconds or a date; no upper bound of the client's own is put on it).
- **The delays start over** only after a connection has stayed open 10 s (the same ruling), not when a picture arrives: a server that accepts, sends a picture and closes does not get a retry every half second.
- **`connect` answers that end the connection for good:** 401 (no session), 403 (`SPECTATORS_OFF`, or any other 403 as "refused"), 404 and 409 `MATCH_OVER`. Any other answer (429, a 5xx, a body that is not a ticket) and a failed request are tried again with the next delay.
- **A close with 1000** ends the connection only after `lobby.closed` or `match.end`; any other close, 1000 included, reconnects.
- **What is sent again:** every command without an answer, in the order given, with its id, also the lobby's. Not sent again: a `sync` and a `ping` (the server sends the picture after the upgrade, and a ping's round trip is meaningless on another socket); `chat.send`, which is settled with the local code `DISCONNECTED` when the socket is lost and is refused the same way while there is no open socket; and the command a 1009 close answered, settled with the local code `TOO_LARGE` (the largest command sent on that socket without an answer is taken to be the one, since the close names none). A frame over 16 KB is never sent. A command other than chat given while the socket is down is kept and sent when it is back.
- **A dead socket.** A `ping` without a `pong` or an `err` within 20 s means the connection is dead (contract section 7): the client lets go of the socket and reconnects, without waiting for the browser to notice. A socket that dies right after an answered ping is therefore noticed up to about 40 s later. An answer to a ping that the client cannot read still counts as an answer, and gives no clock sample.
- **The resent `act` after a restart** (contract section 7) is sent once for each `match.sync` that shows `mine: null` for its step while the match runs, never beside itself, and no more once the server refuses it or the step moves on.
- **The acknowledged `act` is kept apart from one in flight** (review of PR #45): in a revisable decision a second `act` that is refused does not lose the first, which is what a restarted server is sent again. While a later `act` of the step is still unanswered the older one is not sent after it (it would replace it); it goes out only if the later one is refused.
- **An answer the client cannot read** (an `err` with a code added later, a payload of another shape) settles the command its `re` names: with the code as sent when it is a string, else the local code `UNKNOWN`.
- **The clock estimate starts over** when the next ticket's socket URL differs from the last one: another node, another clock.

### The clock

- **The estimate is the mean of the last five samples.** "Smoothed" in the contract could also be a median or the sample with the shortest round trip; the mean is the plainest reading and meets SC-006 with room: one sample is wrong by half the difference of the two legs, at most 200 ms for a 400 ms round trip.
- **Before the first `pong`** the offset is a guess: the `now` of the latest server message minus the device's time when it arrived. It ignores the travel time and is dropped at the first sample. Without it the first clocks of a page would be drawn with the device's own time for up to a round trip.
- **`ping` is sent when the socket opens** and every 20 s after that; `t0` is the device's clock in epoch milliseconds, the same clock the offset is applied to.
- **A clock shows whole seconds, rounded up,** so it reads 0:00 only when the time is gone. The shell draws four times a second.
- **A seat that has answered shows no clock:** the client cannot know when its clock stopped, only that it did.

### The parts of the page

- **The shell is given the board as a component** (`board` prop) and the bot levels and the game's lobby settings by the page; it imports no game. `GameBoardProps` in `packages/ui-kit/src/match/types.ts` is the contract between the shell and any game's board: the view untouched, the seat (null for a spectator), who sits where, the decision, `locked`, `mine`, the last events, whether this connection may act, and `onaction`. `mine` is passed as null for a connection without a seat whatever the server sent.
- **The lobby is in the kit** (`Lobby.svelte`): the code, the seats, sitting and leaving, and for the host the bots, removing a player and the start. The copy-link button and the game's settings (variant, pace, spectators) are the page's (T027); the shell takes them as a snippet.
- **`SeatControls.svelte`** holds what T043 asks of the shell for a player's own seat (take back control, resign with its confirmation, the notices after a forfeit, a no-show and a resignation), as its own component so that each state is rendered in a test.
- **Seat symbols:** eight plain shapes (circle, square, triangle, diamond, cross, hexagon, ring, bars), one path each, drawn in `seats.ts`, white on the seat's colour. The colours are the first eight backgrounds of the avatar palette, which 003's tests already hold to a contrast of 4.5 against white. Icons (bot, person, autopilot, left, check, hourglass, clock, eye, dots) are drawn in `Icon.svelte`. No library.
- **The look** is what `apps/web` has today: the system font, the page's own colours, 1 px borders, pill-shaped marks, 48 px targets. The only colours set are the seat symbols'. States are told by words, icons and border weight.
- **The final ranking is a table** with the place in words ("2nd") and the word "shared" on every row that shares its place.

### The reference game's board

- **Choosing a card and placing the bid are two steps:** the hand is a group of radio buttons in a form with one submit button. The browser gives the keyboard handling (Tab into the group, arrows inside it, Enter to submit), and in the sequential variant, where a bid is final, a slip of the finger does not bid.
- **The board previews a bid with the game's own `validate`** on its own view before sending (R10), and shows the game's refusal in its own words.
- **Who has bid** comes from `locked` in the sealed variant and from the view's `hasBid` in the sequential one, as RULES.md says.
- **It reads the view only.** The step's events are passed to it and not used: every finished round is in the view.

### Tests without a browser

- **Component tests render on the server.** The repository has no DOM library and none was added. `packages/ui-kit/vitest.config.ts` and `games/refbid/ui/vitest.config.ts` add a ten-line Vite plugin that compiles `.svelte` files with the Svelte compiler for server rendering; a test renders a component with `svelte/server` and reads the markup (names, words, roles, which elements are native controls). `@chosen8/ui-kit/testing` holds the helpers for both packages.
- **What this cannot test:** anything that happens after a click or a key press in a mounted component (the confirmation opening, the radio group changing, the shell's ticking). The logic behind each is in the connection and in plain functions, which are tested; the wiring is for the page-flow tests of T028 onward.
- **Target sizes and reduced motion** of the board are tested on its style sheet's text: every target's minimum size, and that every transition sits inside `prefers-reduced-motion: no-preference`.

### Workspaces and checks

- **`packages/ui-kit`** now has Svelte components, so it is checked with `svelte-check` (which also checks its `.ts` files) with the DOM library, like `games/conquest/ui`; the root `typecheck` runs that in place of `tsc -p packages/ui-kit/tsconfig.json`. It gained `@chosen8/protocol` as a dependency and `svelte`, `svelte-check` and `typescript` as development dependencies, at the versions the other Svelte packages use.
- **`packages/games-registry`** keeps `tsc` for everything but `src/ui.ts` and its test, which are checked by `svelte-check` with their own `tsconfig.ui.json`: checking the interface entry point means following the import into a game's Svelte code, which the registry's server-side check must not do. It gained `@chosen8/refbid-ui` as a dependency and the same three development dependencies.
- **`bun.lock`:** the new workspace block and link line of `games/refbid/ui`, the added dependencies in the blocks of `packages/ui-kit` and `packages/games-registry`, and for each of the three the two entries bun writes for a workspace's own `svelte-check` and `typescript` (the same versions and hashes as the existing ones of `apps/web`). No version of anything changed.

## Choices made while building wave 6

Made by the implementer of wave 6 (T010 to T014, T019 to T022, T029, T041, T042; 2026-12-17) where the documents left a detail open (AGENTS.md, Open details). Each is the lead's to overrule. Nothing here changes the engine contract, the host state machine, the protocol's schemas or a migration.

### Routes and tickets

- **The room link** is `{first of ALLOWED_ORIGINS}/r/{code}`, and the socket URL is `ws(s)://{host of the same origin}/ws/m/{NODE_ID}/{matchId}`: the first allowed origin is the site's public origin, which a reverse proxy forwards to the server.
- **What a room request is checked against, in order:** the JSON, the protocol's `CreateRoomRequest` (a failure on one of `gameId`, `options`, `seatCount` or `clockPreset` is `422 ROOM_INVALID` naming it; any other is `400`), the game being one a room may be made for (`roomEntryOf`, with tool games under `ROOM_TOOL_GAMES`), a handle (an identity without a profile is `403 FORBIDDEN`), then `createLobby`. Only then is the room counted: a refused request never uses up the hour's ten rooms.
- **A code lookup is counted before the code is read**, with one bucket per identity (`user:<id>`) and one per client address (`ip:<address>`, the address as the session middleware gives it, an IPv6 address as its /64), both taken or neither (`takeAll`). A malformed guess costs as much as a good one, and gets the same `404 ROOM_NOT_FOUND` body as an unknown code or a closed room.
- **`connect` is limited** (review of PR #48, finding 3, overruling the first choice here): `matchConnect`, 30 a minute, counted per identity (`user:<id>`) and per client address (`ip:<address>`) through `takeAll`, before the match id is read. Past it `429 RATE_LIMITED` with `Retry-After`; a limiter that cannot count is `503 UNAVAILABLE`; a request without a client address is `CLIENT_ADDRESS_MISSING`. The numbers are in `DEFAULT_LIMITS`.
- **The ticket is bound to its session** (finding 2): it stores the session id and when the session ends as storage has it at `connect` (`expires_at`, and for an account also 30 days after its last use). A session that is gone by then gets `401 UNAUTHENTICATED` and no ticket.
- **`connect` answers** `404 MATCH_NOT_FOUND` for an unknown match (and for an id over 64 characters, without a query), `409 MATCH_OVER` for one that has finished, was aborted or whose room closed, `403 SPECTATORS_OFF` for someone without a seat once a match without spectators has started, `403 FORBIDDEN` for an identity with no handle yet, and `503 UNAVAILABLE` when the room cannot be had or Redis cannot store the ticket.
- **The ticket stores the handle** with the identity and the match, so the upgrade reads nothing from PostgreSQL. A handle changed in the 30 s between `connect` and the upgrade shows on the next connection.
- **The 30 s are held twice**, by the key's expiry and by the `expiresAt` stored with it, so a ticket whose key outlived its expiry (a restored Redis) is still refused.

### The upgrade and the socket

- **Refusal order:** not an upgrade `426`; another node's path `404`; an origin outside the list `403` (no `Origin` at all is let through on the ticket); `chosen8.match.v1` not offered `400`; not exactly one `ticket.` entry, or a ticket that is unknown, used, expired or for another match `401`; Redis down `503`; a match this node cannot hold `404` (`503` when storage or Redis failed). The origin and the subprotocol are checked before the ticket, so those refusals do not spend it. A log line names the status, the reason and the match, never the ticket.
- **The selected subprotocol.** Bun's `server.upgrade` echoes the first offered protocol (probed: a client offering the ticket first got the ticket back), so the Bun adapter now passes `Sec-WebSocket-Protocol: chosen8.match.v1` itself, and the Node adapter selects it in `handleProtocols`. The runtime adapter gained `upgradeWebSocket(c, events, { protocol })` and `bufferedAmount(ws)`, and the socket limits are set where each runtime takes them: 16 KB (Bun's `maxPayloadLength`, Node's `maxPayload`, which closes with 1009 by itself) and per-message deflate on. Both runtimes' limits are tested by T012.
- **Which frames count as bad:** a binary frame, text that is not JSON, and JSON without a usable `id`: the frames that can only be answered without `re`. A frame with an `id` that fails the schemas is answered `BAD_MESSAGE` with its `re` and is not counted; it is counted as a command instead.
- **The command limit** is a sliding second per socket over every frame with an `id`, `ping` included; `retryAfterMs` is the time until the oldest of the twenty is a second old.
- **`chat.send`** before the start and after the end is `NOT_RUNNING` (ruling on PR #45); during the match it is `BAD_MESSAGE` until T059 gives the gateway its chat handler.
- **At most 5 sockets per identity per match** (finding 3), counted in this process from the redeemed ticket until the close. `connect` answers `429 RATE_LIMITED` with `Retry-After: 1` when the identity already has 5 to a match this process holds (contract section 1), and the upgrade counts again: a 6th is `429` before the upgrade, so its ticket is spent. An upgrade that never opens gives its place back after 10 s. Across nodes the count is per node; a match is held by one node, so this is the whole count.
- **A socket lives no longer than its session** (finding 2). 003's routes call a hook (`sessionsEnded(userId)`, given to `authRoutes` and `meRoutes`) after a sign-out, a single or all sessions revoked, signing the other devices out, a password change, a password reset, a guest's upgrade (which replaces the guest's session; ruling in round 2 of the review: the client answers 1008 by asking `connect` again with its new session) and account deletion once its route exists. A reset finds its account from the link before the library uses it up (`Auth.resetLinkAccount`, through the library's own lookup of the hashed identifier), so only that account is looked at. The hook reads that account's sessions with a socket on this node again in one query (`RoomQueries.sessionsEndAt`, `WHERE id IN (...)`) and closes the sockets of those that are gone or past their end with 1008. A command that comes after the end known at `connect` has the session read again first (later frames wait for it, in order): still there, its new end is kept; gone or past, 1008; unreadable, 1013. Sessions ended on another node are T048's.
- **Bun never echoes an offer** (finding 5): the Bun adapter always passes the `Sec-WebSocket-Protocol` header, empty when the route names no protocol or the client did not offer it, and Bun then writes none. Probed on both runtimes by `test/runtime-protocol.test.ts`.
- **Log lines carry at most 64 characters of a match id** (finding 6), as many as `connect` accepts.
- **A spectator that cannot keep up:** after each message sent to a connection whose last picture showed no seat, in a room that has started, more than 1 MB unsent closes it with 1013. A player's socket is T037's.
- **A connection the room turns away** (`SPECTATORS_OFF` after the start, or `ROOM_CLOSED`) is closed with 1000, or with 1012 when the room failed, so the client comes back and the next connection takes the match up again.

### The rooms of a process

- **Leases** are `room:{matchId}` with this node's `NODE_ID`, taken and renewed by Lua scripts that act only for the holder, renewed every 5 s for 15 s. `matches.node_id` mirrors the lease for inspection; a failed mirror write is logged and changes nothing.
- **A lost lease is only logged** (`lease_lost`); dropping the room without writing is T048's.
- **A room whose match ended stays 60 s**, so a connection that is already on its way (a reconnect) still gets the picture and the stored `match.end`; `connect` already answers `MATCH_OVER`. When it goes, the connections still open are closed with 1000 (finding 1). A room that closed without a match, or failed, is dropped at once and its lease released.
- **A new room's lease is taken before its rows are written** (finding 4): with Redis down nothing is stored, the room creation answers `503 UNAVAILABLE` and the hour's room token is given back (`takeRefundable`); a failed write gives the lease back.
- **Taking a match up from storage** (a room that failed, or a match whose lease is free): a waiting room is made from its rows (`loadLobby`: `matches`, `match_seats`, the players' profiles and the bots' labels); a started match by `MatchRoom.resume`, which runs `resumeHost` over the newest snapshot, the later steps and every leave, as the room's own rebuild does, carries out its effects and starts a new spectator feed. Two connections at once share one attempt.
- **What T047 adds:** the boot scan for open matches whose lease is free, feeding the stored pending submissions again (T038), and the steps a delayed spectator had not yet been shown when the old room went: a resumed feed starts from the match as it stood `delay` steps back (or from the seats only when the newest snapshot is later than that) and shows nothing newer, so the step messages between that step and the resumed one are not sent; the next ones are, `delay` steps late.
- **`main.ts` starts the server through `start.ts`** (`startServer(env, overrides)`), so the live tests' entry (`test/live/entry.ts`) runs the real server with three things of its own: short host settings, a `test-fast` pace for the reference game, and a persistence that waits before each step and leave. `main.ts` still loads the environment before anything else.

### Tests

- **The live tests** start the real server on `TEST_RUNTIME` from `test/live/entry.ts`, over a scratch PostgreSQL database and the run's Redis. Each identity is a made-up guest from an address of the documentation range, so the per-address limits of a local Redis that outlives a run never meet.
- **A visitor's `act` in a waiting room is `NOT_RUNNING`,** as section 6 of the contract says for any match command while the room waits; T014's text says `SEAT_NOT_CONTROLLED` for a visitor. A spectator's `act`, `resign` and `reclaim` in a running match are `SEAT_NOT_CONTROLLED`. The test follows the contract.

## Choices made while building wave 7

Made by the implementer of wave 7 (T034, T035, T037, T038, T045 to T048; 2026-12-18) where the documents left a detail open (AGENTS.md, Open details). Each is the lead's to overrule. Nothing here changes the engine contract, the host state machine, the protocol's schemas or a migration.

### Liveness and backpressure (T037, T035)

- **A silent socket is closed with 1008.** Section 7 of the contract says the server closes a connection that has sent nothing for 40 s, without naming a code; section 1 lists 1008 for policy. Every frame counts, a bad one included. The close is logged as `socket_closed` with the reason `silent`.
- **The runtimes' own idle timeouts are a second net, at 60 s.** Bun takes `idleTimeout` in seconds (8 to 960) and closes a socket that has sent nothing, pings and pongs included; Node's `ws` has none, so the Node adapter pings every socket every 30 s and terminates one that has answered neither that ping nor anything else since the last one. A client that vanished without a close is therefore let go after at most 60 s on both, even if the gateway's own rule were to fail. `test/runtime-buffer.test.ts` probes both on the real runtimes (with 1 s on Node and Bun's least, 8 s), together with `bufferedAmount`: a socket whose reader has stopped reports more than 1 MB unsent on both, and 0 again once it reads.
- **A player that falls behind.** After each message sent to a player's socket, in a room that has started, more than 1 MB unsent puts the socket in a lagging state: further match messages are dropped there (answers, `ack`, `err` and `pong`, still go out, so the client's commands are settled), the buffer is read every 100 ms, and once it is at 16 KB or less the room sends that socket one `match.sync` (`MatchRoom.resync`), after which messages flow again. Waiting for the buffer to drain before the `sync` keeps the `sync` from joining the queue it replaces. Logged as `socket_behind` and `socket_resynced`. A spectator is still closed with 1013 (wave 6). A waiting room is not held to the rule: its messages are small and few.

### The pending store (T038)

- **Written before the `ack`.** The room puts an accepted `submit` (reply ok, for the decision open when the input was fed) in `m:{matchId}:pending` before it sends the `ack`, so an acknowledged move is in Redis. The key's expiry is the decision's latest `dueAt` plus 10 minutes (`PEXPIREAT`, data-model.md). A write that fails, or has no answer within 1 s (`PENDING_WAIT_MS`, a Redis that hangs), is logged (`pending_write_failed`) and the `ack` still goes out: the client's resend after a restart (contract section 7) covers it, and Redis does not stop a match (review of PR #51, finding 1). The live-play Redis connection also fails any command after 2 s (`commandTimeout`).
- **Every revision is kept, in order** (review of PR #51, finding 2). The hash's fields are `{seat}:{n}`, `n` counting the match's entries in the order accepted (the field `#seq` holds the count), each `{action, cmdId, step, at}`; data-model.md's "seat → JSON" is this, with the order in the field. Fed again in that order, the revisions leave the host as it was, including its memory of every command id: a client that then sends an older revision and a newer one again gets both answered from memory, and the newer one stays. Keeping only the newest entry would let a resent older revision count as new.
- **The submission that completes a decision is kept too**, before the step's write, so a rebuild after that write fails still has it. A command sent again with an id already kept is answered by the host from memory and is not kept again (the room remembers the kept ids of the open decision).
- **Cleared by step, in the background.** After the step is stored the entries of earlier steps are removed by a Lua script (and any unreadable one with them); nothing waits for it, since an entry of a resolved step is refused as `STALE_STEP` when fed again. A match that ends or is aborted has its key deleted.
- **Fed again** when a match is taken up from storage (boot recovery or a later `connect`) and when a room is rebuilt in place after a failed write, in the order accepted, as `submit` inputs from nobody; their replies are remembered by the host, so a client that sends one again gets its first answer and the move counts once. A match taken up before its first step resolved counts down again (host contract, section 11), and a `submit` during the countdown would be refused and the refusal remembered under its id, so the entries wait for the first decision to open. Entries of seats that are not a player's are skipped. A store that has not answered the read within 1 s is given up on like one that fails. Once fed, the key's expiry moves to the reopened decision's deadline plus 10 minutes (review of PR #51, finding 6), so a second restart still finds them.
- **Never readable through a route.** Only the room, the manager (which hands the store to rooms) and `start.ts` load `pending.ts`; `list` returns a `ServerOnly` value. `test/live/pending.int.test.ts` checks the imports and, with a move kept, every route and every other connection.

### Boot recovery (T047)

- **Called from `start.ts`, before the server listens** and after lease renewal has started, so the leases it takes are renewed from the start. `main.ts` starts the server through `start.ts` (wave 6). The scan lists the matches in `waiting`, `countdown` or `running` (`RoomQueries.openMatchIds`), skips one whose lease another node holds, and takes the others up eight at a time through `manager.obtain`, which already rebuilds a waiting room from its rows (with its `clockPreset`, wave 6) and resumes a started one. Logged as `recovery_done` with the counts; one match that fails is logged and does not stop the others.
- **A node takes up its own leases.** A process started again under the same `NODE_ID` after a crash finds the old process's lease still alive for up to 15 s; the lease script lets the holder take it again, so the room is back at once.
- **The delayed spectator after a recovery** (ruling on PR #46): the feed starts from `hostSync(resumeHost(steps up to n − delay), 'spectator')`, or from the seats only when the newest snapshot is later than that step. The step messages between that step and the resumed one are rebuilt from storage and held again, each released `delay` steps after it as the old room would have; their events and `timedOut` are not stored, so they carry none, and their views carry the rounds.

### Leases and shutdown (T048, T046)

- **A lost lease is not taken again.** A renewal that finds another holder, or a lease not confirmed for its time to live less one renewal interval and a margin (a second, or the interval when shorter: 15 − 5 − 1 = 9 s) since a renewal that succeeded was sent, drops the room without any write, without releasing the lease and without touching the `node_id` mirror, and closes its sockets with 1012, so the clients reconnect through `connect` to whichever node holds the match now. Counting from when the renewal was sent, and stopping a round early, lets the room go before its lease can have run out in Redis, so two nodes never run it together (review of PR #51, finding 3). `lease_lost` is logged once. A renewal that throws while the lease is still within that time is logged (`lease_renew_failed`) and the room keeps running. A lease has one renewal in flight at a time: while it has no answer (a Redis that hangs), later rounds send none for it, log `lease_renew_slow` and only count the time (review of PR #51, finding 1). Taking a free lease again was rejected: during a Redis outage two nodes could each believe they hold it, and the next `connect` takes the match up from storage on whichever node it reaches.
- **Shutdown order.** On `SIGTERM` or `SIGINT` every room is let go with 1012 and given 2 s to finish a write in flight; a take-up in progress is waited for as long, and what it took is let go too (one that finishes later lets its room go itself); then the leases are released and the mirror cleared. At the same time every match socket is closed with 1012 and the process waits up to 1 s for the closes to go out. After the stop nothing is made or taken up (review of PR #51, finding 4). Then the session bus, Redis, the database and the listener are closed and the process exits with 0; after 5 s it exits with 1 whatever is left. A room let go while a write is in flight writes and sends nothing after that write, not even the pending store's clean-up.
- **Session ends reach the other nodes** through Redis pub/sub (`c8:sessions-ended`, a message `{node, userId}` on its own subscriber connection). The node whose route ended the sessions closes its own sockets at once and announces it; the others run the same check for that user. A message published while a node's subscriber is away is lost to that node: each time the subscriber connects (ioredis `ready`, after every reconnect), the node reads the sessions of all its sockets again in one query and closes those that ended (review of PR #51, finding 5; the first version of this note claimed the per-command check covered it, but that check runs only after the session's end as it stood at `connect`).

### Tests

- **Restart tests kill the process** (`SIGKILL`, or `taskkill /T /F` on Windows) and start it again on the same port over the same database and Redis (`LiveServer.restart`, `startAgain`, `sibling` for a second node). The test entry shortens the lease to 3 s and the renewal to 1 s (`TEST_LEASE_TTL_MS`, `TEST_LEASE_RENEW_MS`) for the restart file, and the liveness time to 1.5 s (`TEST_LIVENESS_MS`) for its test in the reconnect file; the shutdown test keeps the real 15 s lease, so the next start could not take the room had it not been released.
- **Asking a process to stop on Windows.** Windows has no `SIGTERM` to send to another process, so with `TEST_SIGNAL_STDIN=1` the test entry takes the line `SIGTERM` on its input for the signal; on POSIX the test sends the signal itself.
- **A match whose end was not stored** is made with `TEST_HOLD_FINISH=1`: the test persistence logs the outcome it would have stored (`test_finish_held`, never the seed) and never returns.
- **The reconnecting client** of the tests (`test/live/reconnecting.ts`) asks `connect` again every 150 ms until it gets a ticket, sends again every command without an answer and an acknowledged `act` whose step the new `match.sync` shows with `mine: null`, as the contract asks; a test can route it to another node's port, as a proxy would.
