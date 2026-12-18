# Contract: Match Realtime Protocol and Room HTTP Interface

**Feature**: 004-live-play | **Protocol version**: 1 | **Date**: 2026-12-17

**Status: version 1, written by the lead on 2026-12-17 when 004 was tasked.** It replaces the draft that predated the match host of 002. The match payloads are now exactly what the host builds (`HostMessage` and `SyncInfo` in [002's host contract](../../002-engine-core/contracts/match-state-machine.md), section 2). Build against this file; a change to it is asked for on the feature's issue first and lands in its own PR (AGENTS.md, Ask first).

Schemas live in `packages/protocol/src/match.ts` and `http.ts` (Zod); error codes in `packages/protocol/src/errors.ts`. The home socket (`/ws/home`: presence, notifications, queue) is not part of this feature.

## 1. HTTP

Every route takes the session as the cookie or as a bearer token (003), and every answer that depends on the session carries `Cache-Control: no-store`. Refusals use the error body of 003's HTTP contract, `{ code, message }`, with a `detail` where a row below names one. A caller without a session gets 003's `401 UNAUTHENTICATED`, and the other codes of 003's layer (`ORIGIN_NOT_ALLOWED`, `RATE_LIMITED`, `INTERNAL` and so on) are answered here as there.

| Method and path | Who | Request | Response |
|---|---|---|---|
| `POST /api/rooms` | guest or account | `{ gameId, options, seatCount, clockPreset, spectatorsAllowed? }` | `201 { matchId, code, url }`. The caller is seated in seat 0 as host. `422 ROOM_INVALID` with `detail: { field }` naming the failing field of the request (`gameId`, `options`, `seatCount` or `clockPreset`) when the game is not offered (section 9), the options fail the game's schema, the seat count is outside the game's range or the preset is not one of the game's. `429 RATE_LIMITED` beyond 10 rooms an hour per identity. |
| `GET /api/rooms/:code` | guest or account | none | `200 { matchId, gameId, status, seatsFree, spectatorsAllowed }` for a room that is `waiting`, `countdown` or `running`. `404 ROOM_NOT_FOUND` for any other code, also one that is malformed. `429 RATE_LIMITED` with `Retry-After` beyond 10 lookups a minute per identity and per client address (FR-003). |
| `POST /api/matches/:id/connect` | guest or account | none | `200 { url, ticket, expiresAt }`: the socket URL from the room directory and a single-use ticket for it (section 2). `404 MATCH_NOT_FOUND`. `403 SPECTATORS_OFF` for a caller without a seat when spectators are off. `409 MATCH_OVER` for a match that has ended: there is nothing to connect to, the page reads the replay. `429 RATE_LIMITED` with `Retry-After` past 30 a minute per identity or per client address, or when the identity already has 5 open sockets to this match; `503 UNAVAILABLE` while the limit cannot be counted (ruling on PR #48, 2026-12-17). |
| `GET /api/matches/:id/replay` | anyone who could watch | none | Only for a match that has ended: `200 { config, steps, leaves, end }` where `config` is the `MatchConfig` with the seed, `steps` and `leaves` are 002's records, and `end` is what `match.end` carried. `403 MATCH_RUNNING` before the end. With spectators off, only the match's players may read it (`403 SPECTATORS_OFF`). |

Web routes: `/play/new` (create a room), `/r/[code]` (resolve a code, then go to the match page), `/m/[id]` (lobby, match and spectating).

## 2. Connection

- URL `wss://<origin>/ws/m/{node}/{matchId}`, exactly as `connect` returned it.
- **Authentication is the ticket, and only the ticket.** The client offers two subprotocols: `chosen8.match.v1` and `ticket.<ticket>`. The server answers with `chosen8.match.v1`. A ticket is 32 random bytes in base64url, bound to one identity and one match, valid for 30 seconds and for one upgrade; it is stored hashed in Redis and deleted when used. The socket itself reads no cookie and no bearer token, so a browser and a native client connect the same way (FR-014a), and no long-lived secret is in a URL, a header that proxies log, or a frame.
- **Origin.** An `Origin` header, when present, must be on the allow-list (`ALLOWED_ORIGINS`, shared with 003). A client that sends none (a native client) is accepted on its ticket alone, which it could only get with a bearer token.
- Refusals before the upgrade: `401` for a missing, unknown, used or expired ticket or one for another match; `403` for an origin outside the list; `404` for a match this node does not hold (the client asks `connect` again).
- Frames are JSON text. An inbound frame larger than 16 KB closes the connection with code 1009; a binary frame or text that is not JSON gets `err BAD_MESSAGE` without `re`, and the third such frame within a minute closes the connection with code 1008.
- When a match starts in a room with spectators off, every visitor's connection is closed with 1000; its next `connect` is answered `SPECTATORS_OFF`.
- permessage-deflate when both the runtime and the client support it.
- Close codes the server uses: 1000 (the match's connection is no longer needed), 1008 (policy: bad frames, session ended, nothing received for 40 s), 1009 (frame too large), 1012 (the server is restarting, or the room could not store a step and was stopped: reconnect; a command left unanswered is sent again on the new connection), 1013 (a spectator that cannot keep up: reconnect later).

## 3. Envelope

```ts
type C2S = { id: string; t: string; d: object };              // id: chosen by the client, 1 to 64 characters; the idempotency key
type S2C = { t: string; re?: string; now: number; d: object };
```

- Every C2S message gets exactly one answer with `re` set to its `id` (FR-009): an `ack` or an `err`, and for `ping` its `pong` or an `err` (a `ping` gets no `ack`). `re` is on `ack`, `err` and `pong` and on no other message: the picture that follows the `ack` of a `sync` or of a lobby command carries none.
- A frame that is a JSON object with a usable `id` (text of 1 to 64 characters) is answered with `re`, whatever else is wrong with it (no `t`, an unknown `t`, no `d`, a `d` that fails its schema). Any other frame has no `id` to answer and gets `err BAD_MESSAGE` without `re`.
- `now` is the server's time in epoch milliseconds when the message was sent. Every time in a payload is epoch milliseconds on the same clock.
- A repeated `id` gets the answer it got the first time and changes nothing (FR-010). For `act`, `resign` and `reclaim` the host remembers the answer (host contract, section 5); for lobby commands the room remembers the last 32 ids of each identity.

## 4. Client to server

| `t` | `d` | Who | Notes |
|---|---|---|---|
| `sync` | `{}` | anyone | Asks for the whole current picture again: answered by `ack`, then `lobby.state` or `match.sync`. The server also sends that picture by itself right after the upgrade, so a client sends `sync` only when it suspects a gap. |
| `lobby.seat` | `{ seat }` | visitor or seated player | Take a free seat. A seated player moves to it and keeps their place in the order of joining (with teams laid out by seat, this is how a side is chosen); asking for one's own seat changes nothing and is accepted. |
| `lobby.leave` | `{}` | seated player | Give the seat up. The host leaving passes hosting on (FR-006). |
| `lobby.bot` | `{ seat, botId }` | host | `botId` is a key of the game's bots to fill the seat, or `null` to clear a bot seat. A bot goes only on a free seat (changing a bot's level is clearing, then filling); `null` on a player's seat is `SEAT_TAKEN`, on an empty seat it changes nothing. |
| `lobby.remove` | `{ userId }` | host | Remove a seated player; that identity cannot take a seat in this room again. The host cannot remove themselves (`ROOM_INVALID`); the host leaves with `lobby.leave`. |
| `lobby.settings` | `{ options?, clockPreset?, spectatorsAllowed? }` | host | Checked like `POST /api/rooms`. The seat count is fixed when the room is created. |
| `start` | `{}` | host | Every seat must be occupied. |
| `act` | `{ step, action }` | seated player | The host's `submit`. In a revisable decision a new `id` replaces the seat's submission. |
| `resign` | `{}` | seated player | |
| `reclaim` | `{}` | seated player on autopilot | Counts from the next decision. |
| `chat.send` | `{ channel, phrase }` | players to `players`, spectators to `spectators` | `phrase` is the id of a quick phrase (section 8). |
| `ping` | `{ t0 }` | anyone | `t0` is a number on the client's own clock, in any unit; answered by `pong` in place of an `ack`. |

## 5. Server to client

| `t` | `d` | Sent when |
|---|---|---|
| `ack` | `{}` | The command named by `re` was accepted. |
| `err` | `{ code, message, reason?, detail? }` | The command named by `re` was refused (section 6). |
| `lobby.state` | `LobbyState` | Right after the upgrade while the room waits, after `sync`, and to everyone on every lobby change. |
| `lobby.closed` | `{ reason: 'empty' \| 'idle' }` | The room closed without a match; the connection is then closed with 1000. |
| `match.sync` | `MatchSync` | Right after the upgrade once the match has started, after `sync`, and after a reset (section 7). |
| `match.step` | the host's `step` message: `{ step, events, view, decision, timedOut, startsAt? }` | At the start (in place of a `match.sync`: the client keeps its role and `players` from its last `lobby.state`, and a visitor who becomes a spectator gets no new `you`), when the first decision opens, and after each resolved step; one per connection, built for its viewer. |
| `match.locked` | the host's `locked` message: `{ step, seats }` | A seat answered the open decision (never what it answered). |
| `match.seat` | the host's `SeatInfo`: `{ seat, controller, connected, left }` | A seat's state changed. |
| `match.end` | `{ end: 'complete' \| 'cap' \| 'all-left', step, outcome, seed }`, or `{ end: 'aborted', reason }` | The end has been stored. 005 adds `ratingDeltas` for rated matches. |
| `chat.msg` | `{ channel, from: { seat, handle }, phrase, at }` | `seat` is `null` for a spectator. |
| `pong` | `{ t0 }` | The answer to the `ping` named by `re`, echoing its `t0`; the envelope's `now` is the server's time. |

```ts
type Role = 'player' | 'visitor' | 'spectator';     // visitor: in a waiting room without a seat
type You = { userId: string; handle: string; role: Role; seat: number | null; host: boolean; removed: boolean };
type Occupant =
  | { kind: 'human'; userId: string; handle: string }
  | { kind: 'bot'; botId: string; label: string };

type LobbyState = {
  you: You;
  code: string; gameId: string; rulesVersion: number;
  seatCount: number;
  seats: { seat: number; occupant: Occupant | null; team: number | null }[];
  options: unknown; clockPreset: string; spectatorsAllowed: boolean;   // options: the game's (section 10)
  closesAt: number;                                  // when an idle room closes (FR-006)
};

type MatchSync = {
  you: You;
  gameId: string; rulesVersion: number;
  players: { seat: number; occupant: Occupant; team: number | null }[];   // who sits where; fixed for the match
  // the host's SyncInfo, unchanged:
  phase: 'countdown' | 'running' | 'finished' | 'aborted';
  step: number; view: unknown;
  decision: DecisionInfo | null; startsAt: number | null;
  seats: SeatInfo[]; locked: number[];
  mine: unknown | null;                              // this seat's own unresolved submission; always null for a spectator
  end: { how: 'complete' | 'cap' | 'all-left' | 'aborted'; reason: string } | null;
};
```

- **The room adds nothing from the game state.** `view`, `events`, `decision`, `timedOut`, `locked`, `seats` and `mine` are the host's, built for this connection's viewer (a seat, or `'spectator'`). The room adds who the connection is (`you`), who sits where (`players`, from `match_seats`) and the identity of the game. `DecisionInfo` and `SeatInfo` are the host's types.
- **Clocks** are in `decision.clocks`: per seat `turnEndsAt` (free time ends) and `dueAt` (turn time and bank end). `startsAt` is when the countdown ends.
- **A bot seat's occupant** names the bot the lobby chose. A seat whose player left is still listed under that player in `players`; that a bot now plays it is `seats[].controller` and `seats[].left`.
- **`userId`** is the platform's public identifier of an identity, the one profile links use (003). No email, no session data.
- A player's two connections (two tabs, two devices) get the same messages; `match.locked` tells the other tab that this seat has answered, and `sync` gives it `mine`.

A connection whose `match.sync` shows a match that has ended (phase `finished` or `aborted`) is sent the stored `match.end` right after it, so a client that arrives late can show the result (ruling on PR #45, 2026-12-17).

## 6. Error codes

| Code | Meaning |
|---|---|
| `NOT_RUNNING` | The match is in its countdown or has ended. |
| `STALE_STEP` | `act.step` is not the current step, for example because a window closed when another seat acted first (FR-011). |
| `NOT_YOUR_TURN` | The seat is not in the current decision. |
| `SEAT_NOT_CONTROLLED` | The seat is on autopilot or a bot's (also once its time has run out and the stand-in is answering the open decision), or the connection holds no seat. |
| `ALREADY_SUBMITTED` | The seat has answered a decision that is not revisable. |
| `INVALID_ACTION` | The action failed the game's action schema, or the game's `validate` threw. |
| `ILLEGAL` | Refused by the game's `validate`: `reason` is the game's own code and `detail` what the game said about this seat's own action. |
| `NOT_HOST`, `NOT_SEATED`, `SEAT_TAKEN`, `SEAT_INVALID`, `REMOVED`, `MATCH_STARTED`, `SEATS_EMPTY`, `ROOM_INVALID`, `BOT_UNKNOWN` | Lobby refusals. `MATCH_STARTED` answers every lobby command once the match has started; `NOT_RUNNING` answers a match command while the room waits. `ROOM_INVALID` says what was refused in `detail`: `{ field }` for a setting (`options`, `clockPreset`, `spectatorsAllowed`) and `{ field: 'userId' }` for the host removing themselves; `{ closed: 'empty' \| 'idle' }` for any command in a room that has closed; `{ config }` with the engine's code when the server's own seed or host settings were refused at `start` (a fault of the server, logged as one). |
| `SPECTATORS_OFF` | Spectating is not allowed here. |
| `RATE_LIMITED` | Too many commands or chat messages; `detail.retryAfterMs` says when to try again. |
| `BAD_MESSAGE` | Unknown `t`, or a `d` that fails the message's schema. |

The first seven are the host's `ReplyCode`s, passed on unchanged. `message` is English text for a developer; a client shows its own text for the code.

## 7. Sequencing, liveness and backpressure

- **Order is by `step`.** Every match message says which step it belongs to. A client that receives a `match.step` whose `step` is not the last one it saw plus one (or the same step again when a decision opens) sends `sync` and replaces what it holds with `match.sync` (FR-017, FR-020).
- **Unanswered commands are resent** with the same `id` after a reconnect (FR-018), except `chat.send` (the server remembers no chat ids: a chat whose answer was lost counts as not sent) and a command that closed the connection with 1009 (it is settled with a local error). An `ack`, `err` or `pong` whose payload a client does not understand, such as an error code added later, still settles the command its `re` names. A client whose `act` was acknowledged and whose `match.sync` then shows `mine: null` for the same step sends it again with the same `id`: the server restarted in between.
- **Liveness.** The client sends `ping` every 20 s. The server closes a connection that has sent nothing for 40 s. A client treats its connection as dead when a `ping` has had no `pong` or `err` within 20 s. The client reconnects with a base delay `b` of 0.5 s that doubles up to 10 s; each delay is drawn uniformly from [max(0.5 s, b/2), min(10 s, 1.5·b)], and `b` returns to 0.5 s only after a connection has stayed open 10 s. After close code 1013 it waits at least 5 s. It asks `connect` for a new ticket each time, and honours `Retry-After` on a `429` (FR-019; ruling on PR #45, 2026-12-17).
- **Commands are limited** to 20 a second per connection (`RATE_LIMITED`); chat has its own limit (section 8).
- **Backpressure.** When a connection's unsent data exceeds 1 MB: a spectator's connection is closed with 1013; a player's queue is dropped and replaced by one `match.sync` (FR-020). Other connections are not affected.
- **Clock display.** The client keeps `offset = now + rtt / 2 − local time`, from the `pong` that answers each `ping` (`rtt` from its own `t0`), smoothed over the last 5 samples, and shows `dueAt − (local time + offset)` (FR-015, research R7).
- **Spectator delay** (FR-025). With `spectatorDelaySteps` 0 a spectator gets the `'spectator'` messages as the host sends them. With a delay of `n`, the room holds each of them with the number of steps resolved when it was sent, and releases a message held at step `s` once `s + n` steps have resolved; messages held at step 0 (the start and the first decision) are released at once. A spectator who joins gets a `match.sync` built from what has been released, never from the live state. At the end everything held is released, then `match.end`.

## 8. Chat hook

- Two channels per match: `players` (seated players only) and `spectators` (spectators only). A player never receives a spectator message (FR-027).
- Content at this milestone is a quick phrase by id from the fixed list in `packages/protocol/src/phrases.ts`: `gl`, `wp`, `moment`, `thanks`, `oops`. The client shows its own text for the id; an id is never reused for another meaning, and a new phrase is a new id at the end of the list. Free text is not in protocol version 1: whether private rooms get it before 006 and 007 is an open owner question on the feature's issue, and it would be an additive `text` field.
- Limits per sender: 1 message per 1.5 s and 5 per 10 s; beyond that `err RATE_LIMITED` (FR-028). Messages are not stored.

- Before the start, `chat.send` is answered `NOT_RUNNING`: there is no lobby chat in version 1 (ruling on PR #45, 2026-12-17).

## 9. Which games a room can be made for

A room can be made for the newest rules version of an entry that the registry offers to players (`offeredGames()`; 002 engine contract, `GameEntry.audience`). The server setting `ROOM_TOOL_GAMES=1` also admits entries registered for tools, which is how the reference game is played in development, in the tests and in the acceptance check; it is off unless set. A match that has started keeps running whatever the setting says later.

## 10. Language-neutral schemas (FR-014b)

- JSON Schema documents for every message in sections 4 and 5 and every HTTP payload in section 1 are generated from `packages/protocol` and served at `/api/schema/match.json` and `/api/schema/http.json`, each carrying `protocol: 1`.
- The generated documents are committed. A check (`bun run schema:check`) fails when they differ from what the definitions generate. Section 11 records the SHA-256 of each committed document, and the same check fails when a document's hash is not the one recorded there: a change to a document cannot merge without an edit to this file, which is asked for first and reviewed by the lead.
- Each document is a set of named definitions under `$defs` (one for each message and each shared object) without a root schema; a client validates against `#/$defs/ClientMessage`, `#/$defs/ServerMessage` or a payload's name. The documents describe what a sender writes: no object is closed, and a reader ignores keys it does not know, so a later version can add a field.
- Limits a reader may rely on: an identifier (a command id, a user, game, bot or match id, a handle, a preset's key) is 1 to 64 characters; text for a developer (`message`, `reason`, a bot's `label`) is at most 1,024; a room code at most 16; an address at most 2,048; no list of seats, players, clocks or seat states is longer than 8. `events` in `match.step` and `steps` in the replay are as long as the game and the match make them.
- Rules for message design: plain JSON only; an optional field is left out, never `null` or `undefined`, unless the table above says `null`; times are whole epoch milliseconds; every union has an explicit discriminator (`t`, `kind`, `end`); whole numbers stay within what JSON numbers hold exactly.
- `view`, `events`, `action`, `options`, `outcome`, `mine` and `detail` are the game's and are typed `unknown` here (the key is present unless the tables mark it optional; its value may be `null`); schemas for views and events are left for later (002 engine contract, section 13).

## 11. Changes

- **Version 1 (2026-12-17).** Against the draft: the match payloads are the host's messages unchanged (`decision.clocks` for the deadlines, `mine` for the pending submission, `locked`, `startsAt`, `phase`, `end`); the envelope's `seq` is gone, because every match message names its step; `join` became `sync` and the first picture is sent without being asked for; authentication is a single-use ticket from `POST /api/matches/:id/connect` for every client; `ILLEGAL` carries the game's code in `reason`; `you` and `players` say who the connection is and who sits where; `lobby.closed`; `ROOM_TOOL_GAMES`; chat is quick phrases only.
- **Corrections before the first implementation merged (2026-12-17, from the review of PR #42).** The HTTP error body is 003's `{ code, message }` with an optional `detail` (the draft of this version wrote a nested `error` object that 003 never had), and a caller without a session gets 003's `UNAUTHENTICATED` (not a code of its own); `ROOM_INVALID` names the failing field in `detail.field`; `pong` is the one answer to a `ping` and carries `re`, and `re` is on `ack`, `err` and `pong` only; a frame with a usable `id` is always answered with `re`; `LobbyState.options` is `unknown` like every value of the game's; the list of quick phrases, the limits and the shape of the schema documents are stated; the documents' hashes are recorded below and checked.
- **From the review of PR #41 (2026-12-17), before the first implementation of the room.** A seated player may send `lobby.seat` to move; the rules for bot seats and for the host removing themselves; the three forms of `ROOM_INVALID`'s `detail`.
- **From the review of PR #46 (2026-12-17), wording only, no schema change.** Close code 1012 also for a room stopped after a failed write; visitors closed with 1000 when a match starts with spectators off; the step-0 `match.step` takes the place of a `match.sync` at the start.
- **From the review of PR #45 (2026-12-17), wording only, no schema change.** The reconnect delay's bounds and when it resets, 1013's wait of at least 5 s, the 20 s liveness rule for clients, `Retry-After` on `connect`, chat and 1009-closed commands not resent, unknown answer payloads still settle their command, `match.end` after the `match.sync` of an ended match, `NOT_RUNNING` for chat before the start.
- **From the review of PR #48 (2026-12-17), wording only, no schema change.** `connect` is limited (30 a minute per identity and per address, at most 5 open sockets per identity and match), and a socket is closed with 1008 when the session its ticket was issued for ends (sign-out, revocation, a password change or reset, deletion).
- **From the review of PR #51 (2026-12-18), wording only, no schema change.** Close code 1008 also for a socket that sent nothing for 40 s.
- **Document `match.json`**: SHA-256 `bd817e76f5c9adc30a9297d09cf8f9f5f10b67defe48cfc1d52502a72fcf627f`
- **Document `http.json`**: SHA-256 `a023e187697fb51ae12c0a2e8c7696775619f097c3306a717a3aea65c977c35e`
