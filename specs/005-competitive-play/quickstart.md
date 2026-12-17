# Quickstart: Validating Competitive Play

Run guide for proving M4 end to end. Command names follow the scripts planned in 001; adjust if 001 names them differently. Respect the machine limits: at most two heavy jobs at once, test runners with two workers, and remove the Compose test stack after the run.

## Prerequisites

- 001-004 done: Compose stack (PostgreSQL, Redis, server, worker, web), accounts with verification, live matches with bots, reference game `refbid`.
- `openskill` installed and its version recorded in `packages/platform/package.json`.
- Provisional threshold calibrated: `tools/sim/ratings/CALIBRATION.md` exists with the chosen `σ_prov`.

## 1. Unit and property tests

```bash
bun run test --filter @chosen8/platform -- --maxWorkers=2
```

Expect green for: schedule functions, `formTables` with an injected clock, closed-up placements with bots and ties, display mapping table ([contracts/rating-display.md](./contracts/rating-display.md)), recompute equality on a generated history.

## 2. Settlement fault injection (M4 acceptance, SC-001)

```bash
docker compose -f compose.test.yml up -d postgres redis
bun run test:integration settlement -- --runtime bun
bun run test:integration settlement -- --runtime node
docker compose -f compose.test.yml down -v
```

The suite plays 50 scripted `refbid` matches of 3-8 humans, calls settlement twice in parallel per match, and kills the server once right after COMMIT and once right before it. Expected: `SELECT match_id, user_id, count(*) FROM rating_events GROUP BY 1,2 HAVING count(*) > 1` returns no rows; every outbox row is processed once per consumer.

## 3. Every finished match replays (SC-001, SC-009)

```bash
bun run sim replays --all-finished    # against the test database
bun run sim golden                     # golden set for every retained rules version
```

Expected: 0 mismatches between the replay's final placements and `match_seats.placement`.

## 4. Recompute equality (SC-002)

```bash
bun run platform ratings:recompute --pool refbid:ffa:standard --dry-run --compare
```

Expected: `0 differences` over every `(user, pool)`.

Exclusion (FR-023a): add a test account to `rating_exclusions`, recompute, and compare with a reference computation that treats that account's seats as bots; then remove the exclusion and recompute. Expected: zero differences in both directions (007 SC-013).

## 5. Queue behaviour (US3, US4)

With the stack up, `bun run sim load --scenario queue` starts scripted clients: 8 similar players (one table of 8 within 30 s), 4 players (one table of 4 humans + 4 bots when the schedule reaches 4), 2 players (no rated table; `queue.removed` or offer of casual), 1 guest in casual (table with 7 bots after the casual wait).

## 6. Pages without scripting

Playwright with JavaScript disabled opens a profile history, a match page and a leaderboard; each renders its content. With JavaScript on, the replay viewer steps forward and back and jumps to the last step.

## Cleanup

Stop scripted clients and the Compose test stack (`down -v`), delete `tools/sim/out/` artefacts from this run, and check no test processes remain.
