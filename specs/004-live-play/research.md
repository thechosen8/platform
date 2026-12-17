# Research: Live Play

**Feature**: 004-live-play | **Date**: 2026-12-17

Library details (Hono WebSocket helpers, permessage-deflate support per runtime, Playwright flags) are confirmed at install time.

## R1. Transport

- **Decision**: One WebSocket per match at `/ws/m/{node}/{matchId}`, served by Hono through 001's runtime adapter (Bun's native WebSocket on Bun, `@hono/node-ws` on Node). `GET /api/matches/:id/connect` returns the URL from the room directory. The home socket (`/ws/home`) is not part of this milestone.
- **Rationale**: Architecture draft section 3. Path-based routing through Caddy is the "sticky by match id" mechanism and needs no load-balancer state; at launch there is one node.
- **Alternatives considered**: Colyseus rooms (would bring its own state-sync and room model; rejected in 002 R1); Server-Sent Events plus POST (two channels, harder ordering).

## R2. Full views, no diffs

- **Decision**: Every resolved step sends each connection its full filtered view (`match.step`), compressed with permessage-deflate. Reconnect, a new tab or a detected gap simply sends `join` and gets `match.sync`.
- **Rationale**: Views of the reference game and Lanternreach are small; full views make resync trivial and avoid a whole class of diff bugs.
- **Check**: measure the Lanternreach view size compressed once its view exists; revisit only if it exceeds about 16 KB per step.
- **Check at install time**: permessage-deflate support on both runtimes' WebSocket servers; if one lacks it, compress only on the other and record the difference.

## R3. Match room shell

- **Decision**: `MatchRoom` in `apps/server/src/match/room.ts` holds one `HostState` in memory, serialises inputs through a single queue (so `reduceHost` sees one input at a time), and executes effects in order: `persistStep` awaits the PostgreSQL insert before the next effect; `schedule` sets one timer; `runBot` runs the bot (in-process at launch, budgeted) and feeds `botAction` back; `broadcast` computes `view()` per connection and sends.
- **Rationale**: 002 made all decisions pure; the shell only does I/O, in order.
- **Alternatives considered**: Running bots in worker threads from the start (more moving parts; the reference game's bots are trivial). Revisit when Lanternreach bots are heavier (008).

## R4. Persistence and recovery

- **Decision**: At creation, `matches` and `match_seats` rows. At start: seed and a snapshot at step 0 in `match_snapshots`. Each resolved step: insert into `match_steps` before broadcast. Snapshot every 25 steps. Pending submissions: Redis hash `m:{id}:pending` (seat → `{action, cmdId, at}`) with a TTL of the decision's deadline plus 10 minutes. Room directory: Redis key `room:{id} = nodeId` with a 15 s lease renewed every 5 s. On boot, the server finds `matches` with status `running` whose lease has expired, loads the latest snapshot, applies later steps, reloads pending submissions as `submit` inputs, extends past-due deadlines to `now + 15 s`, and takes the lease.
- **Rationale**: Architecture draft section 2 (persistence points, boot recovery); spec FR-021 to FR-023.
- **Note**: the reviewed plan's table list omits `match_snapshots`, which the draft's persistence points require; it is included here (see data-model.md).

## R5. Lobby

- **Decision**: The lobby is a pure reducer in `packages/platform/src/lobby.ts` (seat, leave, remove, add bot, set options, start), held by the same `MatchRoom` while the match is in phase `waiting`. On start it produces the seat list and calls `reduceHost` with `start`. Lobby state is stored on the `matches` row (`options`, `seats` via `match_seats`) on each change so a restart keeps the lobby.
- **Rationale**: 002 assumes the lobby lives in 004; keeping it pure makes it testable like the host.

## R6. Protocol schemas

- **Decision**: Zod schemas for every message in `packages/protocol/src/match.ts`; the server validates every inbound frame and the client validates every outbound one in development builds. Error codes in `packages/protocol/src/errors.ts`.
- **Rationale**: Architecture draft section 6 (validation at the edge).

## R7. Clock synchronisation

- **Decision**: Every server message carries `now`. The client keeps an offset estimate from the `ping`/`pong` round trip (offset = server `now` + RTT/2 − local time, smoothed over the last 5 samples) and renders `deadline − (local time + offset)`.
- **Rationale**: Spec FR-015 and SC-006; works regardless of the device clock.

## R8. Spectator delay

- **Decision**: The room keeps a ring buffer of the last `delay` spectator views and events; spectators receive the entry from `delay` steps ago. On `finish`, the buffer is flushed. `spectatorDelaySteps` is stored on `matches` (0 for private unrated, 2 for rated).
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

- **Decision**: 6 characters from a 31-character alphabet without `0 O 1 I L` (about 887 million codes); generated randomly with retry on collision among open rooms; a partial unique index on `matches.room_code` where status is `waiting` or `running`; lookup rate-limited (FR-003).
- **Rationale**: With few open rooms and 10 lookups per minute, guessing a live code is impractical.

## R13. Native-client readiness for connections and protocol

- **Context**: A later native client, whether a rewrite in another framework (possibly not in TypeScript) or a shell around the web interface, must be able to connect and play.
- **Decision (auth)**: Socket authentication accepts the browser cookie or a session token (003 research R10). Browsers cannot set headers on a WebSocket upgrade, so the token travels either as a subprotocol value or as a single-use ticket (valid about 30 s) returned by `GET /api/matches/:id/connect`; the ticket is preferred because it keeps long-lived tokens out of headers and logs. The `Origin` check uses a configured allow-list (`ALLOWED_ORIGINS`) shared with 003's trusted origins; clients that send no browser origin are accepted only with a token.
- **Decision (language-neutral contract)**: JSON Schema documents are generated from the Zod definitions in `packages/protocol` (Zod's JSON Schema export or a converter; confirm at install time) for every socket message and every HTTP payload, published with each release (for example under `/api/schema/`), so a client in another language can generate its types. The protocol avoids TypeScript-specific behaviour: no `undefined` versus missing distinctions, integers only where JSON numbers are exact, times as epoch milliseconds, discriminated unions by an explicit `t` field. A CI check fails if the generated schemas change without a protocol version bump.
- **Rationale**: Owner direction: store apps are most likely a rewrite in a game framework chosen later; the protocol must not assume a TypeScript client.
