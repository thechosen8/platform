# Implementation Plan: Engine Core (game contract, match state machine, reference game, property kit, simulator)

**Branch**: `002-engine-core` (folder only; no git branch created) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: This plan follows the `/speckit-plan` workflow. Decisions are in [research.md](./research.md); the contract drafts are in [contracts/](./contracts/).

## Summary

Build `packages/engine` (game contract, cryptographic seeded random source, pure match state machine, clock math; no dependencies), `packages/engine-testkit` (the shared property kit), the reference game `games/refbid/{rules,bots}` in sealed and sequential variants, `packages/games-registry`, and a generic headless simulator in `tools/sim` that runs any registered game through the same state machine the live server will use, on Bun and Node. The lead wrote the contract and the state machine first; version 1 of both was published on 2026-12-17, and everything else is built against them. Finally, wrap the existing Lanternreach rules core as a prototype definition and run it through the simulator as an early check on the contract. Milestone M1 is done when 10,000 simulated matches pass determinism, round-trip, non-interference and termination on both runtimes with identical hashes (spec SC-001).

## Technical Context

**Language/Version**: TypeScript, strict (settings from 001's `packages/config`); runs on Bun and Node 24 without a build step.

**Primary Dependencies**: None in `packages/engine`. `fast-check` and Vitest in `packages/engine-testkit` and tests (versions confirmed at install). No schema library in `games/refbid/rules`: a game's rules may import only the engine contract (constitution III), so a game writes its option and action schemas by hand as objects that satisfy the Standard Schema interface the engine declares.

**Storage**: N/A (in-memory shapes; 004 persists them). The simulator writes nothing unless asked: `--out <dir>` for the hash file and the summary, `--golden <dir>` for golden replays (as built in wave 5; the first plan had a temp folder removed after the run).

**Testing**: Vitest on Node (two workers) for unit and scripted state-machine tests; the property kit through Vitest and through the simulator; the simulator run on both Bun and Node in CI with byte comparison of hash files.

**Target Platform**: Any JavaScript runtime the platform supports (server, browser for previews, simulator); CI on GitHub Actions.

**Project Type**: Libraries plus a CLI tool inside the monorepo.

**Performance Goals**: 100 matches per seat count per variant of the reference game in under 5 minutes per runtime on CI (SC-005); 10,000 matches nightly.

**Constraints**: Engine pure and dependency-free (constitution I, III; SC-008); no game imported by engine or platform; development machine limited to one simulator process per runtime at a time.

**Scale/Scope**: About 8 packages touched; contract and state machine a few hundred lines each.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | Contract forbids clock, `Math.random`, I/O and non-JSON state; randomness only from `Rng` objects the engine builds with `createRng` from seeds derived by `deriveSeed` (one stream for setup, one per step, one per bot call), and public setup content only from `publicSeedOf(seed)`; the kit detects violations (FR-003, FR-004, FR-005a, R3). |
| II | Server Authority, Per-Player Views | Pass | `validate` is judged on the seat's view; the host builds every message itself, and only views, the public decision and audience-filtered events are sent; non-interference property for every game (FR-006, FR-008, FR-029). |
| III | The Engine Knows No Game | Pass | Engine has no game imports (001 boundary check); contract covers sequential, simultaneous, reaction windows, hidden info, clocks, 2-8 seats, teams, ties, bots, spectators from v1; proven on refbid and Lanternreach before any live game depends on it (FR-002, FR-034). |
| IV | Proven by Tests and Simulation | Pass | Shared property kit; 100 matches per seat count per variant per change, 10,000 nightly; acceptance check run for real (FR-029 to FR-033). |
| V | Settled Once, Recomputable Forever | Pass | `persistStep` before every `send` of its step; each leave saved at once with `persistLeave`; snapshot every 25 steps; registry keyed by (game, rules version) with frozen versions checked by golden replays (FR-010, FR-014, FR-015). |
| VI | Original Work Only | Pass | Refbid uses a public-domain bidding structure under an internal name and is never marketed; no third-party names or text (R8). |
| VII | Small, Portable, Explicit | Pass | Zero-dependency engine; identical behaviour on Bun and Node checked by hash; one extra package justified below (R6, R7). |
| VIII | Players First | Pass | Forfeit and no-show hand seats to bots so no match stalls and no one is left with nothing to do; no player-facing UI in this feature (FR-022 to FR-025). |

Post-design re-check (after Phase 1): unchanged. The one addition beyond the constitution's package list is recorded in Complexity Tracking.

Re-check as built (T046, 2026-12-17, lead, at the end of wave 6): every principle passes, now with what was built and run as evidence.

| # | Principle | Status | As built |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | The lint reports `Math.random`, `Date`, `performance`, the timers and `crypto` in `games/*/rules/src` and `packages/engine/src`, with a fixture for each (T050). The kit's determinism, round-trip and resume properties run on every match the simulator plays. Refbid (10,000 matches) and the Lanternreach prototype (1,000) gave the same hash for every match on Bun and on Node in the nightly workflow. |
| II | Server Authority, Per-Player Views | Pass | The host builds every message from `view`, the public decision and the events addressed to that viewer. Non-interference runs for every seat and the spectator, over hidden states (`hiddenVariant`) and hidden actions (`hiddenBatch`), and broken copies of refbid that leak are caught by it. Golden replays hold one hash over every viewer's view at every step. |
| III | The Engine Knows No Game | Pass | Import rules `engine-imports-nothing` and `game-rules-only-engine`; `packages/engine/package.json` has no dependencies and a test fails if one is added (T045). Lanternreach went onto the contract without a rule change and without a change to engine logic: two optional members were added (`GameEntry.audience`, an optional `GameTesting.hiddenVariant`), recorded in `contract-fit-lanternreach.md`. |
| IV | Proven by Tests and Simulation | Pass | The property kit, with broken games that each fail the property they break and no other. CI plays 100 matches of every table of every registered game on both runtimes and compares the hashes on every pull request (2,800 matches a runtime today); the nightly plays 10,000 of refbid and 1,000 of the prototype. The acceptance check of M1 ran on GitHub, not only locally. |
| V | Settled Once, Recomputable Forever | Pass | The host persists a step before it sends it and saves each leave at once; `initialState` and `applyStep` rebuild a match from its config and steps, and "replay equals live" is tested. Refbid version 1 is frozen by golden replays, and the registry is keyed by game and rules version. Settlement itself is 005; this feature hands over the same result on every retry. |
| VI | Original Work Only | Pass | `bun run originality` passes on the game's files. Refbid and the prototype are registered with `audience: 'tools'`, so neither is offered to players. |
| VII | Small, Portable, Explicit | Pass | The engine has no dependency; the tests of the engine, the kit, the registry, refbid and the simulator, and the simulator itself, run on Bun and on Node in CI. Both entries of Complexity Tracking still hold: `packages/engine-testkit` is its own package, and `tools/sim` still has the balance simulator beside `match.ts` until 008 moves the game fully onto the contract. |
| VIII | Players First | Pass | A player who runs out of time, never shows up or leaves is played on by the stand-in bot, so no match stalls; the scripted lifecycle cases cover each path. Six owner questions on leaving, cancelling, reclaiming and timeouts are open on issue #7; the recommended behaviour is what is built. |

## Project Structure

### Documentation (this feature)

```text
specs/002-engine-core/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── engine-contract.md        # GameDefinition, GameEntry and the engine functions, version 1
│   └── match-state-machine.md    # the host: inputs, effects, restart, version 1
├── checklists/
│   └── requirements.md
├── contract-fit-lanternreach.md  # written during Story 5
└── tasks.md
```

### Source Code (repository root)

```text
packages/
  engine/
    src/contract.ts            # GameTypes, GameDefinition, GameEntry, BotDefinition, GameTesting, MatchConfig and the rest
    src/standard-schema.ts     # copied Standard Schema interface (types only)
    src/rng.ts                 # ChaCha20: createRng, deriveSeed, publicSeedOf
    src/replay.ts              # checkConfig, initialState, applyStep
    src/clock.ts               # deadline and bank arithmetic
    src/placements.ts          # checkOutcome, final placements by sides and leave step
    src/match-core.ts          # startHost, reduceHost, resumeHost, hostSync
    src/index.ts
    test/                      # unit tests, scripted lifecycle tests, RNG test vectors
  engine-testkit/
    src/properties.ts          # runGameProperties(entry, testing, config)
    src/canonical-hash.ts      # canonical JSON + SHA-256
    src/driver.ts              # plays one match through reduceHost with bots (shared with tools/sim)
    test/broken-games/         # one deliberately broken refbid copy per property
  games-registry/
    src/index.ts               # (gameId, rulesVersion) -> GameEntry { definition, bots, standInBot }
games/
  refbid/
    RULES.md
    rules/src/{index,state,setup,decision,validate,resolve,view,outcome}.ts
    rules/test/
    rules/test/golden/         # golden replays of version 1 made by the simulator (engine contract, section 9)
    bots/src/{random,heuristic}.ts
    bots/test/
  conquest/
    rules/src/game.ts    # prototype wrapper (Story 5); no rule changes
tools/
  sim/
    run.ts                     # existing Lanternreach-only runner, kept for the game's tuning work
    match.ts                   # new generic runner: any registered game via engine-testkit's driver
.github/workflows/ci.yml       # adds sim matrix (100 per seat count per variant, bun and node)
.github/workflows/nightly.yml  # adds 10,000-match run and hash comparison
```

**Structure Decision**: The constitution's layout. `packages/engine-testkit` is added (see Complexity Tracking). The existing Lanternreach simulator (`tools/sim/run.ts`) is left as is for the game's own tuning; the generic runner is a new entry point beside it, so the two do not interfere.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Extra package `packages/engine-testkit`, not in the constitution's package list | The property kit depends on fast-check and must be importable by every game's tests and by the simulator | Inside `packages/engine`: would give the engine a dependency (breaks SC-008). Inside `tools/sim`: games' unit tests would import a tool. |
| Two simulator entry points in `tools/sim` for a while | The existing Lanternreach runner holds tuning flags the game work still uses | Replacing it now would disturb parallel game work; it is retired when the game moves fully onto the contract (008). |
