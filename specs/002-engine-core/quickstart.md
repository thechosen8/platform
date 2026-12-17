# Quickstart: Engine Core

**Feature**: 002-engine-core | **Date**: 2026-12-17

Validation guide for milestone M1. Commands and flags are the planned interface; they are finalised in the tasks. Requires 001 (install, test and boundary commands).

## A. Unit and lifecycle tests (Stories 1 and 2)

```bash
bun install --frozen-lockfile
bun run test --filter @chosen8/engine
bun run test --filter @chosen8/refbid-rules
```

Expected: all pass. The lifecycle suite lists one named test per path in spec SC-002 (bank time, timeout default, autopilot, reclaim, forfeit by missed decisions, forfeit by time, no-show, resign, all humans gone settled from leave order, every human a no-show ending without result, match cap).

## B. Property kit (Story 3)

```bash
bun run test --filter @chosen8/engine-testkit
bun run test --filter @chosen8/refbid-bots
```

Expected: the kit passes on refbid, in its own tests and in refbid's run of it (`games/refbid/bots/test/properties.test.ts`), and every deliberately broken copy in `packages/engine-testkit/test/broken-games/` fails exactly the property it targets. Each failure message contains a seed, a step and a reproduce command.

## C. Simulator on both runtimes (Story 4, acceptance check)

```bash
# small run, both variants, every seat count
bun  tools/sim/match.ts --game refbid --variant sealed     --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-bun
node tools/sim/match.ts --game refbid --variant sealed     --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-node
cmp .scratch/sim-bun/hashes.txt .scratch/sim-node/hashes.txt && echo identical

# acceptance check: 10,000 matches in total, spread evenly over both variants and seat counts 2-8
# (--matches is per variant and seat count; --total is for the whole run)
# CI nightly does the same; locally run one runtime at a time
bun  tools/sim/match.ts --game refbid --variant all --seats 2-8 --total 10000 --seed 1 --out .scratch/sim-bun
node tools/sim/match.ts --game refbid --variant all --seats 2-8 --total 10000 --seed 1 --out .scratch/sim-node
cmp .scratch/sim-bun/hashes.txt .scratch/sim-node/hashes.txt
rm -rf .scratch/sim-bun .scratch/sim-node
```

Expected: exit code 0 on both, identical hash files, and a summary with finish rate 100%.

Reproducing a failure: copy the printed `reproduce` line, for example `bun tools/sim/match.ts --game refbid --variant sealed --seats 6 --replay-seed <seed>`, and it fails the same property at the same step.

## D. Contract check against Lanternreach (Story 5)

```bash
bun tools/sim/match.ts --game conquest-prototype --seats 8 --matches 100 --seed 1 --out .scratch/sim-conquest
rm -rf .scratch/sim-conquest
```

Expected: 100 matches finish and pass the kit; `specs/002-engine-core/contract-fit-lanternreach.md` lists every adaptation the wrapper needed. Scores for a given seed match the existing runner (`node tools/sim/run.ts`) for the same seed and parameters.

## E. A new game in one sitting (SC-007)

1. Copy `games/refbid/rules` to a scratch game folder, change the game id, simplify it to two rounds.
2. Register it in `packages/games-registry`.
3. Run the kit and the simulator on it as in B and C.
4. Delete the scratch game and its registry entry.

## F. Recording the acceptance check

Record in the milestone PR: the nightly run links for both runtimes, the hash-file comparison result, the summary statistics, and the contract-fit note.
