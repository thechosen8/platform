# Data Model: Social

PostgreSQL through Drizzle in `packages/db`, plus Redis keys for presence and fan-out. User ids are 003's user ids.

## Friendship (`friendships`)

| Field | Type | Rules |
|---|---|---|
| user_lo, user_hi | uuid | PK `(user_lo, user_hi)`, check `user_lo < user_hi` (one row per pair, so mutual requests collapse) |
| status | enum `pending` \| `accepted` | |
| requested_by | uuid | one of the pair |
| created_at, accepted_at | timestamptz | |

Transitions: none → `pending` (request) → `accepted` (other side accepts, or other side also requests) → deleted (remove, block, or decline). A decline inserts a `friend_declines` row.

`friend_declines(from_id, to_id, declined_at)`: FR-009 counts rows of the last 30 days; 3 or more refuses a new request.

Limits (FR-010): accepted friendships per user ≤ 500; pending with `requested_by = user` ≤ 100.

## Block (`blocks`)

`blocker_id`, `blocked_id` (PK both), `created_at`. Check `blocker_id <> blocked_id`. Applied in both directions by `canReach`. Creating a block deletes the pair's friendship and pending requests in the same transaction (FR-003) and publishes `blocks:{userId}` for both users.

## Conversation (`conversations`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| kind | enum `lobby` \| `match` \| `spectator` \| `dm` | |
| game_id | text | lobby only |
| match_id | ULID | match and spectator only; unique `(match_id, kind)` |
| dm_key | text | dm only: `"{user_lo}:{user_hi}"`, unique |
| last_seq | bigint | default 0; incremented per message |

`conversation_members(conv_id, user_id, last_read_seq, joined_at)`: PK both. Used for dm and match (players) to keep unread counts; lobby and spectator chats have no membership rows.

## Message (`messages`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| conv_id | bigint FK | |
| seq | bigint | unique `(conv_id, seq)` |
| sender_id | uuid, null after account deletion | |
| body | text | ≤ 500 characters after trimming; empty refused |
| phrase_id | text | set instead of `body` for quick phrases (guests) |
| created_at | timestamptz | deleted after 90 days (nightly job) |
| hidden_by | uuid | moderator who hid it (007); hidden messages are not delivered or listed |

Exactly one of `body` and `phrase_id` is set.

## Notification (`notifications`)

| Field | Type | Rules |
|---|---|---|
| id | bigserial PK | |
| user_id | uuid | |
| kind | enum `friend.request` \| `friend.accepted` \| `badge.awarded` \| `room.invite` \| `moderation.notice` | |
| source_key | text | triggering event or request id; unique `(user_id, kind, source_key)` |
| actor_id | uuid null | the other user, used by the block filter |
| payload | jsonb | display data |
| created_at, read_at | timestamptz | |

Retention: newest 200 per user, at most 90 days.

## Badge (`badges`)

| Field | Type | Rules |
|---|---|---|
| id | text PK | `platform:first-rated`, `conquest:full-heartring` (scope prefix + slug) |
| scope | text | `platform` or a game id |
| name, description | text | original wording |
| tier | smallint | 1-3 |
| hidden | boolean | |
| rated_only | boolean | default true |
| rule_version | int | bumped when the rule's logic changes |
| progress_target | int null | set for badges with progress |
| retired_at | timestamptz null | retired badges stay on profiles, are no longer evaluated |

Rows are synchronised at deploy from the declared `BadgeRule` values; the code is the source.

`user_badges(user_id, badge_id, awarded_at, event_id, rule_version)`: PK `(user_id, badge_id)`.
`badge_progress(user_id, badge_id, value, updated_at)`: PK both.

## PlatformEvent (`platform_events`)

`id` bigserial, `type` (`friend.accepted` | `account.upgraded` | `account.verified` | ...), `user_ids` uuid[], `payload` jsonb, `created_at`. Written in the same transaction as the action, together with its outbox row. Match events are not duplicated here; `match.settled` and `rating.changed` are read from the outbox payloads and `match_seats` / `rating_events` (005).

## Presence (Redis)

`presence:{userId}` hash `{ conns: int, status: 'online' | 'in-game', matchId? }`, TTL 60 s. Channels: `user:{id}` (presence, notifications, block updates), `conv:{id}` (chat).

## Starter badge set (proposal for the owner)

| Id | Condition | Rated only |
|---|---|---|
| `platform:first-rated` | First settled rated match | yes |
| `platform:top-half-10` | 10 top-half finishes (progress) | yes |
| `platform:winner` | First 1st place (ties count) | yes |
| `platform:full-table` | Finish a rated match with 8 humans | yes |
| `platform:first-friend` | First accepted friendship | n/a |
| `platform:streak-3` | 3 top-half finishes in a row | yes |
| Game badges | Declared by each game; Lanternreach's are listed in 008 | per badge |
