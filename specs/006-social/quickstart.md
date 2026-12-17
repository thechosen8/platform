# Quickstart: Validating Social

Run guide for M5. Command names follow the scripts planned in 001. Keep to two heavy jobs at once, two test workers, and remove the Compose test stack afterwards.

## Prerequisites

- 001-005 done: stack up, accounts and guests, live matches with spectators, settlement with the `match.settled` outbox event.
- The reference game `refbid` declares at least one game badge (`games/refbid/rules/src/badges.ts`).

## 1. Unit and property tests

```bash
bun run test --filter @chosen8/platform -- --maxWorkers=2
```

Expect green for `canReach` over every surface, friend state transitions and limits, badge helpers, and the pure evaluator.

## 2. Block matrix (M5 acceptance, SC-001)

```bash
docker compose -f compose.test.yml up -d postgres redis
bun run test:integration blocks -- --runtime bun
bun run test:integration blocks -- --runtime node
```

The suite creates A and B, A blocks B, and B then tries each surface in FR-002 (lobby, match and spectator chat live and in history, DM open, friend request, room invitation, notifications, presence). Expected: zero deliveries in either direction and the same neutral error code for every refused action.

## 3. Badge backfill equals live (M5 acceptance, SC-002)

```bash
bun run sim matches --game refbid --count 2000 --seed 7 --settle   # recorded history with live awards
bun run platform badges:backfill --all --shadow --compare
```

Expected: `0 differences` between `user_badges`/`badge_progress` and the shadow tables, including `awarded_at`.

## 4. Chat ordering under reconnects (SC-005)

`bun run sim load --scenario chat-reconnect` runs 50 clients in 5 conversations with 1,000 forced reconnects. Expected: each client's received sequence per conversation is gap-free and duplicate-free.

## 5. Notifications and presence (SC-003, SC-004)

Playwright with two browsers: friend request, accept, badge award, room invite; one browser offline for part of the run. Expected: live delivery within 2 s, all listed on return; presence online/in-game/offline transitions within the limits of FR-012.

## 6. Launch gate for lobby chat

Confirm `chat.lobby.public` is `false`. It is switched on only in 007's launch checklist, after reports and the moderation panel pass their checks.

## Cleanup

`docker compose -f compose.test.yml down -v`; remove `tools/sim/out/` artefacts of this run; confirm no test or browser processes remain.
