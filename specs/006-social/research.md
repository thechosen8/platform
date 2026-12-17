# Research: Social

Phase 0 of the plan. No library is added; API names of Hono's WebSocket helpers and `ioredis` are confirmed at install time (001).

## R1. Where the block filter runs

- **Decision**: One function `canReach(from, to, surface)` in `packages/platform/src/social/blocks.ts`, applied at delivery (fan-out to each recipient socket), in history queries (`WHERE sender_id NOT IN blocked set`), and before creating requests, invitations, notifications and presence fan-out. Each connection caches its user's block set and refreshes it on a `blocks:{userId}` pub/sub message.
- **Rationale**: Filtering at send time cannot handle a block made after the message was stored; filtering at delivery and in history covers both. One function makes the M5 acceptance check ("a block applies everywhere") a matrix test over surfaces.
- **Alternatives considered**: per-surface checks (easy to miss one); client-side hiding (leaks the content to the blocked party's target).

## R2. Chat ordering and catch-up

- **Decision**: `UPDATE conversations SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq` and the message insert in one transaction; publish `conv:{id}` after commit. Clients resume with `hello { resume: [{ ch, seq }] }`; the server sends up to 100 missed messages, then a `chat.gap` and the client pages history over HTTP. Command ids are de-duplicated with a 2-minute Redis `SET NX`.
- **Rationale**: A per-conversation sequence gives one order for everyone and makes gaps detectable. The row lock on the conversation serialises writers of one conversation only.
- **Alternatives considered**: timestamps (ties and clock skew); a global sequence (one hot row for the whole platform).
- **Risk**: the lobby conversation of a busy game is one hot row. At the 007 chat rate limit (one message per 1.5 s per user) and launch scale this is acceptable; if not, the lobby can be split into rooms later.

## R3. Presence

- **Decision**: Redis `presence:{userId}` hash `{ conns, status }` with a 60 s TTL refreshed by the 20 s heartbeat; increments on connect, decrements on close; status `in-game` while a match socket for a running match is open. Changes publish to `user:{friendId}` for each online friend. Offline is declared when the key expires or `conns` reaches 0 (FR-012: within 90 s worst case).
- **Rationale**: Matches the architecture draft; needs no database writes on every connect.
- **Alternatives considered**: database presence table (write-heavy); polling by clients (slow, wasteful).

## R4. Badge rules and exactly-once awards

- **Decision**: `BadgeRule` values (contract in [contracts/badge-rule.md](./contracts/badge-rule.md)) evaluated by a pure function over a `PlatformEvent` and a context of stored stats, progress and facts. The worker processes outbox events in id order; for each event it evaluates all rules subscribed to its type and, in one transaction, inserts awards (`ON CONFLICT (user_id, badge_id) DO NOTHING`), upserts progress and inserts `processed_events (consumer='badges', event_id)`.
- **Rationale**: The transaction makes the effect exactly-once; purity makes backfill reproduce live results.
- **Alternatives considered**: evaluating badges inside settlement (couples platform settlement to every badge; slows the critical path); a rules engine dependency (unneeded).

## R5. Making backfill equal live

- **Decision**: Backfill resets progress and awards for the badges being backfilled into a shadow table, replays every recorded event that the rules subscribe to in the original outbox order, and compares with live. Rules may read only the event, the stored progress they own, and facts stored with the match, never the current time or current ratings. Award date = the event's `created_at`.
- **Rationale**: If a rule could read "now" or mutable state, backfill would diverge. The context object exposes only replay-safe data.
- **Consequence**: Non-match events that badges read (friend accepted, account upgraded) are recorded in `platform_events` and also published to the outbox, so backfill can see them.

## R6. Notification de-duplication

- **Decision**: `notifications` has a unique `(user_id, kind, source_key)` where `source_key` is the triggering event id (or request id); creation uses `ON CONFLICT DO NOTHING`; live push happens after commit through `user:{id}`.
- **Rationale**: At-least-once outbox delivery plus a unique key gives at-most-once visible notifications.

## R7. Lobby chat gate

- **Decision**: A runtime setting `chat.lobby.public` (default `false`) stored in a small `settings` table (created here if 001 has none) and editable by staff without a deploy; when false, lobby conversations accept only staff accounts. The 007 launch checklist flips it.
- **Rationale**: Resolves the order conflict between the plan's M5/M6 and constitution principle VIII without delaying M5 work.

## R8. Contradictions in the inputs

- Constitution VIII vs. milestone order: handled by R7 and FR-019.
- The architecture draft lists "notifications arrive both live and on resume" as part of the M5 check while the reviewed plan's M5 check names only blocks and badge backfill. Both are kept: the plan's checks are SC-001/SC-002; notification delivery is SC-003.
