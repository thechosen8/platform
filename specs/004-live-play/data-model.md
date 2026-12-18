# Data Model: Live Play

**Feature**: 004-live-play | **Date**: 2026-12-17

PostgreSQL tables in `packages/db/src/schema/matches.ts`, created by migrations (001); Redis keys for transient state. Shapes stored in JSON columns are defined in [002's data model](../002-engine-core/data-model.md). Columns needed only by later milestones (`pool_id`, `settled_at`, ratings) are added by those milestones as additive migrations.

## matches

| Column | Type | Rules |
|---|---|---|
| `id` | text (ULID), PK | Made by `packages/platform/src/ids.ts` (research R16). |
| `game_id` | text, not null | Registered game. |
| `rules_version` | integer, not null | Frozen version the match runs under: the newest of the game when the room is made. |
| `rated` | boolean, not null, default false | Always false in this milestone (FR-007). |
| `options` | jsonb, not null | Passes the game's options schema. |
| `clock` | jsonb, not null | Full `ClockSpec` copied from the preset. |
| `seat_count` | smallint, not null | 2-8 and within the game's limits. |
| `seed` | text, nullable | 64 hex chars; set at start; never sent to clients before `status = finished`. |
| `status` | text, not null | `waiting`, `countdown`, `running`, `finished`, `aborted`. |
| `room_code` | text, nullable | 6 chars from the room alphabet. Partial unique index where `status in ('waiting','countdown','running')` (the draft indexed `waiting` only; extended so the room link keeps working for spectators during play). |
| `host_user_id` | text, FK → user, nullable | Current lobby host. |
| `spectators_allowed` | boolean, not null, default true | |
| `spectator_delay_steps` | smallint, not null | 0 private unrated, 2 rated (FR-025). |
| `removed_user_ids` | text[], not null, default `{}` | Players removed from the lobby (FR-004). |
| `lobby_changed_at` | timestamptz, not null | Last lobby change; a waiting room closes 30 minutes after it (FR-006), also across a restart. |
| `node_id` | text, nullable | Process running the room (mirrors the Redis lease for inspection). |
| `next_deadline_at` | timestamptz, nullable | Indexed; used by recovery and later slow-pace play. |
| `step` | integer, not null, default 0 | Last resolved step. |
| `created_at`, `started_at`, `ended_at` | timestamptz | |
| `end_reason` | text, nullable | For a finished match the host's end kind (`complete`, `cap`, `all-left`); for an aborted one the abort reason (`never-started`, `game-fault`, or the reason given with `cancel`). |
| `outcome` | jsonb, nullable | 002 `Outcome` with the final placements; its `reason` is the game's own code. |
| `result` | jsonb, nullable | 002 `MatchResult` as the host's `finish` handed it over (outcome, facts, seat ledgers with leaves, seed). Written once, with the status, before the end is announced; 005 settles from it. Server-only: the replay route reads `outcome` and `seed`, not this. |

## match_seats

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, seat)`. |
| `seat` | smallint | 0..7. |
| `user_id` | text, FK → user, nullable | Unique `(match_id, user_id)` where not null. |
| `bot_id` | text, nullable | Exactly one of `user_id` and `bot_id` is set at start. |
| `team` | smallint, nullable | |
| `joined_at` | timestamptz | Used to pass hosting to the earliest joiner (FR-006). |
| `controller_final` | text, nullable | `human`, `autopilot`, `bot`. |
| `left_how` | text, nullable | `resigned`, `forfeited`, `noShow`. Copied from `match_leaves` at finish. |
| `left_at_step` | integer, nullable | Copied from `match_leaves` at finish. |
| `missed_total` | integer, not null, default 0 | From the final seat ledger. |
| `placement` | smallint, nullable | Set at finish. |

## match_steps

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, step)`. |
| `step` | integer | Gap-free from 1. |
| `batch` | jsonb | 002 `StepRecord.batch`: `{ seat, action, by }` in ascending seat order. |
| `seats` | jsonb | 002 `StepRecord.seats`: every seat's ledger after the step (controller, bank, missed counts, whether the player has acted, bot incidents). Recovery takes seat state from here. |
| `resolved_at` | timestamptz | 002 `StepRecord.at`. |

Inserted before the step is sent to anyone (FR-013). Compaction into replays is 005.

## match_leaves

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, seat)`: a seat is left at most once. |
| `seat` | smallint | 0..7. |
| `how` | text, not null | `resigned`, `forfeited`, `noShow`. |
| `step` | integer, not null | Steps resolved when the player left. |
| `left_at` | timestamptz, not null | |
| `acted` | boolean, not null | 002 `Leave.acted`: the player had had a submission of their own accepted by then. It decides between `all-left` and `never-started`. |

002 `LeaveRecord`, written by the `persistLeave` effect at once, before the seat message and any `finish` (002 host contract, section 10). An insert that finds the row already there changes nothing. Recovery passes every row to `resumeHost`.

## match_snapshots

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, step)`. |
| `step` | integer | 0 and every 25. |
| `host_state` | jsonb | 002 `HostState` with no open decision; contains the seed and hidden state, so this table is never read by any client-facing query while the match runs. jsonb does not keep key order, which the engine contract allows for (section 3, rule 4). |
| `created_at` | timestamptz | |

## As built (PR #44, migration `0002_matches`)

What the tables hold beyond the rows above; the reasons are in research.md, "Choices made while building wave 2".

- **A started match has no empty seat.** A `match_seats` row never has both `user_id` and `bot_id` (a check). While the match is `waiting` it may have neither: the lobby's empty seats have rows too. Once the match is `countdown`, `running` or `finished`, every seat row has exactly one. That rule reads two tables, so two triggers hold it, written by hand at the end of the migration; they answer like a check (SQLSTATE 23514, constraint name `match_seats_occupied_once_started`). The schema generator knows no triggers: a later generate neither writes nor drops them, and a migration that changes the rule writes its own SQL.
- **Not held by the database**: that a match has a row for each of its `seat_count` seats, and that a seat number is below `seat_count`. Persistence writes a row for every seat of the lobby.
- **Nothing is removed along with something else.** No reference cascades: removing a user who holds a seat or hosts a room is refused, and so is removing a match that has a seat, a step, a leave or a snapshot. A `user` row is never removed (003 keeps a tombstone).
- **Checks**: `status` is one of the five; `seat_count` 2 to 8; `seed` 64 lower-case hex characters; `room_code` 6 characters of the room alphabet; `step` and `spectator_delay_steps` not negative; a seat 0 to 7 in `match_seats` and `match_leaves`; `controller_final`, `left_how` and `how` within their lists; `match_steps.step` at least 1; `match_leaves.step` and `match_snapshots.step` not negative. Gap-free steps and the snapshot rhythm are the writer's to hold.
- **Nullability where the tables above do not say**: `created_at` (both) not null with `now()`; `started_at`, `ended_at` and `match_seats.joined_at` nullable; `match_steps.batch`, `seats`, `resolved_at` and `match_snapshots.host_state` not null; `status`, `spectator_delay_steps` and `lobby_changed_at` have no default, the writer says which.
- **The JSON columns** are untyped in `packages/db`, which does not import the engine; the server's persistence gives them their 002 types.

## Redis keys

| Key | Type | TTL | Content |
|---|---|---|---|
| `room:{matchId}` | string | 15 s, renewed every 5 s | `nodeId` holding the room (FR-023). |
| `m:{matchId}:pending` | hash: field `{seat}:{n}` → JSON `{action, cmdId, step, at}`, one per accepted revision in the order accepted, and field `#seq` holding the counter `n` (review of PR #51) | deadline + 10 min; moved to the reopened decision's deadline + 10 min after a refeed | Accepted, unresolved submissions (FR-022), every revision fed again as `submit` inputs in order after `resumeHost`, so a resent older revision can't undo a later one. |
| `rl:code:{userId}` / `rl:code:ip:{ip}` | token bucket | 1 min | Code lookups (FR-003), through 003's rate limiter (keys hashed as it does). |
| the limiter's bucket for room creation | token bucket | 1 h | 10 rooms an hour per identity. |
| `ticket:{sha256 of the ticket}` | string | 30 s | `{ userId, matchId }` for one upgrade; deleted when used (protocol contract, section 2). The ticket itself is never stored. |

## In-memory only

- The 002 `HostState`, including its reply memory for repeated command ids (current step and the one before; rebuilt on recovery by feeding the pending submissions again).
- The spectator buffer: every held `'spectator'` message with the number of steps resolved when it was sent (protocol contract, section 7).
- Chat messages (not stored at this milestone), and each sender's chat and command limits.
- The spectator buffer's released picture (the last released step message, the seats and the locked seats as released), from which a joining delayed spectator is answered.
- The last 32 lobby command ids of each identity with their answers.

## Status transitions

`waiting` belongs to the lobby, before the 002 host exists; the other statuses follow the host's phases.

```text
waiting --host starts (startHost)--> countdown --the first step after the start is stored--> running --decision is null--> finished (end_reason complete)
waiting --empty or idle 30 min--> aborted
running --match cap--> finished (end_reason cap)
countdown|running --no humans left, someone had acted--> finished (end_reason all-left, ranked by leave step)
countdown|running --no humans left, every human a no-show--> aborted (end_reason never-started)
countdown|running --cancel--> aborted (end_reason the cancel reason)
countdown|running --a rules function fails--> aborted (end_reason game-fault)
```

As built (ruling on PR #46, 2026-12-17): a match is `running` in storage from its first stored step after the start, not from the end of its countdown, because `resumeHost` cannot tell the two apart; `GET /api/rooms/:code` therefore shows `countdown` until the first step resolves.

Added by migration `0003` (ruling on PR #46, 2026-12-17): `matches.clock_preset` (text, nullable: the lobby's clock preset name, written by `createRoom`, `saveLobby` and `start`, read back by recovery, T047) and `matches.end_fault` (jsonb, nullable: `{ fn, message }` of a `game-fault` abort, as section 14 of the host contract asks a shell to store it; server-only, read by no route, never logged beyond `fn`).
