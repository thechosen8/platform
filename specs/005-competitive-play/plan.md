# Implementation Plan: Competitive Play

**Branch**: `005-competitive-play` (no git branch; folder created directly) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: Written to the output of the `/speckit-plan` command. Depends on 001 foundation, 002 engine core, 003 accounts and profiles and 004 live play.

## Summary

Milestone M4 turns finished matches into trusted results. A matchmaker in `apps/server` forms ranked and casual tables from Redis-backed queues, relaxing the required human count from 8 to 3 and the rating range over time, and fills empty seats with bots. When the match host (002/004) emits `finish`, one idempotent PostgreSQL transaction in `packages/platform` stores the result, updates ratings with the `openskill` library (Weng-Lin model, multiplayer ranks with ties) and writes a `match.settled` outbox row. The worker consumes the outbox for leaderboard snapshots and replay compaction (badges and notifications are 006). Ratings are shown as one Elo-style number derived from the model's mean, with a provisional mark while the uncertainty is above a threshold calibrated by simulation in `tools/sim`. Replays re-run the frozen rules version from the stored seed and step batches.

### From Elo to the number players see

Elo updates two players from one win, loss or draw. A table here ends in a ranking of 3-8 humans with possible ties, so the platform uses the Weng-Lin Bayesian model (`openskill`), which takes the whole ranking at once. Each player has `mu` (estimated skill, default 25) and `sigma` (uncertainty, default 25/3). The mapping, fixed in [contracts/rating-display.md](./contracts/rating-display.md):

| Quantity | Formula | Use |
|---|---|---|
| Shown rating | `round(1500 + 40 × (mu − 25))` | The one number on profiles, match pages, leaderboards. New players show 1500. |
| Provisional | `sigma > σ_prov` (calibrated, see research R3) | Shows the "?" mark; excludes from leaderboards. |
| Ordinal | `mu − 3 × sigma`, stored in `ratings.ordinal` | Cautious estimate; the leaderboard order (FR-031, decided by Mihailo on 2026-12-18). |
| Shown change | `display_after − display_before` | "+14" after a match. |

Bots are removed and human places closed up before `rate` is called (FR-021). The scale factor 40 makes one default `sigma` (8.33) equal to about 333 shown points, so a new player's plausible range (±3 sigma) is roughly 500-2500. How far an established rating moves per match is measured in the calibration run (R3), not assumed. The constants are pinned per `algo_version`; changing them is a recompute (FR-023).

## Technical Context

**Language/Version**: TypeScript (strict, `exactOptionalPropertyTypes`), runtime Bun with Node as the maintained fallback (versions confirmed at install time, per 001).

**Primary Dependencies**: Hono (HTTP + WebSocket), Drizzle ORM with the `postgres` driver, `ioredis`, Zod (protocol schemas), `openskill` (rating model; version and the exact `rate` / `ordinal` signatures confirmed at install time), SvelteKit for pages. No other new dependency.

**Storage**: PostgreSQL (results, ratings, rating events, leaderboard snapshots, replays, outbox); Redis (queue entries, matchmaker lock, 60 s leaderboard cache).

**Testing**: Vitest (two workers) for units and properties with fast-check; protocol integration tests against PostgreSQL and Redis in Compose, run with the server on Bun and on Node; Playwright for history, match page and replay viewer; `tools/sim` for rating calibration and replay checks.

**Target Platform**: Linux VPS with Docker Compose (001); evergreen desktop and mobile browsers.

**Project Type**: Web service plus web application inside the monorepo.

**Performance Goals** (targets set by this plan, checked in the M6 load test): Settlement transaction under 50 ms p95 for an 8-seat match; matchmaker pass under 20 ms for 2,000 queued entries; leaderboard page served from cache under 50 ms.

**Constraints**: Exactly-once rating effect under retries and crashes; deadlock-free settlement under concurrent matches; recompute reproduces ratings bit for bit (deterministic ordering and floating-point path); no game imports in `packages/platform`.

**Scale/Scope**: Launch scale of the M6 target: 250 concurrent matches, a few thousand rated players per pool.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | Replays and recompute call the frozen rules version's pure `setup`/`resolve`; no rules code is added here. |
| II | Server Authority, Per-Player Views | Pass | The omniscient replay view is served only for finished matches; running matches stay on 004's per-seat views; the seed is revealed only at settlement. |
| III | The Engine Knows No Game | Pass | Matchmaking, settlement and ratings live in `packages/platform` and work on `Outcome` placements from the engine contract; games are resolved through `games-registry`. |
| IV | Proven by Tests and Simulation | Pass | Fault-injection settlement test, recompute equality test, golden replays nightly, provisional threshold set from `tools/sim` evidence. |
| V | Settled Once, Recomputable Forever | Pass | One transaction guarded by `status='running'`; unique `(match_id, user_id, algo_version, run_id)`; outbox consumers deduplicate; recompute from `rating_events` placements. |
| VI | Original Work Only | N/A | No game content; `openskill` chosen over TrueSkill to avoid a patented, trademarked method. |
| VII | Small, Portable, Explicit | Pass | One new dependency (`openskill`, MIT); runs in existing services; no runtime-specific code. |
| VIII | Players First | Pass | Rated play only for verified accounts; guests get the casual queue; rating shown as a number plus text, never colour alone; pages work without scripting. |

Post-design re-check (after data-model and contracts): all rows unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/005-competitive-play/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── settlement-transaction.md
│   ├── rating-display.md
│   └── queue-protocol.md
├── checklists/
│   └── requirements.md
└── spec.md
```

### Source Code (repository root)

```text
packages/platform/src/
├── matchmaking/
│   ├── queue.ts            # queue entries in Redis, join/leave, one-entry-per-user guard
│   ├── schedule.ts         # widening schedules (humans required, rating range) as pure functions of wait time
│   ├── matchmaker.ts       # pure table-forming pass: entries + now -> tables
│   └── separation.ts       # pair predicate; distinct-accounts default, 007 supplies pairs
├── settlement/
│   ├── settle.ts           # the idempotent transaction (contracts/settlement-transaction.md)
│   └── placements.ts       # drop bots, close up human places, keep ties
├── ratings/
│   ├── model.ts            # openskill wrapper, pinned parameters, algo_version
│   ├── display.ts          # mu/sigma -> shown number, provisional flag (contracts/rating-display.md)
│   └── recompute.ts        # replay rating_events placements under an algo_version
└── leaderboards/
    └── query.ts            # established-player query and cache key
packages/db/src/schema/
├── ratings.ts              # rating_pools, ratings, rating_events, user_game_stats
├── matches-results.ts      # columns added to matches / match_seats for settlement, match_replays
└── leaderboards.ts         # leaderboard_snapshots
packages/protocol/src/home/queue.ts      # queue.join / queue.leave / queue.status / queue.matched
apps/server/src/
├── matchmaker-loop.ts      # runs the pure pass every second under a Redis lock, creates matches (004)
└── routes/{history,matches,leaderboards,replays}.ts
apps/worker/src/consumers/
├── leaderboard-snapshots.ts
└── replay-compaction.ts
apps/web/src/routes/
├── play/[game]/            # queue UI
├── u/[handle]/history/     # SSR match history
├── m/[matchId]/            # SSR match page + replay viewer
└── leaderboards/[pool]/    # SSR leaderboard
packages/ui-kit/src/ReplayScrubber.svelte
tools/sim/ratings/calibrate.ts   # provisional-threshold calibration
tools/sim/replays/golden.ts      # golden replay set per retained rules version
```

**Structure Decision**: The constitution's layout. Pure logic (schedules, the matchmaker pass, placement closing, display mapping, recompute) sits in `packages/platform` without I/O so it is unit-testable; `apps/server` and `apps/worker` hold the loops and consumers; `apps/web` holds the SSR pages.

## Complexity Tracking

No violations. The outbox and `processed_events` table are required by principle V (exactly-once downstream effects), not added complexity.
