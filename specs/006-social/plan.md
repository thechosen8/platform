# Implementation Plan: Social

**Branch**: `006-social` (no git branch; folder created directly) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: Written to the output of the `/speckit-plan` command. Depends on 001, 002, 003, 004 and on 005's outbox event `match.settled`.

## Summary

Milestone M5 adds the social layer. Blocks are one table read by a single filter (`canReach(from, to, surface)`) that every chat delivery, friend request, invitation, notification and presence fan-out calls. Chat uses one model for four conversation kinds: messages get a per-conversation sequence number from PostgreSQL, are published through Redis pub/sub to the home socket (lobby, direct) or the match socket (match, spectator), and are filtered for blocks at delivery. Presence is a Redis connection counter with a TTL, fanned out to online friends. Notifications and badges are outbox consumers in `apps/worker`. Badges are declared as pure rules (`BadgeRule`) by the platform and by each game's registry entry; the evaluator runs them over recorded events and stores awards and progress in the same transaction as its `processed_events` row, so a backfill over the same events yields the same awards.

## Technical Context

**Language/Version**: TypeScript (strict), Bun with Node fallback (001).

**Primary Dependencies**: Hono WebSockets, Drizzle + `postgres`, `ioredis`, Zod, SvelteKit. No new dependency.

**Storage**: PostgreSQL (friendships, blocks, conversations, messages, notifications, badges, awards, progress, platform events); Redis (presence counters, pub/sub channels, chat id de-duplication).

**Testing**: Vitest (two workers) and fast-check for the block filter, badge helpers and evaluator; protocol integration tests on Bun and Node with PostgreSQL and Redis; Playwright for block, friend and chat flows.

**Target Platform**: Linux VPS with Docker Compose; evergreen browsers.

**Project Type**: Web service plus web application in the monorepo.

**Performance Goals** (targets set by this plan): chat message from send to delivery under 300 ms p95 on one node; presence fan-out under 5 s; badge evaluation keeps up with 250 concurrent matches finishing every 15-25 minutes.

**Constraints**: Block filter applied at delivery and in history queries; exactly-once awards and notifications; backfill equals live; public lobby chat gated on 007.

**Scale/Scope**: The M6 load profile (2,000 sockets); lobby chat per game; message retention 90 days.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | Badge rules are pure functions of an event and stored progress; game facts come from the pure reducer at match end (`facts`), so badges never re-run a game. |
| II | Server Authority, Per-Player Views | Pass | Match chat never carries game state; spectator chat is a separate conversation players do not receive; presence exposes only "in a game" and the delayed spectator link. |
| III | The Engine Knows No Game | Pass | Game badges are exported by `games/*` and registered through `games-registry`; `packages/platform` evaluates `BadgeRule` values without importing any game. |
| IV | Proven by Tests and Simulation | Pass | Block-surface matrix test, backfill-equals-live test over simulated histories, reconnect chat ordering test. |
| V | Settled Once, Recomputable Forever | Pass | Awards and progress are derived from `match.settled` and other recorded events; `processed_events` gives exactly-once; backfill recomputes from history. |
| VI | Original Work Only | Pass | Badge names and art are original; game badges use each game's own glossary. |
| VII | Small, Portable, Explicit | Pass | No new dependency; one filter function and one badge evaluator instead of per-surface logic. |
| VIII | Players First | Pass | Blocks before any chat; lobby chat off until 007's reporting and moderation exist; guests limited to quick phrases; presence visible to friends only; status shown with text and icon, not colour alone. |

Post-design re-check: unchanged. Note under VIII: the milestone order (M5 before M6) conflicts with "public chat MUST NOT ship before blocking, reporting and moderation exist"; FR-019 and the launch gate in quickstart step 6 keep the platform compliant.

## Project Structure

### Documentation (this feature)

```text
specs/006-social/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── badge-rule.md
│   └── chat-presence-messages.md
├── checklists/
│   └── requirements.md
└── spec.md
```

### Source Code (repository root)

```text
packages/platform/src/
├── social/
│   ├── blocks.ts           # canReach(from, to, surface), block/unblock
│   ├── friends.ts          # requests, accept, decline cool-down, limits
│   └── presence.ts         # connection counter, status, friend fan-out
├── chat/
│   ├── conversations.ts    # lobby / match / spectator / dm, membership, dm_key
│   ├── send.ts             # validate, sequence, store, publish
│   └── history.ts          # paged history with block filter
├── notifications/
│   └── notify.ts           # create once per (kind, source event), list, mark read
└── badges/
    ├── types.ts            # BadgeRule, PlatformEvent (contracts/badge-rule.md)
    ├── helpers.ts          # countAtLeast, fact, ratingReached, placementStreak
    ├── platform-badges.ts  # starter platform set
    ├── evaluate.ts         # pure: (rules, event, ctx) -> awards + progress
    └── backfill.ts         # replays recorded events through evaluate
packages/db/src/schema/social.ts       # friendships, blocks, conversations, members, messages
packages/db/src/schema/badges.ts       # badges, user_badges, badge_progress, platform_events
packages/db/src/schema/notifications.ts
packages/protocol/src/home/{chat,presence,notif}.ts
packages/protocol/src/match/chat.ts
packages/games-registry/src/index.ts   # adds `badges` to each registry entry
games/refbid/rules/src/badges.ts       # reference game badges (test fixture)
apps/server/src/ws/home/{chat,presence,notif}.ts
apps/server/src/ws/match/chat.ts
apps/worker/src/consumers/{badges,notifications}.ts
apps/web/src/routes/{friends,messages,notifications}/
apps/web/src/routes/u/[handle]/badges/
packages/ui-kit/src/{ChatPanel,PresenceDot,NotificationBell,BadgeCard}.svelte
```

**Structure Decision**: The constitution's layout. Domain logic sits in `packages/platform` (pure where possible), socket handlers in `apps/server`, consumers in `apps/worker`, pages in `apps/web`, shared widgets in `packages/ui-kit`.

## Complexity Tracking

No violations. The `platform_events` table (recorded non-match events such as `friend.accepted`) is required so badge backfill can run over everything badges read; matches already have `match_seats` and `rating_events`.
