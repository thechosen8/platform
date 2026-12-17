# Contract: Match Realtime Protocol and Room HTTP Interface

**Feature**: 004-live-play | **Date**: 2026-12-17

Based on the architecture draft's realtime protocol (section 3), restricted to the match socket, with the lobby and chat hook added. Schemas live in `packages/protocol/src/match.ts` (Zod); error codes in `packages/protocol/src/errors.ts`. The home socket (`/ws/home`: presence, notifications, queue) is not part of this feature.

## 1. HTTP

| Method and path | Auth | Request | Response |
|---|---|---|---|
| `POST /api/rooms` | guest or account | `{ gameId, options, seatCount, clockPreset, spectatorsAllowed }` | `201 { matchId, code, url }`; `422` invalid options or seat count. |
| `GET /api/rooms/:code` | guest or account | — | `200 { matchId, gameId, status, seatsFree }`; `404 ROOM_NOT_FOUND`; `429` beyond 10 lookups per minute. |
| `GET /api/matches/:id/connect` | guest or account | — | `200 { url: "/ws/m/{node}/{matchId}" }` from the room directory. |
| `GET /api/matches/:id/replay` | none | — | Only when `finished`: `{ config (with seed), steps: [...] }`; `403 MATCH_RUNNING` otherwise. |

Web routes: `/play/new` (create room), `/r/[code]` (resolve code, then go to the match page), `/m/[id]` (lobby, match and spectating).

## 2. Connection

- URL `wss://<origin>/ws/m/{node}/{matchId}`. Upgrade requires a session, given either as the session cookie (003) or as a session token (003 FR-032; sent in the `Sec-WebSocket-Protocol` header or a short-lived connect ticket from `GET /api/matches/:id/connect`, decided at install time, never in a logged URL query), and an `Origin` header on the allow-list (`ALLOWED_ORIGINS`); otherwise the upgrade is refused with HTTP 401/403.
- Frames are JSON text, at most 16 KB inbound; larger frames close the connection with code 1009.
- permessage-deflate when both runtime and browser support it.

## 3. Envelope

```ts
type C2S = { id: string; t: string; d: unknown };   // id: client-generated UUID, idempotency key
type S2C = { t: string; seq?: number; re?: string; now: number; d: unknown };
```

- Every C2S message gets exactly one `ack { re: id }` or `err { re: id, d: { code, message } }`.
- `now` is the server's epoch milliseconds when the message was sent.
- `seq` is the match step a message belongs to, where relevant.

## 4. Client to server

| `t` | `d` | Who | Notes |
|---|---|---|---|
| `join` | `{ as: 'player' \| 'spectator' }` | anyone | Answered by `ack` then `match.sync` (or `lobby.state` while waiting). Also the resync request. |
| `lobby.seat` | `{ seat }` | non-seated player | Take a free seat. |
| `lobby.leave` | `{}` | seated player | |
| `lobby.bot` | `{ seat, botId \| null }` | host | Fill or clear a seat with a bot. |
| `lobby.remove` | `{ userId }` | host | Remove a player (cannot rejoin). |
| `lobby.settings` | `{ options?, clockPreset?, spectatorsAllowed? }` | host | |
| `start` | `{}` | host | All seats must be occupied. |
| `act` | `{ step, action }` | seated player in control | Resubmission with a new `id` replaces a revisable submission. |
| `resign` | `{}` | seated player | |
| `reclaim` | `{}` | seated player on autopilot | |
| `chat.send` | `{ channel: 'players' \| 'spectators', phrase?: string, text?: string }` | players → `players`; spectators → `spectators` | `text` accepted only if the owner allows free text (spec Story 7). |
| `ping` | `{}` | anyone | Answered with `pong`. |

## 5. Server to client

| `t` | `d` | Sent when |
|---|---|---|
| `ack` / `err` | `{}` / `{ code, message }` | Reply to one command (`re` set). |
| `lobby.state` | `{ hostUserId, seats: [{ seat, occupant: { userId, handle } \| { botId, label } \| null }], options, clockPreset, spectatorsAllowed, code }` | On join while waiting and on every lobby change. |
| `match.sync` | `{ step, view, decision, deadlines, seats, mySubmission }` | After `join`; after a reset (FR-020). |
| `match.step` | `{ step, events, view, decision, deadlines, timedOut }` | After each resolved step, per connection. |
| `match.locked` | `{ seats: number[] }` | When a seat submits during a simultaneous decision (never the content). |
| `match.seat` | `{ seat, controller, connected, left? }` | On any seat state change. |
| `match.end` | `{ outcome, seed }` | At finish (ratings are added by 005 as `ratingDeltas`). |
| `chat.msg` | `{ channel, from: { seat? , handle }, phrase? , text?, at }` | |
| `pong` | `{}` | Reply to `ping`. |

Field meanings: the match payloads are the messages the 002 host builds (`send` effects and `hostSync`); the room adds nothing from the game state. `view` is the game's view for this connection's viewer (seat or `'spectator'`); `events` are only those addressed to this viewer; `timedOut` lists the seats whose players ran out of time in this step; `deadlines` is `{ [seat]: { at, bankMs } }` in server epoch ms; `seats` is `[{ seat, handle \| botLabel, controller, connected, submitted, left? }]`; `mySubmission` is this seat's pending action or null.

Spectators receive `match.step` and `match.end` delayed by `spectatorDelaySteps` (FR-025) and never `mySubmission`.

**To settle when 004 is tasked** (the payloads above predate the host of 002 version 1): map `match.sync` onto the host's `SyncInfo` and `match.step` onto its `step` message. Still missing here are `phase`, `startsAt` (the countdown), `locked` (seats that have answered) and `end`; `deadlines` becomes the decision's `clocks` (`turnEndsAt` and `dueAt` per seat); `mySubmission` is `SyncInfo.mine`. The host also sends `locked` and `seat` messages of its own.

## 6. Error codes

| Code | Meaning |
|---|---|
| `NOT_RUNNING` | The match is in its countdown or has ended. |
| `STALE_STEP` | `act.step` is not the current step, for example because a window closed when another seat acted first. |
| `NOT_YOUR_TURN` | Seat not in the current decision. |
| `SEAT_NOT_CONTROLLED` | Seat is on autopilot/bot (also once its time has run out and the stand-in is answering the open decision), or the connection holds no seat. |
| `ALREADY_SUBMITTED` | The seat has answered a decision that is not revisable. |
| `INVALID_ACTION` | Failed the action schema, or the game's `validate` threw. |
| `ILLEGAL:<game code>` | Rejected by the game's `validate`. |
| `NOT_HOST`, `SEAT_TAKEN`, `ROOM_FULL`, `REMOVED`, `MATCH_STARTED`, `SEATS_EMPTY` | Lobby errors. |
| `SPECTATORS_OFF` | Spectating not allowed. |
| `RATE_LIMITED` | Chat or command rate exceeded. |
| `BAD_MESSAGE` | Unknown `t` or malformed `d`. |

## 7. Sequencing, liveness and backpressure

- Commands are deduplicated by `id` per match: the 002 host remembers its reply for commands of the current step and the one before. After a restart that memory is empty, and the room rebuilds it by feeding the stored pending submissions again. After reconnecting the client resends unanswered commands with the same `id` (FR-018).
- Ordering is by `step`. A client that sees a gap in `seq`, or reconnects, sends `join` and replaces its state with `match.sync`.
- Clients send `ping` every 20 s; the server closes a connection after 2 missed pings (40 s). Reconnect delay: 0.5 s doubling to 10 s with ±50% jitter.
- If a connection's unsent buffer exceeds 1 MB: a spectator connection is closed (code 1013); a player connection's queue is dropped and replaced by one `match.sync`.
- Clock display: remaining = `deadline.at − (Date.now() + offset)`, offset estimated from `ping`/`pong` (research R7).

## 8. Language-neutral schemas (FR-014b)

- JSON Schema documents for every message in sections 4-5 and every HTTP payload in section 1 are generated from `packages/protocol` and published with each release (for example `/api/schema/match.json`, `/api/schema/http.json`), carrying a protocol version.
- Rules for message design: plain JSON only; optional fields are omitted, never `undefined`; times are integer epoch milliseconds; every union has an explicit `t` discriminator; no reliance on JavaScript number edge cases.
- Auth on upgrade accepts the cookie or a session token (FR-014a); the allowed `Origin` values come from configuration (FR-014).
