# Research: Competitive Play

Phase 0 of the plan. Versions and API names below are to be confirmed at install time; nothing here was installed or tested.

## R1. Rating model for 3-8 player rankings

- **Decision**: Weng-Lin Bayesian rating through the `openskill` npm package (MIT), Plackett-Luce variant unless calibration (R3) shows another of the package's models fits better. One `algo_version` string pins the model, its parameters and the display constants.
- **Rationale**: Elo and Glicko-2 are defined for two players; applying them to an 8-player ranking needs a pairwise decomposition that over-counts each match. Weng-Lin takes a full ranking with ties directly and tracks uncertainty, which drives the provisional mark. The package ships its own types. Its author states it is free of patents; this is the author's statement, not a legal opinion.
- **Alternatives considered**: TrueSkill (comparable model, but Microsoft holds patent and trademark rights; status not verified, avoided); pairwise multiplayer Elo (simple, but counts one match as up to 28 pairwise games and has no uncertainty); Glicko-2 (two-player only).
- **Confirm at install**: the current version; the exact signatures of `rate(teams, { rank })`, `rating()`, `ordinal()`; the default `mu`/`sigma`; whether ties are expressed through equal ranks.

## R2. Display mapping

- **Decision**: shown = `round(1500 + 40 × (mu − 25))`; provisional while `sigma > σ_prov`; `ordinal = mu − 3·sigma` stored. Details in [contracts/rating-display.md](./contracts/rating-display.md).
- **Rationale**: Players know 1500-centred Elo numbers. Showing a mean-based number means a player's rating does not rise merely because the platform becomes more certain, which would happen if the shown number were the ordinal.
- **Alternatives considered**: showing the ordinal scaled (rises with match count alone; confusing); showing `mu` and `sigma` (not understood by players).
- **Open**: leaderboard order (FR-031). Default until the owner answers: rank by `ordinal` among established players, which is what the reviewed plan's stored `ordinal` column exists for, and show the shown rating beside it. If the owner picks option A, the index changes to `(pool_id, display DESC)` and `ordinal` stays stored for analysis.

## R3. Calibrating the provisional threshold

- **Decision**: Set `σ_prov`, the minimum rated-match count and the activity window from a simulation in `tools/sim/ratings/calibrate.ts`, and record the run (seed, population, result table) in `tools/sim/ratings/CALIBRATION.md` with the chosen values.
- **Method**: Create a synthetic population (for example 2,000 players) with hidden true skills drawn from a normal distribution. Form tables of 3-8 players through the real matchmaker schedule. Produce each table's finishing order by sampling performances (true skill plus noise, with the noise level estimated from bot-vs-bot Lanternreach results of different bot strengths in `tools/sim`). Run 50 rated matches per player. For each `sigma` value, measure the share of players whose shown rating is within 150 points of their shown rating after 50 matches. Pick the largest `sigma` at which that share is at least 80% (SC-007). Report the median number of matches needed to reach it.
- **Rationale**: The reviewed plan rejected the draft's hand-picked `sigma < 2.5` because nothing supported it. The share-within-range criterion is what players experience as "my rating stopped jumping".
- **Alternatives considered**: a fixed match count (ignores how informative 8-player matches are); keeping 2.5 (unsupported guess).

## R4. Idempotent settlement

- **Decision**: One transaction: `UPDATE matches … WHERE id = $1 AND status = 'running' RETURNING` as the guard; lock rating rows `FOR UPDATE` in ascending `user_id`; unique `(match_id, user_id, algo_version, run_id)` on `rating_events` with `ON CONFLICT DO NOTHING`; outbox row in the same transaction; consumers record `(consumer, event_id)` in `processed_events` in their own transactions. Full order in [contracts/settlement-transaction.md](./contracts/settlement-transaction.md).
- **Rationale**: The status guard makes the transaction a no-op once committed; the unique key is a second line of defence; fixed lock order prevents deadlocks between concurrent settlements sharing players (impossible today because a player is in one match at a time, but recompute and settlement can overlap).
- **Alternatives considered**: distributed lock in Redis (lost on Redis restart, still needs the database guard); settling in the worker (adds latency before players see their rating; the outbox already decouples downstream work).

## R5. Bit-for-bit recompute

- **Decision**: Recompute reads `rating_events` placements joined to `matches.ended_at`, orders by `(ended_at, match_id)`, and replays `rate` in that order on fresh ratings. Settlement uses the same function and the same ordering of team arrays (ascending seat). Numbers are stored as double precision; display is derived, never fed back.
- **Rationale**: JavaScript number arithmetic is deterministic for the same operations in the same order on Bun and Node; the risk is ordering, which the fixed sort removes. The recompute test compares every `mu`/`sigma` with `===`.
- **Alternatives considered**: storing only display numbers (cannot be recomputed); decimals in SQL (the model runs in TypeScript).
- **Exclusions (FR-023a)**: recompute takes an exclusion set read from `rating_exclusions`. For each match it rebuilds the rated set from `match_seats` (not from old `rating_events`), drops excluded accounts exactly like bots and closes up the remaining human places; a match with fewer than 3 remaining rated humans is skipped. Because the rating chain depends on order, the recompute restarts from the earliest match of an excluded account (ratings just before it are taken from the stored `rating_events` of the active run), and writes a new run id; the live ratings switch to the new run in one transaction. Reversal removes the exclusion and recomputes again, giving the original values exactly because the procedure is deterministic (R5).

## R6. Matchmaker shape

- **Decision**: A pure function `formTables(entries, now, schedule, separation) → { tables, remaining }` run once per second by a single server holding a Redis lock (`SET NX` with a short lease). Greedy: sort by wait time; for the longest-waiting entry, collect compatible entries within its current rating range and the separation rule; form a table if the count meets the current human requirement (cap 8).
- **Rationale**: Pure and testable with an injected clock; one node at launch, and the lock keeps it correct if a second node is added.
- **Alternatives considered**: per-join matching (unfair to long waiters); optimal grouping (unnecessary at launch scale).

## R7. Replays

- **Decision**: Replays are `{ config, steps[], leaves[] }` (002's replay `{ config, steps }` plus the leave records, which decide the final placements) compacted from `match_steps` and `match_leaves` into `match_replays` (gzip) by the worker after settlement; the viewer loads the frozen rules module from `games-registry` by `(config.gameId, config.rulesVersion)` and rebuilds every state with 002's `initialState` and `applyStep`. Snapshots every 25 steps (002) give fast seeking.
- **Rationale**: Uses the same code as the server (principle I); small storage; satisfies "every finished match replays" by construction, checked nightly by golden replays.
- **Alternatives considered**: storing full state per step (large, and it would hide reducer bugs instead of catching them).

## R8. Contradictions in the inputs and how they were resolved

- The architecture draft aborts a match when a seat makes no first move; the reviewed plan replaces that seat with a bot. Followed the plan; the absent player is rated as a leaver (spec Assumptions).
- The draft hard-codes `sigma < 2.5` and `games >= 10`; the plan requires calibration. Both are now outputs of R3.
- The draft ranks leaderboards by `mu − 3·sigma` while showing a `mu`-based number, which can show a lower number above a higher one. Raised as FR-031 for the owner.
