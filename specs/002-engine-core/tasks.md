---

description: "Task list for 002-engine-core"
---

# Tasks: Engine Core (game contract, match state machine, reference game, property kit, simulator)

**Input**: Design documents from `/specs/002-engine-core/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/engine-contract.md, contracts/match-state-machine.md, quickstart.md. Feature 001 complete (workspaces, CI on both runtimes, boundary check).

**Tests**: Included. Constitution IV requires a test per rule and the shared property tests; the spec's stories are defined by tests.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested on its own.

**Ownership**: T004-T009, T019-T025, T042 and T048 (the contract, the match state machine and replay) are written by the project lead, not delegated (constitution, Development Workflow). Other tasks may be delegated and are reviewed before use.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US5)

---

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Create `packages/engine/package.json` (no dependencies), `tsconfig.json` and `src/index.ts`
- [x] T002 [P] Create `packages/engine-testkit/package.json` with `fast-check` and Vitest pinned at install-time-confirmed versions
- [x] T003 [P] Create `packages/games-registry/package.json`, `games/refbid/rules/package.json` (no dependencies: a game's rules import only the engine, constitution III; its schemas are written by hand) and `games/refbid/bots/package.json`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The contract types and the random source every story builds on. Lead-written.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [x] T004 Lead: write the contract types as published in contracts/engine-contract.md version 1 (`Seat`, `Viewer`, `Rng`, `GameTypes`, `SeatSetup`, `SetupInput`, `Decision`, `Move`, `GameEvent`, `Verdict`, `Placement`, `Outcome`, `ClockSpec`, `GameDefinition`, `BotDefinition`, `GameEntry`, `GameTesting`, `MatchConfig`) in `packages/engine/src/contract.ts`
- [x] T005 [P] Lead: copy the Standard Schema interface (types only) into `packages/engine/src/standard-schema.ts`; a schema that returns a promise counts as a failed check (engine contract, section 2)
- [x] T006 Lead: RNG test vectors (published ChaCha20 vectors; vectors for `deriveSeed`, `int` and `shuffle`; the same seed gives the same sequence; different domains, step numbers and seats give different streams; `publicSeedOf(seed)` equals `deriveSeed(seed, 1)` and differs from the seed; `int(n)` unbiased over 10^6 draws) in `packages/engine/test/rng.test.ts`
- [x] T007 Lead: implement `createRng(seed)` with `next`, `int`, `shuffle`, `deriveSeed(seed, domain, a, b)` and `publicSeedOf(matchSeed)` (spec FR-005a) in `packages/engine/src/rng.ts`, exactly as engine contract section 5 defines them (research R3; data-model.md `MatchConfig.seed`)
- [x] T008 [P] Lead: placement helpers with tests: `checkOutcome` (one placement per seat, place = 1 + seats placed strictly better, so 1, 2, 2, 4; teammates share a place) and the final placements by sides (sides whose human seats all left go below the sides still in, ordered by leave step; host contract section 9) in `packages/engine/src/placements.ts` and `packages/engine/test/placements.test.ts` (data-model.md `Outcome.placements`, `MatchResult.outcome`)
- [x] T009 Update `specs/002-engine-core/contracts/engine-contract.md` to record which review notes were adopted and mark the contract "v1" (published 2026-12-17)

**Checkpoint**: The contract compiles and the random source passes its vectors.

---

## Phase 3: User Story 1 - A game author plugs a game in and plays it headless (Priority: P1) 🎯 MVP

**Goal**: The reference game in both variants plays to valid rankings for 2-8 seats with bots.

**Independent Test**: Bots-only matches for every seat count and both variants end with valid placements (spec Story 1).

### Tests for User Story 1

- [x] T010 [P] [US1] Write the reference game's rules in `games/refbid/RULES.md` (research R8): setup, rounds, unique-highest-bid rule, variants, teams, scoring, ties, rule numbers
- [x] T011 [P] [US1] One focused test per numbered rule in RULES.md, including both variants, hidden bids, ties and teams, in `games/refbid/rules/test/rules.test.ts`
- [x] T012 [P] [US1] Test that `validate` rejects a card already played and a card not in hand with codes, and never throws on malformed input, in `games/refbid/rules/test/validate.test.ts`

### Implementation for User Story 1

- [x] T013 [P] [US1] State, options and action schemas in `games/refbid/rules/src/state.ts`
- [x] T014 [US1] `setup` (shuffle prizes with `input.secretRng`; choose the sequential variant's first bidder with `input.publicRng`, so refbid has one public random part for the kit to check) and `decision` (sealed: every seat, revisable; sequential: one seat in rotating order, not revisable) in `games/refbid/rules/src/setup.ts` and `games/refbid/rules/src/decision.ts`
- [x] T015 [US1] `validate` on the seat's view (with `detail` where useful), `resolve` with audience-filtered events, `defaultAction` (the lowest card in hand, read from the view) in `games/refbid/rules/src/validate.ts` and `games/refbid/rules/src/resolve.ts`. There is no hook for a seat that was left (engine contract, section 8).
- [x] T016 [US1] `view` (own hand only; others' hand sizes; revealed prizes; bids hidden until resolution), `outcome` on any state with ties and teams, `maxSteps` in `games/refbid/rules/src/view.ts` and `games/refbid/rules/src/outcome.ts`
- [x] T017 [P] [US1] Random-legal bot and heuristic bot (bid proportional to prize value), each a `BotDefinition` (`label`, `strength`, `decide` returning an action or `null`), in `games/refbid/bots/src/random.ts` and `games/refbid/bots/src/heuristic.ts`
- [x] T018 [US1] Register refbid version 1 in `packages/games-registry/src/index.ts` as a `GameEntry` (`definition`, `bots`, `standInBot` naming one of them) keyed by `(gameId, rulesVersion)` (FR-010)

**Checkpoint**: Refbid passes its rule tests and can be played by a simple loop calling the contract directly.

---

## Phase 4: User Story 2 - The match host handles time, absence and leaving (Priority: P2)

**Goal**: `startHost`, `reduceHost`, `resumeHost` and `hostSync` implement every path in contracts/match-state-machine.md, purely, with time as an input.

**Independent Test**: Scripted input sequences produce the expected effects and state (spec SC-002).

### Tests for User Story 2

- [x] T019 [US2] Lead: scripted tests for the 28 cases (case 29 came with T051) of contracts/match-state-machine.md section 13, on its fixture (in time, on the bank, timeout, late tick, one millisecond late, no-show, autopilot does not wait, reclaim, forfeit by missed decisions, forfeit by time, back in time, a blip is not a forfeit, window closes, window race, a bot in a window, late bot, illegal bot action, match cap, everyone left, left in the same step, never started, repeated command, stale step, revision, restart, restart after the end, clock steps back, game fault) in `packages/engine/test/match-core.lifecycle.test.ts`
- [x] T020 [P] [US2] Lead: tests for the 7 invariants of contracts/match-state-machine.md section 13 on every result of scripted and generated input sequences (exactly one `schedule` while the match goes on and none after; `persistStep` before every `send` of its step and `persistLeave` before that seat's `send seat` and any `finish`; gap-free steps and snapshots at step 0 and every `snapshotEvery`; no seed, state or other seat's unresolved answer in any `send` or `reply`, checked also by comparing every effect addressed to anyone else for two host states that differ only in one seat's pending submission; every `finish` passes `checkOutcome` and the leaver ordering; at most one `finish` or `abort`; the same inputs give the same states and effects) in `packages/engine/test/match-core.invariants.test.ts`

### Implementation for User Story 2

- [x] T021 [US2] Lead: clock arithmetic (`turnEndsAt` and `dueAt` per slot, bank charged at resolution by the time of the last submission, increments, `firstTurnMs` per seat, match cap from `runningSince`) in `packages/engine/src/clock.ts` (data-model.md `ClockSpec.turnMs`, `ClockSpec.bankMs`, `ClockSpec.incrementMs`, `ClockSpec.matchCapMs`, `ClockSpec.firstTurnMs`)
- [x] T022 [US2] Lead: `HostState`, `HostSettings`, `SeatLedger`, `SeatState`, `LeaveHow`, `Slot`, `OpenDecision`, inputs (with `cancel`), `ReplyCode`, effects (with `persistLeave`, `send`, `reply`), `HostMessage`, `StepRecord`, `LeaveRecord`, `Snapshot`, `SyncInfo` and `MatchResult` types in `packages/engine/src/match-core.ts` (data-model.md `HostState`, `SeatState.controller`, `SeatState.missed`, `SeatState.hasActed`, `SeatState.left`)
- [x] T023 [US2] Lead: `startHost` (rejects a config that fails `checkConfig`), `reduceHost` for `submit`, resolve, `tick`, `botAction` and `cancel` with the `reply`, `send` and `runBot` effects, abort with `game-fault` when a rules function fails, and `hostSync` in `packages/engine/src/match-core.ts`
- [x] T024 [US2] Lead: connection, autopilot, reclaim, forfeit, no-show and resign handling, each leave written at once with `persistLeave`; final placements and the all-left ending (spec FR-025) and the never-started abort (spec FR-025a); `resumeHost` from a snapshot, the later step records and every leave record (host contract, section 11) in `packages/engine/src/match-core.ts`
- [x] T025 [US2] Lead: update `specs/002-engine-core/contracts/match-state-machine.md` to match the final implementation and mark it "v1" (published 2026-12-17, before implementation; any change found while building is additive)
- [x] T048 [US2] Lead: `checkConfig`, `initialState` and `applyStep` (engine contract, sections 2 and 9) in `packages/engine/src/replay.ts`, with a "replay equals live" test: a match played through the host and the same match rebuilt from its `MatchConfig` and step records give the same state and events after every step, in `packages/engine/test/replay.test.ts`. Needed by T023, which resolves steps through `applyStep`.

**Checkpoint**: Every lifecycle test passes; the state machine plus refbid can run a full match with scripted time.

---

## Phase 5: User Story 3 - Every game gets the same safety net (Priority: P3)

**Goal**: `runGameProperties(entry, testing, config)` checks every property of spec FR-029 for any game.

**Independent Test**: Refbid passes; each broken copy fails its property (spec SC-003).

### Tests for User Story 3

- [x] T026 [P] [US3] Broken refbid copies, one per property (leaks next prize in view; reads `Date.now`; uses `Math.random`; stores a `Map` in state; never terminates; returns duplicate places; `validate` throws on `null`; bot returns an illegal bid; first bidder drawn from `secretRng` instead of `publicRng`; `resolve` changes its argument; a result that depends on the order of an object's keys) in `packages/engine-testkit/test/broken-games/`
- [x] T027 [US3] Test that each broken copy fails exactly its property and that refbid passes all, in `packages/engine-testkit/test/kit.test.ts`

### Implementation for User Story 3

- [x] T028 [P] [US3] Canonical JSON and SHA-256 state hash in `packages/engine-testkit/src/canonical-hash.ts` (research R5)
- [x] T029 [US3] Match driver that plays one match through `startHost` and `reduceHost` with bots from the `GameEntry` and simulated time (time stands still while a bot thinks), recording step records, leave records and snapshots, in `packages/engine-testkit/src/driver.ts`. The driver builds a config's seats and the game's options from one input, so they cannot disagree (refbid's `setup` throws when the option `teams` and the seats' teams differ; review of PR #27). A seat can also be played by a script instead of a bot, so that a test can read exactly what that seat is sent; T032 uses it to check under the host that refbid's `card` event reaches the bidder alone, also on a teams table (review of PR #27, round 2)
- [x] T030 [US3] Properties: determinism, round trip with the object keys reordered before the match continues, snapshot-resume through `resumeHost`, termination within `maxSteps`, valid placements, `validate` robustness with fast-check generated actions, bot validity, arguments of every rules call frozen deeply so a write throws, non-interference through `GameTesting.hiddenVariant` (for every viewer, views and decisions identical between the state and its variant; when the variant says `throughNextStep` and the next batch is legal in both, that viewer's events and next view identical too), public-seed independence (same public seed, different match seeds, identical `publicParts(view)` for games that export `publicParts`; engine contract, section 5) in `packages/engine-testkit/src/properties.ts`
- [x] T031 [US3] Failure reports with game, options, seat count, seed, step and a reproduce command in `packages/engine-testkit/src/report.ts` (FR-030)
- [x] T032 [US3] Run the kit on refbid from its own test suite in `games/refbid/bots/test/properties.test.ts` (a game entry is rules plus bots, so the run lives in the bots package; review of PR #32, finding 13), and write refbid's `GameTesting` export for it (`hiddenVariant` and `publicParts`, engine contract section 11 and the refbid section) in `games/refbid/rules/src/testing.ts`; the deck variant needs at least three cards left in the deck. With random variants this covers the deck-order check that the fixed pairs of `rules.test.ts` leave open. The hand-written match loop in `games/refbid/rules/test/helpers.ts` and the general checks of `contract.test.ts` are replaced by the kit here (review of PR #27, findings 4, 5 and 11)

**Checkpoint**: The kit is reusable by any game with one test file.

---

## Phase 6: User Story 4 - Simulate thousands of matches on both runtimes (Priority: P4)

**Goal**: A generic simulator with identical hashes on Bun and Node; the M1 acceptance check.

**Independent Test**: Quickstart section C.

### Tests for User Story 4

- [x] T033 [P] [US4] Test that a run writes one hash per match, that the same arguments give the same hash file, and that an injected failure exits non-zero with a reproduce line, in `tools/sim/test/match.test.ts`

### Implementation for User Story 4

- [x] T034 [US4] Generic runner CLI (`--game`, `--variant`, `--seats`, `--matches`, `--total`, `--seed`, `--replay-seed`, `--out`) using `packages/engine-testkit/src/driver.ts` and the registry, in `tools/sim/match.ts` (data-model.md `SimulationRun`). Like the driver, it builds seats and options from one input (see T029)
- [x] T035 [US4] Summary statistics (finish rate, places per seat, steps, rejected bot actions, autopilot uses) in `tools/sim/stats.ts`
- [x] T036 [US4] CI job: 100 matches per seat count per variant per registered game on `bun` and `node`, compare hash files, in `.github/workflows/ci.yml` (FR-033)
- [x] T037 [US4] Nightly job: 10,000 matches on both runtimes, compare hash files, upload summaries, in `.github/workflows/nightly.yml`
- [x] T049 [US4] Golden replays for refbid version 1, made by the simulator with made-up seeds and bots (config, steps, the expected hash of the state and events after every step, the expected outcome and facts) in `games/refbid/rules/test/golden/`, and their check, which replays them through `initialState` and `applyStep` on every change and nightly on both runtimes and fails on any difference, in `games/refbid/rules/test/golden.test.ts` (engine contract, section 9)

**Checkpoint**: The acceptance check can be run.

---

## Phase 7: User Story 5 - The contract meets a real game early (Priority: P5)

**Goal**: Lanternreach runs through the contract unchanged; contract gaps are recorded and closed additively.

**Independent Test**: Quickstart section D.

**Coordination**: check that no other session is editing `games/conquest/rules` before starting; touch only the new file.

### Tests for User Story 5

- [x] T038 [US5] Test that, for 20 map seeds and the same recorded orders, the wrapper and the existing core reach the same final state (spec Story 5, scenario 2), in `games/conquest/rules/test/game.test.ts`

### Implementation for User Story 5

- [x] T039 [US5] Prototype wrapper exposing the rules core as a `GameDefinition` (8 seats, one simultaneous revisable decision per tide, map seed from `publicRng`, public view, `maxSteps`; engine contract, section 11) in `games/conquest/rules/src/game.ts`, registered as the `GameEntry` `conquest-prototype` with its bots and stand-in in `packages/games-registry/src/index.ts`. As built: the testing hooks are in `games/conquest/rules/src/testing.ts`, the bots as `BotDefinition`s in `games/conquest/bots/src/seats.ts`, and the kit runs on the entry in `games/conquest/bots/test/kit.test.ts`
- [x] T040 [US5] Run 100 matches through `tools/sim/match.ts` with the property kit and fix only wrapper issues (2026-12-17: 100 matches on Bun and on Node, every property passed at the first run, identical hash files; nothing had to be fixed)
- [x] T041 [US5] Write `specs/002-engine-core/contract-fit-lanternreach.md`: each adaptation, each contract gap and the additive change that closes it (or why none is needed)
- [x] T042 [US5] Lead: apply any additive contract change from T041 to `packages/engine/src/contract.ts` and re-run the refbid kit. As ruled in the review of PR #39 and built there: `GameEntry.audience?: 'players' | 'tools'` (both registered entries are for tools; the registry exports `offeredGames`), and `GameTesting.hiddenVariant` optional (the kit treats a missing hook as `null`); gaps 2 and 5 are left for later, gap 4 is wording

**Checkpoint**: All five stories complete.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [x] T043 Run quickstart sections A-D for real, record the acceptance check in the milestone PR (SC-001, quickstart section F)
- [x] T044 [P] Walk through quickstart section E with a scratch game and time it (SC-007); delete the scratch game afterwards
- [x] T045 [P] Confirm `packages/engine/package.json` has no dependencies (SC-008) and the boundary check passes. As built: two guards that fail if one is added, the import rule `engine-imports-nothing` in `.dependency-cruiser.cjs` (the engine's source imports only itself) and a test that the engine's `package.json` names no dependency of any kind, both in `packages/config/test/boundaries.test.ts`
- [x] T046 Re-run the plan's Constitution Check and update `specs/002-engine-core/plan.md` (2026-12-17, lead: every principle passes as built; the table "Re-check as built" in the plan)
- [x] T047 Remove `.scratch/sim-*` output folders and any scratch branches
- [x] T050 [P] Lint for impurity in rules: forbid `Math.random`, `Date`, `performance`, timers and the `crypto` global in `games/*/rules/src` and `packages/engine/src`, with fixtures that prove each is reported, in `packages/config` (today the lint flags none of them and only tests enforce purity; found in the review of PR #27). As built: the rules are in `packages/config/eslint-purity.js`, added by the root `eslint.config.js`; the fixtures are under `packages/config/test/fixtures/violations/` and their test is in `boundaries.test.ts`
- [x] T051 Lead: additive engine changes found in the review of PR #32, in `packages/engine/src`, with both contract files updated in the same PR (version 1 stays): (a) the host ends a match with `abort` and `game-fault` once `maxSteps(setup)` steps have resolved and `decision` is still not `null`, with a scripted test; today nothing stops such a match when the clock has no match cap; (b) the `abort` effect of a `game-fault` says which rules function failed and with what message (an optional `fault`), for server-side tools and private logs only, never sent to a client; (c) the host's default settings are exported as `DEFAULT_HOST_SETTINGS`; (d) `hostGameState(h)` gives a server-side tool (the kit, the simulator, a replay) the game state inside a host state, and section 12 of the host contract says a shell still treats `HostState` as opaque; (e) `GameTesting.tables`, optional: the tables the kit and the simulator play for the game; (f) `GameTesting.hiddenBatch`, optional: for a viewer, another legal batch for the step about to resolve that this viewer must not be able to tell from the real one by its events, its view after the step and the next decision (non-interference with `hiddenVariant` resolves the same batch on both states, so it cannot see what a step's own actions give away); (g) section 3, rule 3 of the engine contract says `undefined` is not allowed anywhere, also not as the value of an object's key
- [x] T052 After T051, in `packages/engine-testkit` and `games/refbid/rules/src/testing.ts`: the driver drops its copy of the default settings, reads the game state through `hostGameState` and takes the cause of an abort from the effect; non-interference also runs over `hiddenBatch`; refbid exports `hiddenBatch` and `tables`; a broken refbid copy that addresses the `card` event of the sequential variant to `'all'` fails non-interference (today only refbid's own scripted-seat test catches it). Also from the reviews of PR #32 and PR #34: `packages/games-registry/test/host.test.ts` copies `DEFAULT_HOST_SETTINGS` and no longer writes the seven numbers out; the kit's own replay-deal test catches a replayed case that is dealt from its seed and not as the run dealt it (today another test catches that fault); T034 takes a game's tables from `GameTesting.tables`. T052 is built together with wave 5, in one PR

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: needs 001.
- **Foundational (Phase 2)**: blocks all stories; lead-written.
- **US1 (Phase 3)**: after Phase 2.
- **US2 (Phase 4)**: after Phase 2; its full-match test uses refbid from US1, but every lifecycle test can use a two-line stub game, so US2 can start in parallel with US1.
- **US3 (Phase 5)**: needs US1 (refbid) and US2 (driver uses `reduceHost`).
- **US4 (Phase 6)**: needs US3's driver.
- **US5 (Phase 7)**: needs US4.
- **Polish (Phase 8)**: after all stories.

### Within Each User Story

- Tests first and failing before implementation.
- `games/refbid/rules/src/*.ts` files are separate, but `resolve` depends on `state`; follow the listed order.
- In US2, T048's functions come before T023, which resolves steps through `applyStep`; T048's "replay equals live" test passes once T023 and T024 work. In US4, T049 needs the simulator (T034).

### Parallel Opportunities

- T002, T003; T005, T008; T010-T013; T017; T019 and T020 (different files); T026, T028; T033.
- US1 (delegable) and US2 (lead) proceed side by side after Phase 2.
- Keep at most one simulator process per runtime running locally; large runs happen in CI.

---

## Parallel Example: User Story 1

```bash
Task: "Write the reference game's rules in games/refbid/RULES.md"
Task: "State, options and action schemas in games/refbid/rules/src/state.ts"
Task: "Random-legal bot and heuristic bot in games/refbid/bots/src/"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phases 1-2 (lead writes the contract code from the published version 1).
2. Phase 3: refbid plays headless.
3. Stop and validate: bots-only matches end with valid rankings.

### Incremental Delivery

1. US1 → a game exists under the contract.
2. US2 → the host is safe for live play; 004 can start once US2 is done.
3. US3 → every game is checked the same way.
4. US4 → acceptance check (T043).
5. US5 → contract checked against Lanternreach; any gap found is closed additively in version 1.

---

## Notes

- [P] tasks touch different files and have no dependencies on unfinished tasks.
- Commit through a branch and pull request; only code that passes tests and typecheck is committed.
- Remove simulator output and scratch games right after each check.
