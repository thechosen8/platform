---

description: "Task list for 002-engine-core"
---

# Tasks: Engine Core (game contract, match state machine, reference game, property kit, simulator)

**Input**: Design documents from `/specs/002-engine-core/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/engine-contract.md, contracts/match-state-machine.md, quickstart.md. Feature 001 complete (workspaces, CI on both runtimes, boundary check).

**Tests**: Included. Constitution IV requires a test per rule and the shared property tests; the spec's stories are defined by tests.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested on its own.

**Ownership**: T004-T009 and T019-T025 (the contract and the match state machine) are written by the project lead, not delegated (constitution, Development Workflow). Other tasks may be delegated and are reviewed before use.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US5)

---

## Phase 1: Setup (Shared Infrastructure)

- [ ] T001 Create `packages/engine/package.json` (no dependencies), `tsconfig.json` and `src/index.ts`
- [ ] T002 [P] Create `packages/engine-testkit/package.json` with `fast-check` and Vitest pinned at install-time-confirmed versions
- [ ] T003 [P] Create `packages/games-registry/package.json`, `games/refbid/rules/package.json` (Zod) and `games/refbid/bots/package.json`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The contract types and the random source every story builds on. Lead-written.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [ ] T004 Lead: finalise the contract types (`GameDefinition`, `Decision`, `Outcome`, `GameEvent`, `Viewer`, `ClockSpec`, `LeaveHow`) in `packages/engine/src/contract.ts`, starting from contracts/engine-contract.md and deciding each review note
- [ ] T005 [P] Lead: copy the Standard Schema interface (types only) into `packages/engine/src/standard-schema.ts` (contract review note 1)
- [ ] T006 Lead: RNG test vectors (published ChaCha20 vectors; same seed and step give the same sequence; different steps differ; `publicSeedFor` differs from the match seed and from every `rngFor` stream; `int(n)` unbiased over 10^6 draws) in `packages/engine/test/rng.test.ts`
- [ ] T007 Lead: implement `rngFor(matchSeed, step)` with `next`, `int`, `shuffle`, and `publicSeedFor(matchSeed)` (spec FR-005a) in `packages/engine/src/rng.ts` (research R3; data-model.md `MatchConfig.seed`)
- [ ] T008 [P] Lead: placement helpers (tie places 1,2,2,4; team places; leaver ordering) with tests in `packages/engine/src/placements.ts` and `packages/engine/test/placements.test.ts` (data-model.md `Outcome.placements`)
- [ ] T009 Update `specs/002-engine-core/contracts/engine-contract.md` to record which review notes were adopted and mark the contract "v1"

**Checkpoint**: The contract compiles and the random source passes its vectors.

---

## Phase 3: User Story 1 - A game author plugs a game in and plays it headless (Priority: P1) 🎯 MVP

**Goal**: The reference game in both variants plays to valid rankings for 2-8 seats with bots.

**Independent Test**: Bots-only matches for every seat count and both variants end with valid placements (spec Story 1).

### Tests for User Story 1

- [ ] T010 [P] [US1] Write the reference game's rules in `games/refbid/RULES.md` (research R8): setup, rounds, unique-highest-bid rule, variants, teams, scoring, ties, rule numbers
- [ ] T011 [P] [US1] One focused test per numbered rule in RULES.md, including both variants, hidden bids, ties and teams, in `games/refbid/rules/test/rules.test.ts`
- [ ] T012 [P] [US1] Test that `validate` rejects a card already played and a card not in hand with codes, and never throws on malformed input, in `games/refbid/rules/test/validate.test.ts`

### Implementation for User Story 1

- [ ] T013 [P] [US1] State, options and action schemas in `games/refbid/rules/src/state.ts`
- [ ] T014 [US1] `setup` (shuffle prizes with the secret engine RNG; choose the sequential variant's first bidder with `publicRng`, so refbid has one public random part for the kit to check) and `decision` (sealed: all live seats, revisable; sequential: one seat in rotating order) in `games/refbid/rules/src/setup.ts` and `games/refbid/rules/src/decision.ts`
- [ ] T015 [US1] `validate` on the seat's view, `resolve` with audience-filtered events, `seatLeft`, `defaultAction` in `games/refbid/rules/src/validate.ts` and `games/refbid/rules/src/resolve.ts`
- [ ] T016 [US1] `view` (own hand only; others' hand sizes; revealed prizes; bids hidden until resolution), `outcome` with ties and teams, `maxSteps` in `games/refbid/rules/src/view.ts` and `games/refbid/rules/src/outcome.ts`
- [ ] T017 [P] [US1] Random-legal bot and heuristic bot (bid proportional to prize value) in `games/refbid/bots/src/random.ts` and `games/refbid/bots/src/heuristic.ts`
- [ ] T018 [US1] Register refbid version 1 in `packages/games-registry/src/index.ts` keyed by `(gameId, rulesVersion)` (FR-010)

**Checkpoint**: Refbid passes its rule tests and can be played by a simple loop calling the contract directly.

---

## Phase 4: User Story 2 - The match host handles time, absence and leaving (Priority: P2)

**Goal**: `reduceHost` implements every path in contracts/match-state-machine.md, purely, with time as an input.

**Independent Test**: Scripted input sequences produce the expected effects and state (spec SC-002).

### Tests for User Story 2

- [ ] T019 [US2] Lead: scripted lifecycle tests, one per path (bank time, timeout default and missed count, autopilot acts immediately, reclaim, forfeit after 2 missed while disconnected, forfeit after 3 minutes, no-show at first deadline, resign, all humans gone after someone acted → immediate `finish` from leave order (same-moment leavers share a place, start-bots above leavers, rated flag unchanged), every human a no-show → `abort` `never-started`, match cap → adjudicate, stale step, repeated command id, `'any'` window first-wins and not counted as missed) in `packages/engine/test/match-core.lifecycle.test.ts`
- [ ] T020 [P] [US2] Lead: invariant tests (a `schedule` effect after every return while running; `persistStep` precedes `broadcast`; snapshot at step 0 and every 25; placement invariant for leavers; no seed or pending submission in broadcast payloads) in `packages/engine/test/match-core.invariants.test.ts`

### Implementation for User Story 2

- [ ] T021 [US2] Lead: clock arithmetic (deadlines, bank draw-down, increments, `firstTurnMs`, match cap) in `packages/engine/src/clock.ts` (data-model.md `ClockSpec.turnMs`, `ClockSpec.bankMs`, `ClockSpec.incrementMs`, `ClockSpec.matchCapMs`, `ClockSpec.firstTurnMs`)
- [ ] T022 [US2] Lead: `HostState`, `SeatState`, inputs and effects types in `packages/engine/src/match-core.ts` (data-model.md `HostState`, `SeatState.controller`, `SeatState.missed`, `SeatState.hasActed`, `SeatState.left`)
- [ ] T023 [US2] Lead: `reduceHost` for `start`, `submit`, resolve, `tick`, `botAction` and `reply` effects in `packages/engine/src/match-core.ts`
- [ ] T024 [US2] Lead: connection, autopilot, reclaim, forfeit, no-show and resign handling; all-humans-gone settlement from leave order (spec FR-025) and the never-started abort (spec FR-025a) in `packages/engine/src/match-core.ts`
- [ ] T025 [US2] Lead: update `specs/002-engine-core/contracts/match-state-machine.md` to match the final implementation and mark it "v1"

**Checkpoint**: Every lifecycle test passes; the state machine plus refbid can run a full match with scripted time.

---

## Phase 5: User Story 3 - Every game gets the same safety net (Priority: P3)

**Goal**: `runGameProperties(def, config)` checks all eight properties for any game.

**Independent Test**: Refbid passes; each broken copy fails its property (spec SC-003).

### Tests for User Story 3

- [ ] T026 [P] [US3] Broken refbid copies, one per property (leaks next prize in view; reads `Date.now`; uses `Math.random`; stores a `Map` in state; never terminates; returns duplicate places; `validate` throws on `null`; bot returns an illegal bid; first bidder drawn from the secret RNG instead of `publicRng`) in `packages/engine-testkit/test/broken-games/`
- [ ] T027 [US3] Test that each broken copy fails exactly its property and that refbid passes all, in `packages/engine-testkit/test/kit.test.ts`

### Implementation for User Story 3

- [ ] T028 [P] [US3] Canonical JSON and SHA-256 state hash in `packages/engine-testkit/src/canonical-hash.ts` (research R5)
- [ ] T029 [US3] Match driver that plays one match through `reduceHost` with bots and simulated time, recording steps and snapshots, in `packages/engine-testkit/src/driver.ts`
- [ ] T030 [US3] Properties: determinism, round-trip, snapshot-resume, termination within `maxSteps`, valid placements, `validate` robustness with fast-check generated actions, bot validity, non-interference (vary only seat B's secrets via a game-supplied `perturbSecrets(state, seat, rng)` helper, compare seat A's views and events byte for byte), public-seed independence (same public seed, different match seeds, identical `publicParts(view)` for games that export `publicParts`; contracts/engine-contract.md note 14) in `packages/engine-testkit/src/properties.ts`
- [ ] T031 [US3] Failure reports with game, options, seat count, seed, step and a reproduce command in `packages/engine-testkit/src/report.ts` (FR-030)
- [ ] T032 [US3] Run the kit on refbid from its own test suite in `games/refbid/rules/test/properties.test.ts`

**Checkpoint**: The kit is reusable by any game with one test file.

---

## Phase 6: User Story 4 - Simulate thousands of matches on both runtimes (Priority: P4)

**Goal**: A generic simulator with identical hashes on Bun and Node; the M1 acceptance check.

**Independent Test**: Quickstart section C.

### Tests for User Story 4

- [ ] T033 [P] [US4] Test that a run writes one hash per match, that the same arguments give the same hash file, and that an injected failure exits non-zero with a reproduce line, in `tools/sim/test/match.test.ts`

### Implementation for User Story 4

- [ ] T034 [US4] Generic runner CLI (`--game`, `--variant`, `--seats`, `--matches`, `--total`, `--seed`, `--replay-seed`, `--out`) using `packages/engine-testkit/src/driver.ts` and the registry, in `tools/sim/match.ts` (data-model.md `SimulationRun`)
- [ ] T035 [US4] Summary statistics (finish rate, places per seat, steps, rejected bot actions, autopilot uses) in `tools/sim/stats.ts`
- [ ] T036 [US4] CI job: 100 matches per seat count per variant per registered game on `bun` and `node`, compare hash files, in `.github/workflows/ci.yml` (FR-033)
- [ ] T037 [US4] Nightly job: 10,000 matches on both runtimes, compare hash files, upload summaries, in `.github/workflows/nightly.yml`

**Checkpoint**: The acceptance check can be run.

---

## Phase 7: User Story 5 - The contract meets a real game early (Priority: P5)

**Goal**: Lanternreach runs through the contract unchanged; contract gaps are recorded and closed additively.

**Independent Test**: Quickstart section D.

**Coordination**: check that no other session is editing `games/conquest/rules` before starting; touch only the new file.

### Tests for User Story 5

- [ ] T038 [US5] Test that the wrapper and the existing core give the same final scores for 20 seeds, in `games/conquest/rules/test/game.test.ts`

### Implementation for User Story 5

- [ ] T039 [US5] Prototype wrapper exposing the rules core as a `GameDefinition` (8 seats, one simultaneous revisable decision per tide, engine RNG, public view, `maxSteps`) in `games/conquest/rules/src/game.ts`, registered as `conquest-prototype` in `packages/games-registry/src/index.ts`
- [ ] T040 [US5] Run 100 matches through `tools/sim/match.ts` with the property kit and fix only wrapper issues
- [ ] T041 [US5] Write `specs/002-engine-core/contract-fit-lanternreach.md`: each adaptation, each contract gap and the additive change that closes it (or why none is needed)
- [ ] T042 [US5] Lead: apply any additive contract change from T041 to `packages/engine/src/contract.ts` and re-run the refbid kit

**Checkpoint**: All five stories complete.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [ ] T043 Run quickstart sections A-D for real, record the acceptance check in the milestone PR (SC-001, quickstart section F)
- [ ] T044 [P] Walk through quickstart section E with a scratch game and time it (SC-007); delete the scratch game afterwards
- [ ] T045 [P] Confirm `packages/engine/package.json` has no dependencies (SC-008) and the boundary check passes
- [ ] T046 Re-run the plan's Constitution Check and update `specs/002-engine-core/plan.md`
- [ ] T047 Remove `.scratch/sim-*` output folders and any scratch branches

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

1. Phases 1-2 (lead writes the contract).
2. Phase 3: refbid plays headless.
3. Stop and validate: bots-only matches end with valid rankings.

### Incremental Delivery

1. US1 → a game exists under the contract.
2. US2 → the host is safe for live play; 004 can start once US2 is done.
3. US3 → every game is checked the same way.
4. US4 → acceptance check (T043).
5. US5 → contract checked against Lanternreach; contract becomes v1 for real.

---

## Notes

- [P] tasks touch different files and have no dependencies on unfinished tasks.
- Commit through a branch and pull request; only code that passes tests and typecheck is committed.
- Remove simulator output and scratch games right after each check.
