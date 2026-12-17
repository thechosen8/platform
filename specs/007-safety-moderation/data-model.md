# Data Model: Safety and Moderation

PostgreSQL through Drizzle in `packages/db`; Redis for buckets and caches.

## Role (`user_roles`)

`user_id` PK, `role` enum `moderator` | `admin`, `granted_by`, `granted_at`. Absence means player. Grants and removals are also written to `moderation_actions` (`role.grant`, `role.revoke`).

## Report (`reports`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| reporter_id | uuid | required; not equal to `target_id` |
| target_id | uuid | required; must be a human account (bots refused) |
| context_kind | enum `message` \| `profile` \| `match` | |
| context_id | text | message id, target user id, or match id |
| reason | enum `abuse` \| `hate` \| `spam` \| `cheating` \| `teaming` \| `name` \| `other` | |
| note | text | ≤ 500 characters |
| snapshot | jsonb | evidence (research R2); immutable |
| status | enum `open` \| `in_review` \| `closed` | `open → in_review → closed`, or `open → closed` |
| assigned_to | uuid null | never equal to `target_id` (FR-009) |
| outcome | enum `no_action` \| `actioned` null | set on close |
| created_at, closed_at | timestamptz | deleted 1 year after `closed_at` |

Unique `(reporter_id, context_kind, context_id)`. Daily limit enforced by the `report` bucket and checked again by count in the insert transaction.

## ModerationAction (`moderation_actions`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| target_id | uuid | |
| moderator_id | uuid | must hold a role at the time |
| action | enum `warn` \| `mute` \| `chat_ban` \| `rating_freeze` \| `ban` \| `hide_message` \| `reset_name` \| `reset_avatar` \| `void_results` \| `require_human_check` \| `close_report` \| `dismiss_flag` \| `reverse` \| `role.grant` \| `role.revoke` | `void_results` scope `{ gameId? }` (all pools of the game, or all games); reversal recomputes without the exclusion |
| scope | jsonb | e.g. `{ poolId }` for a freeze, `{ messageId }` for a hide |
| reason | text | required, ≤ 1000 characters |
| report_id / flag_id | bigint null | link to the source |
| reverses_id | bigint null | for `reverse` |
| created_at | timestamptz | |
| expires_at | timestamptz null | null = no end |

Append-only: the database role used by the application has INSERT and SELECT only on this table. Deleted 1 year after the later of `created_at` and `expires_at`, except bans without end.

Active sanction (derived): the latest action per `(target_id, action, scope)` not reversed and with `expires_at` null or in the future.

## SessionSignal (`session_signals`)

`user_id`, `net_hash`, `device_hash`, `first_seen`, `last_seen`; PK `(user_id, net_hash, device_hash)`. Deleted 90 days after `last_seen`. Raw addresses are never stored.

## SeparationPair (view or materialised table `separation_pairs`)

`user_a < user_b`, `reason` (`device` | `network`), `last_seen`. Read by 005's matchmaker hook through `fairplay/separation.ts`.

## PairStats (`pair_stats`)

| Field | Type | Rules |
|---|---|---|
| user_a, user_b | uuid | PK, `user_a < user_b` |
| game_id | text | PK part |
| games_together | int | rated matches only |
| non_aggression_observed | double | share of matches with neither acting against the other |
| non_aggression_expected | double | from honest-bot simulation, conditioned on seat distance |
| place_correlation | double | Spearman over shared matches |
| flag_state | enum `none` \| `flagged` \| `dismissed` | |
| flagged_at, updated_at | timestamptz | |

Re-flag after dismissal only if both measures worsen by the configured margin.

## DecisionEvidence (`decision_evidence`)

| Field | Type | Rules |
|---|---|---|
| match_id, step, user_id | ULID, int, uuid | PK all three; rated matches only |
| ix | jsonb null | interaction summary as sent (contract in reports-and-moderation.md); null if the client sent none |
| ix_plausible | boolean | server plausibility check against the orders |
| received_ms | int | server time from planning start to lock-in or last submission |
| decision_size | int | game-supplied size of the decision (for Lanternreach: owned shards plus orders given) |
| agreement | real null | 0..1 from the game's `decisionAgreement`, filled by the worker after settlement; null if the game has no reference bot |
| created_at | timestamptz | deleted after 90 days unless referenced by an open flag or report (FR-029, FR-041) |

## AutomationProfile (`automation_profiles`)

`user_id`, `game_id` (PK both); `decisions` int; `no_ix_share` real (signal a); `timing_cv` real and `timing_size_corr` real (signal b); `agreement_mean` real, `band_mean` real, `band_sd` real, `agreement_z` real (signal c, band = 200 shown rating points); `matches_24h_max` int, `longest_run_hours` real (signal d); `linked_flagged` int (signal e); `tripped` text[]; `updated_at`. Aggregates only; recomputable from `decision_evidence` while it exists.

## HumanCheck (`human_checks`) and the check requirement

`human_checks(id, user_id, purpose 'signup' | 'rated_queue', passed_at)`. `user_fairplay(user_id PK, needs_check boolean, set_at, reason)`: set when any automation signal trips; cleared by a passed `rated_queue` check; the rated queue (005) refuses with `QUEUE_HUMAN_CHECK` while it is set.

## Fairplay flag (`fairplay_flags`)

`id`, `kind` (`pair` | `automation`), `subject` jsonb (`{ userA, userB, gameId }` for pairs, `{ userId, gameId }` for automation), `numbers` jsonb (the stats that triggered it; for automation all five signals, which tripped, `strength` `weak` (one signal) or `strong` (two or more), and replay match ids), `status` (`open` | `closed`), `created_at`. Shown in the panel queue together with reports.

## PolicyVersion (`policy_versions`) and acceptance (`policy_acceptances`)

`policy_versions(kind 'privacy' | 'terms', version int, published_at, summary)`, PK `(kind, version)`. `policy_acceptances(user_id, kind, version, accepted_at)`, PK `(user_id, kind, version)`.

## WordList (`word_list`)

`term` PK (lower-case), `variants` text[], `added_by`, `added_at`. Loaded into memory by the filter and refreshed on a pub/sub message when edited.

## Redis

`rl:{bucket}:{subject}` token buckets; `sanctions:{userId}` cached active sanctions (TTL = earliest expiry, max 5 min); channels `sanctions:{userId}`, `wordlist`.
