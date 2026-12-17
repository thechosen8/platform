# Data Model: Competitive Play

Tables are PostgreSQL through Drizzle in `packages/db`; queue state is Redis. `matches`, `match_seats`, `match_steps` and `match_snapshots` are created by 004; this feature adds the settlement columns and constraints listed here. Names follow the architecture draft with the review corrections (stored `ordinal`).

## RatingPool (`rating_pools`)

| Field | Type | Rules |
|---|---|---|
| id | serial PK | |
| game_id | text, FK `games.id` | required |
| key | text | required, e.g. `conquest:ffa:standard`; unique `(game_id, key)` |
| algo_version | text | the active rating method version for the pool, e.g. `wl-pl-1` |
| created_at | timestamptz | |

Pools are per game, mode and pace, never per table size.

## Rating (`ratings`)

| Field | Type | Rules |
|---|---|---|
| user_id | uuid, FK user | PK part |
| pool_id | int, FK `rating_pools.id` | PK part |
| mu | double precision | required, default from the model (25 at the time of writing; confirm at install) |
| sigma | double precision | required, > 0 |
| ordinal | double precision | required, always `mu − 3 × sigma`; written in the same statement as `mu`/`sigma` |
| display | integer | required, `round(1500 + 40 × (mu − 25))` under the pool's algo version |
| provisional | boolean | required, `sigma > σ_prov` of the algo version |
| games | integer | rated matches played in the pool, ≥ 0 |
| last_played_at | timestamptz | null until the first rated match |
| frozen | boolean | default false; set by 007 rating freeze |

Indexes: PK `(user_id, pool_id)`; `(pool_id, ordinal DESC) WHERE provisional = false`; `(pool_id, display DESC) WHERE provisional = false` (only if the owner picks FR-031 option A).

## RatingEvent (`rating_events`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| match_id | ULID, FK `matches.id` | required |
| user_id | uuid | required |
| pool_id | int | required |
| algo_version | text | required |
| rank_in_match | smallint | the closed-up human place used for rating (ties share) |
| mu_before, sigma_before, mu_after, sigma_after | double precision | required |
| display_before, display_after | integer | required |
| frozen | boolean | true when the player was frozen: after values equal before values |
| created_at | timestamptz | |

Unique `(match_id, user_id, algo_version, run_id)`. Append-only. A recompute writes rows under a new `algo_version` or, for exclusions, a new `run_id` (RatingExclusion below); settlement writes under the pool's active run; old rows are never deleted.

## RatingExclusion (`rating_exclusions`)

| Field | Type | Rules |
|---|---|---|
| user_id | uuid | PK part |
| pool_id | int | PK part |
| moderation_action_id | bigint | the 007 `void_results` action that added it |
| created_at, removed_at | timestamptz | `removed_at` set by the reversal; rows are never deleted |

Active exclusions (`removed_at IS NULL`) are applied by every recompute (FR-023a). A recompute writes its rating events under a new run id (`rating_events.run_id`, added here; unique key becomes `(match_id, user_id, algo_version, run_id)`), and `rating_pools.active_run_id` points to the run whose values are live.

## UserGameStats (`user_game_stats`)

`user_id`, `pool_id` (PK both), `games`, `wins` (place 1, ties count), `top_half`, `place_sum`, `streak` (consecutive top-half finishes). Updated in the settlement transaction for rated and casual matches; derived and recomputable from `match_seats`.

## Match settlement columns (added to 004's tables)

`matches`: `pool_id` (null for private rooms), `queue` (`ranked` | `casual` | `private`), `rated` (boolean, fixed at start), `seed` (revealed through the API only when `status = 'finished'`), `status` (`waiting` → `countdown` → `running` → `finished` | `aborted`), `ended_at`, `end_reason` (as in 004: the host's end kind `complete`, `cap` or `all-left` for a finished match, where `all-left` means the host ended the match because no human controlled any seat after some human had acted, and such a match is `finished`, never `aborted`; the abort reason for an aborted match; the game's own reason stays in `outcome.reason`), `settled_at`.

`match_seats`: `placement` (1-based, ties share; set at settlement), `left_at_step` (null if the human stayed), `controller_final` (`human` | `autopilot` | `bot`), `facts` (jsonb from the game's `facts`), `rated` (true only for verified humans in a rated match).

State transitions of `matches.status` owned here: `running → finished` only inside the settlement transaction, guarded by `WHERE status = 'running'`.

## MatchReplay (`match_replays`)

| Field | Type | Rules |
|---|---|---|
| match_id | ULID PK | |
| format | smallint | replay format version, starts at 1 |
| game_id, rules_version | text, int | copied from the match; the frozen rules module to load |
| blob | bytea | gzip of `{ config, steps: [{ step, batch }], leaves }`: the 002 `MatchConfig` (with the seed), the step batches, and the leave records, which the final placements need (002 engine contract, section 8) |
| step_count | int | |

Written by the worker from `match_steps` and `match_leaves` (004) after `match.settled`; `match_steps` rows may be deleted only after the replay is verified to reach the stored placements.

## LeaderboardSnapshot (`leaderboard_snapshots`)

`pool_id`, `taken_at` (PK both), `entries` jsonb `[{ rank, user_id, display, games }]` (top 100). Written weekly by the worker.

## Outbox (`outbox`) and ProcessedEvent (`processed_events`)

Created by 001 or here if absent. `outbox(id bigserial, topic text, key text, payload jsonb, created_at, processed_at)`; topic `match.settled` with key `match_id`, unique `(topic, key)`. `processed_events(consumer text, event_id bigint)`, PK both.

`match.settled` payload: `{ matchId, gameId, rulesVersion, poolId, rated, endedAt, endReason, seats: [{ seat, userId|null, botId|null, placement, controllerFinal, facts }], ratingDeltas: [{ userId, displayBefore, displayAfter }] }`.

## QueueEntry (Redis)

Key `q:{poolId}:{queue}` sorted set by join time; hash `qe:{userId}` = `{ poolId, queue, joinedAt, displayAtJoin, provisional, connId }` with a TTL refreshed by the home socket heartbeat (grace 30 s). `SET NX` on `qe:{userId}` enforces one entry per user; a user with a running match is refused by checking 004's active-match key.

## Validation rules (from the spec)

- FR-011: `matches.rated = true` requires `queue = 'ranked'` and at least 3 seats with verified human users at start.
- FR-014: unique `rating_events(match_id, user_id, algo_version, run_id)`; unique `outbox(topic, key)`.
- FR-015: a seat with `left_at_step` set has a placement below every seat without it at that step (asserted by the host, re-checked in settlement).
- FR-021: `rank_in_match` values are the human places closed up, ties preserved.
