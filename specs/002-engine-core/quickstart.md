# Quickstart: Engine Core

**Feature**: 002-engine-core | **Date**: 2026-12-17

Validation guide for milestone M1. Commands and flags are the planned interface; they are finalised in the tasks. Requires 001 (install, test and boundary commands).

## A. Unit and lifecycle tests (Stories 1 and 2)

```bash
bun install --frozen-lockfile
bun run --filter @chosen8/engine test
bun run --filter @chosen8/refbid-rules test
```

`--filter` goes before the script's name: `bun run test --filter <package>` runs the root script, which takes no filter and runs every package's tests.

Expected: all pass. The lifecycle suite lists one named test per path in spec SC-002 (bank time, timeout default, autopilot, reclaim, forfeit by missed decisions, forfeit by time, no-show, resign, all humans gone settled from leave order, every human a no-show ending without result, match cap).

## B. Property kit (Story 3)

```bash
bun run --filter @chosen8/engine-testkit test
bun run --filter @chosen8/refbid-bots test
```

Expected: the kit passes on refbid, in its own tests and in refbid's run of it (`games/refbid/bots/test/properties.test.ts`), and every deliberately broken copy in `packages/engine-testkit/test/broken-games/` fails exactly the property it targets. Each failure message contains a seed, a step and a reproduce command.

## C. Simulator on both runtimes (Story 4, acceptance check)

`tools/sim/match.ts` is the generic simulator and is run by its path on either runtime. (`bun run sim` is another program: the balance simulator of one game, `tools/sim/run.ts`.) It plays the tables a game lists in its `GameTesting.tables`; `--variant` names a variant by a value of the game's options (`sealed`, or `teams=false` for the option `teams`), `--seats` picks by seat count and `--table` by index in the game's list.

```bash
# small run, one variant, every seat count: 100 matches at each of refbid's 13 sealed tables
# (7 without teams and 6 with; add ",teams=false" to --variant for the 7)
bun  tools/sim/match.ts --game refbid --variant sealed --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-bun
node tools/sim/match.ts --game refbid --variant sealed --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-node
cmp .scratch/sim-bun/hashes.txt .scratch/sim-node/hashes.txt && echo identical

# acceptance check: 10,000 matches in total, spread evenly over every table of both variants, 2 to 8 seats
# (--matches is per table; --total is for the whole run)
# CI nightly does the same; locally run one runtime at a time
bun  tools/sim/match.ts --game refbid --variant all --seats 2-8 --total 10000 --seed 1 --out .scratch/sim-bun
node tools/sim/match.ts --game refbid --variant all --seats 2-8 --total 10000 --seed 1 --out .scratch/sim-node
cmp .scratch/sim-bun/hashes.txt .scratch/sim-node/hashes.txt && echo identical
rm -rf .scratch/sim-bun .scratch/sim-node
```

Expected: exit code 0 on both, identical hash files (one line per match), and a summary with finish rate 100%. Each match is played through the match host and checked by the property kit; `--out` also writes `summary.json` with the statistics.

Reproducing a failure: copy the printed `reproduce` line, for example `bun tools/sim/match.ts --game refbid --rules-version 1 --table 10 --replay-seed <seed> --properties determinism`, and it fails the same property at the same step. The line is the same in a POSIX shell and in PowerShell.

Golden replays of refbid version 1 are checked with the rules package's tests (`bun run --filter @chosen8/refbid-rules test`, and `test:bun`); the command that made them is at the top of `games/refbid/rules/test/golden.test.ts`. A replay holds the state, every viewer's view and the decision before the first step and after every step, each step's events, `maxSteps`, the outcome and the facts, so a change to any of them in a published version fails that test.

## D. Contract check against Lanternreach (Story 5)

```bash
bun run --filter @chosen8/conquest-rules test   # game.test.ts: the wrapper and the core reach the same state
bun run --filter @chosen8/conquest-bots test    # kit.test.ts: the property kit on the prototype's entry
bun  tools/sim/match.ts --game conquest-prototype --seats 8 --matches 100 --seed 1 --out .scratch/sim-conquest-bun
node tools/sim/match.ts --game conquest-prototype --seats 8 --matches 100 --seed 1 --out .scratch/sim-conquest-node
cmp .scratch/sim-conquest-bun/hashes.txt .scratch/sim-conquest-node/hashes.txt && echo identical
rm -rf .scratch/sim-conquest-bun .scratch/sim-conquest-node
```

Expected: 100 matches finish and pass the kit on each runtime, with identical hash files (about a minute and a half to three minutes each); `specs/002-engine-core/contract-fit-lanternreach.md` lists every adaptation the wrapper needed. For the same map seed and the same recorded orders the wrapper and the rules core reach the same state after every Tide (`games/conquest/rules/test/game.test.ts`). The scores of a match seed do not match the balance simulator's (`node tools/sim/run.ts`) for that seed and cannot: under the host the bots draw from the engine's generator, not from the core's own (spec Story 5, scenario 2).

## E. A new game in one sitting (SC-007)

1. Copy `games/refbid/rules` to a scratch game folder, `games/scratch/rules`: its `src`, `package.json` and `tsconfig.json`, and not its `node_modules` (links, which a copy breaks) or its `test` folder (refbid's own rule tests and golden replays, which a changed game fails by design). Give the package another name in `package.json`, change the `id` in `src/index.ts`, and simplify the game to two rounds: `CARDS = 2` in `src/state.ts`.
2. Register it in `packages/games-registry`: the package as a dependency in its `package.json`, an entry in `src/index.ts` (the definition, bots and a stand-in; refbid's two bots play the copy as it is, a game of its own brings a bots package) added to `games`, and a line in `src/testing.ts` that pairs the entry with its testing hooks; without that line the simulator has no tables for it. Then `bun install`, so the new package is linked.
3. Run the kit and the simulator on it as in B and C: one test file that calls `runGameProperties(entry, testing, { seed, command })` and expects no failure (`packages/engine-testkit/README.md`), and `tools/sim/match.ts --game scratch` on both runtimes with the hash files compared. With two rounds the prize deck is too short to give a hidden variant at a sealed table, so a count copied from refbid's own kit test does not hold; the sequential tables still give them.
4. Delete the scratch game, its registry entry and lines, and the simulator's output, and run `bun install` again; `git status` shows nothing left.

Walked through on 2026-12-17 (T044) by an agent that knew the repository: a minute and a half from the copy to identical hash files on both runtimes (260 matches each), without opening a file of `packages/engine/src`. That shows the steps work and are few; it is not a measure of how long a new author needs.

## F. Recording the acceptance check

Record in the milestone PR: the nightly run links for both runtimes, the hash-file comparison result, the summary statistics, and the contract-fit note.
