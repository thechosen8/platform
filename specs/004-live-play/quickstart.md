# Quickstart: Live Play

**Feature**: 004-live-play | **Date**: 2026-12-17

Validation guide for milestone M3. Sections B, C and D are the acceptance check (spec SC-001 to SC-003). Message names are in [contracts/realtime-protocol.md](./contracts/realtime-protocol.md).

## A. Prerequisites

- 001 and 002 complete, 003 at least through its guest wave; development stack running (`docker compose -f deploy/compose.yaml -f deploy/compose.dev.yaml up -d`), which sets `ROOM_TOOL_GAMES=1` so a room can be made for the reference game (research R15).
- Commands below run from `apps/web` with the repository's own script; never `bunx` or `npx`.
- Check free RAM before Playwright (8 contexts in one browser need roughly 2-3 GB); run with `--workers=1`; stop the stack and remove its volumes afterwards.

## B. Eight sessions finish a match (acceptance, part 1)

```bash
bun run test:e2e tests/live/eight-players.spec.ts --workers=1
```

Expected: one context creates a room for refbid (sealed, 8 seats), seven join by code, the host starts, all play scripted legal bids to the end, and all 8 pages show the same final ranking. Repeat with `--grep sequential` for the sequential variant.

Manual version: open 8 private windows (or 8 profiles), create a room in one, join with the others by code, play to the end.

## C. Reopened tab resumes within 2 s (acceptance, part 2)

```bash
bun run test:e2e tests/live/reopen-tab.spec.ts --workers=1
```

Expected: after one player submits a bid, their page is closed and the match URL reopened; the test measures from navigation start to the board showing the current step and the player's submitted bid. Pass: under 2,000 ms.

## D. Server restart mid-match (acceptance, part 3)

```bash
bun run test:e2e tests/live/server-restart.spec.ts --workers=1
# or manually, during a running match:
docker compose restart server
```

Expected: all pages show "reconnecting", then continue from the same step; bids submitted before the restart are still shown as submitted; no seat is timed out because of the outage (the open decision restarts with its full time, at least 15 s). Repeat with `SERVER_RUNTIME=node`.

## E. Further checks

- Integration suite on both runtimes, from `apps/server` with `REQUIRE_DB_TESTS=1`, `DATABASE_URL`, `REDIS_URL` and `TEST_RUNTIME=bun` then `node`: `bun run test test/live --maxWorkers=2` (8 scripted clients, client kill and resync, server kill and resume, duplicate command ids, stale steps).
- Leak inspection: `bun run test test/live/no-leak.int.test.ts --maxWorkers=2` in `apps/server` records every outgoing frame over 100 matches and checks no frame to a seat or spectator contains another seat's hand, any pending bid, or the seed before `match.end`.
- Schemas: `bun run schema:check` in `packages/protocol` fails when the committed JSON Schema documents differ from what the definitions generate.
- Absence: in a 4-seat room, close one player's tab for two decisions → seat shows autopilot, then bot; the returning player sees "forfeited".
- Spectators: open the match link in a context with no seat → live spectator view; set `spectator_delay_steps = 2` on a test match → spectator lags by 2 steps.
- Clocks: set one context's clock offset with Playwright's clock API; the displayed remaining time still matches the others within 0.5 s.

## F. Recording the acceptance check

Record in the milestone PR: the three Playwright runs (both runtimes for D), the measured resume time, the leak-inspection result, and the browser and runtime versions.
