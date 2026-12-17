# Data Model: Live Play

**Feature**: 004-live-play | **Date**: 2026-12-17

PostgreSQL tables in `packages/db/src/schema/matches.ts`, created by migrations (001); Redis keys for transient state. Shapes stored in JSON columns are defined in [002's data model](../002-engine-core/data-model.md). Columns needed only by later milestones (`pool_id`, `settled_at`, ratings) are added by those milestones as additive migrations.

## matches

| Column | Type | Rules |
|---|---|---|
| `id` | text (ULID), PK | |
| `game_id` | text, not null | Registered game. |
| `rules_version` | integer, not null | Frozen version the match runs under. |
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
| `node_id` | text, nullable | Process running the room (mirrors the Redis lease for inspection). |
| `next_deadline_at` | timestamptz, nullable | Indexed; used by recovery and later slow-pace play. |
| `step` | integer, not null, default 0 | Last resolved step. |
| `created_at`, `started_at`, `ended_at` | timestamptz | |
| `end_reason` | text, nullable | From the outcome or abort. |
| `outcome` | jsonb, nullable | 002 `Outcome`. |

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
| `left_how` | text, nullable | `resigned`, `forfeited`, `noShow`. |
| `left_at_step` | integer, nullable | |
| `missed_total` | integer, not null, default 0 | |
| `placement` | smallint, nullable | Set at finish. |

## match_steps

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, step)`. |
| `step` | integer | Gap-free from 1. |
| `batch` | jsonb | 002 `StepRecord.batch`. |
| `resolved_at` | timestamptz | |

Inserted before the step is broadcast (FR-013). Compaction into replays is 005.

## match_snapshots

| Column | Type | Rules |
|---|---|---|
| `match_id` | text, FK → matches | PK `(match_id, step)`. |
| `step` | integer | 0 and every 25. |
| `host_state` | jsonb | 002 `HostState`; contains the seed and hidden state, so this table is never read by any client-facing query while the match runs. |
| `created_at` | timestamptz | |

## Redis keys

| Key | Type | TTL | Content |
|---|---|---|---|
| `room:{matchId}` | string | 15 s, renewed every 5 s | `nodeId` holding the room (FR-023). |
| `m:{matchId}:pending` | hash seat → JSON `{action, cmdId, at}` | deadline + 10 min | Unresolved submissions (FR-022). |
| `rl:code:{userId}` / `rl:code:ip:{ip}` | token bucket | 1 min | Code lookups (FR-003). |

## In-memory only

- Per-match seen command ids (cleared on step change; rebuilt from pending on recovery).
- Spectator ring buffer of `spectator_delay_steps` entries.
- Chat messages (not stored at this milestone).

## Status transitions

```text
waiting --host starts--> countdown --countdown ends--> running --outcome--> finished
waiting --empty or idle 30 min--> aborted
running --no humans left, someone had acted--> finished (end_reason all-left, ranked by leave order)
running --no humans left, every human a no-show--> aborted (end_reason never-started)
```
