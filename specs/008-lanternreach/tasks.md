---

description: "Task list for Lanternreach, the first game (M7)"
---

# Tasks: Lanternreach, the First Game

**Input**: Design documents from `/specs/008-lanternreach/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Included. The constitution (principle IV) requires a focused test for every rule and the shared property tests for every game, and the spec's success criteria are test results.

**Organization**: Tasks are grouped by user story. Tasks marked `[x]` exist in the repository today (state on 2026-12-17): the rules core of RULES.md draft 3 with 52 tests (39 rules, 13 bots), three seat-filling bot personalities plus a turtle, the strong and weak ladder bots, the simulator with two tuning passes done, and the single-player demo with a full-match browser check. RULES.md drafts are not rules versions; the draft current when the game is first published on the platform becomes rules version 1 (T074). Rule numbers are never written into tasks; they live in `games/conquest/RULES.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US8)

## Path Conventions

Monorepo per the constitution: `games/conquest/{rules,bots,ui}`, `apps/demo`, `apps/web`, `packages/*`, `tools/sim`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Packages and tooling

- [x] T001 Rules package `@chosen8/conquest-rules` with plain-JSON state and its own seeded RNG in games/conquest/rules/src/ (types.ts, rng.ts, index.ts)
- [x] T002 Bots package `@chosen8/conquest-bots` depending only on the rules package in games/conquest/bots/src/index.ts
- [x] T003 Headless simulator with mixed, balanced, turtle and handicap scenarios and a factorial `--sweep` in tools/sim/run.ts
- [x] T004 Single-player Svelte demo against 7 bots with a full-match headless browser check (desktop and phone) in apps/demo/ and apps/demo/scripts/verify.ts
- [ ] T005 Move the game packages to the platform tooling from 001 (Bun workspaces, Vitest with two workers, shared strict tsconfig) and port the 47 `node:test` tests in games/conquest/rules/test/ and games/conquest/bots/test/
- [x] T006 [P] (Done by 001's wave 3, PR #18: the rules in `.dependency-cruiser.cjs` cover every game by pattern, and `bun run boundaries` passes on `games/conquest/{rules,bots,ui}`.) Add dependency-cruiser rules for games/conquest (rules → engine only; bots → rules, engine; ui → rules, ui-kit, engine) in packages/config/dependency-cruiser.cjs
- [x] T007 [P] Create the `@chosen8/conquest-ui` package skeleton in games/conquest/ui/package.json and games/conquest/ui/src/index.ts

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The rules core every story builds on

- [x] T008 Seeded map with rotational symmetry, jitter and optional extra link per RULES.md in games/conquest/rules/src/map.ts (6 tests in games/conquest/rules/test/map.test.ts)
- [x] T009 Income (including the Tailwind, code name `catchUpIncome`, via `incomeBreakdownOf` and `isBehind`), Brace cost and order validation with stable error codes in games/conquest/rules/src/income.ts and validate.ts (5 tests in games/conquest/rules/test/validate.test.ts)
- [x] T010 Tide resolution rules 1-9 with the ordered event stream in games/conquest/rules/src/resolve.ts (16 tests in games/conquest/rules/test/resolve.test.ts)
- [x] T011 Bells (Dim shards score no Glow; the Toll after scoring, reported as `BellEvent.toll`), final ranking with tiebreaks and shared places, Adrift and Rekindle in games/conquest/rules/src/score.ts (10 tests in games/conquest/rules/test/score.test.ts)
- [x] T012 Bot personalities `expander`, `balanced`, `cautious` and the simulation-only `turtle`, with validated fallback and Dim-aware play in games/conquest/bots/src/index.ts (6 tests in games/conquest/bots/test/bots.test.ts)
- [x] T013 Property tests: termination and spark range over bot matches, determinism, JSON round-trip and structuredClone mid-match, seat-rotation symmetry in games/conquest/bots/test/properties.test.ts (4 tests)
- [x] T014 Export the planning times (normal and first Tide) as constants mirrored from RULES.md, next to `DEFAULT_PARAMS`, in games/conquest/rules/src/types.ts
- [x] T015 Add `tally` to `MatchState` and update it inside `resolveTide` (data-model.md `Tally.maxHeartring`, `Tally.wentAdrift`, `Tally.reentered`, `Tally.captures`, `Tally.aggression`, `Tally.battlesWon`), with a test that no rule reads it, in games/conquest/rules/src/types.ts, resolve.ts and games/conquest/rules/test/tally.test.ts
- [x] T016 Define `LanternreachView` (data-model.md View) and widen `validateOrders`, `planOrders` and `decideOrders` to accept it in games/conquest/rules/src/view.ts, validate.ts and games/conquest/bots/src/index.ts

**Checkpoint**: Rules core ready for wrapping

---

## Phase 3: User Story 1 - Play Lanternreach on the platform (Priority: P1) 🎯 MVP

**Goal**: A full Lanternreach match with humans and bots on the platform, with clocks, reconnect, spectators, settlement and replay.

**Independent Test**: Private room with 3 browsers and 5 bots to the end, a tab reopened mid-Tide, a server restart mid-match, and a replay that ends in the stored places (quickstart step 5).

### Tests for User Story 1

- [ ] T017 [P] [US1] Run the shared property kit from 002 (determinism on Bun and Node, round-trip and snapshot resume, non-interference varying pending orders and the engine seed, fuzzed `validate`, termination, placements, bots never invalid) at 10,000 matches in games/conquest/rules/test/contract.test.ts. As built so far (002 wave 6, PR #39): the kit runs on the prototype entry in `games/conquest/bots/test/kit.test.ts` (2 matches), and the generic simulator plays it under the kit on both runtimes with a hash comparison, 100 matches on every pull request and 1,000 nightly. Left: the 10,000-match run. By the nightly's rate that is about 25 minutes on Bun and 50 on Node, close to the job's 60-minute limit, so it needs a longer limit or the run split in parts
- [ ] T018 [P] [US1] Playwright full match on the platform: 3 browsers and 5 bots, reopen a tab mid-Tide, restart the server mid-match, open the replay, in apps/web/tests/conquest-match.spec.ts

### Implementation for User Story 1

- [x] T019 [P] [US1] (Done by 002's wave 6, PR #39, inside `games/conquest/rules/src/game.ts` and not in a file of its own: written by hand, shape only, its output plain JSON; the test compares it with the orders of 20 recorded matches.) Action schema for `Orders` as a Standard Schema in games/conquest/rules/src/schema.ts
- [ ] T020 [US1] `GameDefinition` wrapper per contracts/game-definition.md (engine contract version 1: map seed drawn from `input.publicRng`, first-Tide time as the clock preset's `firstTurnMs`, `defaultAction` null, no hook for a seat that was left, `view` full state, `outcome` from `ranking` on any state, `maxSteps`; bots and the stand-in go in the `GameEntry`) in games/conquest/rules/src/game.ts. As built so far (002 wave 6, PR #39): this file holds the wrapper as the prototype `('conquest-prototype', 1)`, registered with `audience: 'tools'`, without `facts`; what was adapted is in `specs/002-engine-core/contract-fit-lanternreach.md`. Left: the finished definition under the id `conquest` with `facts` (T059), checked against contracts/game-definition.md, and the prototype's entry removed when T022 registers it
- [x] T087 [US1] Round the shard positions that `createMap` computes with `Math.cos` and `Math.sin` to a fixed grid (for example 4 decimals), or keep them out of the state, so a match state is identical on Bun and Node (engine contract version 1, section 3 rule 5); test that every position in the state is on the grid and that the 1,000-match report for a stated seed is unchanged, in games/conquest/rules/src/map.ts and games/conquest/rules/test/map.test.ts. Must land before T020's wrapper is checked on both runtimes
- [x] T021 [US1] (Done by 002's wave 6, PR #39, in `games/conquest/bots/src/seats.ts`: `seatBots` and `STAND_IN_BOT = 'balanced'`; `decideOrders` and the weight sets moved unchanged to `personality.ts`.) `bots` record (`expander`, `balanced`, `cautious`) calling `decideOrders(view, seat, name, rng)` with the engine RNG in games/conquest/bots/src/contract.ts
- [ ] T022 [US1] Registry entry `('conquest', 1)` with definition, ui loader, badges and pool `conquest:ffa:standard` in packages/games-registry/src/index.ts
- [x] T023 [US1] Move the board and game panels from apps/demo/src/game/ (Board, Sigil, geometry, guilds, planner, playback, describe) and apps/demo/src/shell/ (OrderTray, BellTrack, Scoreboard, PlaybackBar, Recap, GlowChart, HelpDialog, EndScreen) into games/conquest/ui/src/; keep session.svelte.ts, Opening and MatchScreen in apps/demo; `npm run demo:verify` passes after the move
- [ ] T024 [US1] `GameUi.svelte` with the props and callbacks of contracts/ui-package.md (draft, lock in, unlock, locked seats, deadline) in games/conquest/ui/src/GameUi.svelte
- [ ] T025 [US1] Mount `GameUi` in the platform match screen through the registry's ui loader with seat bar, clocks and chat from packages/ui-kit in apps/web/src/routes/m/[matchId]/+page.svelte. The moved components read the page's theme properties (`--text-3` and the others the demo's global stylesheet defines); the platform page must provide the same properties, from `packages/ui-kit` (review of PR #20). From T091 (review of PR #52, 2026-12-18): the page mounts `SoundToggle` in the match header and the shared sound controller from `games/conquest/ui` (the gesture unlock and the cue wiring, moved out of `apps/demo` in PR #52), so cues play on the platform as in the demo; the opening theme stays demo-only
- [ ] T026 [US1] Player-readable text, in the game's glossary, for every `OrderErrorCode` in games/conquest/ui/src/describe.ts
- [ ] T080 [US1] Integration test: when no human controls any seat of a running rated Lanternreach match, it ends at once, the humans are placed by leave order (later leavers above earlier ones), bots do not play it out, and it stays rated with one rating change per human (host rule from 002/004, settlement from 005) in apps/web/tests/conquest-match.spec.ts

**Checkpoint**: Lanternreach is playable on the platform

---

## Phase 4: User Story 2 - A board that works on a phone and by keyboard (Priority: P1)

**Goal**: Meet principle VIII where the demo falls short today.

**Independent Test**: Phone-width full match, keyboard-only full match, reduced-motion full match (quickstart step 4).

### Tests for User Story 2

- [x] T027 [P] [US2] Tap-target measurement script: every shard and control ≥ 44 × 44 px at 360 px width, no overlapping targets (today the Heartring shards fail) in apps/demo/scripts/measure-targets.ts
- [x] T028 [P] [US2] Extend the browser check with a keyboard-only full match and a run with reduced motion emulated that fails on any running animation during playback in apps/demo/scripts/verify.ts

### Implementation for User Story 2

- [x] T029 [US2] Enlarge Heartring hit areas to at least 44 px, split overlapping hit regions between neighbours, and add tap-to-zoom on the centre at narrow widths in games/conquest/ui/src/geometry.ts and Board.svelte
- [x] T030 [US2] Roving tabindex so the map is one tab stop instead of one per shard (48 today) in games/conquest/ui/src/Board.svelte
- [x] T031 [US2] Arrow-key navigation along links with a directional fallback, Enter to select, letter keys for Kindle, Drift, Brace and Rekindle, Escape to cancel, in games/conquest/ui/src/keyboard.ts
- [x] T032 [US2] Keyboard path for every order including the Drift amount and removing orders in games/conquest/ui/src/OrderTray.svelte
- [x] T033 [US2] Review every animation for reduced motion (Board, BellTrack, Scoreboard, PlaybackBar, Opening in the demo) and make playback still frames with captions and manual stepping when reduced motion is requested in games/conquest/ui/src/playback.ts and PlaybackBar.svelte
- [x] T034 [P] [US2] Show sigil and guild name with colour on the map, scoreboard, battle explanations and end screen; review in greyscale, in games/conquest/ui/src/Sigil.svelte and guilds.ts
- [x] T035 [P] [US2] Text for assistive technology per shard: owner, sparks, links, pending orders, Dim, in games/conquest/ui/src/describe.ts
- [x] T085 [US2] On tablet and desktop, lay the map out to fill the available area with the distance between shards growing with it, so resolution effects between shards have room; keep the phone portrait layout and its tap-target check unchanged (spec FR-018b; owner's first feedback), in games/conquest/ui/src/geometry.ts and Board.svelte, with screenshots and a distance measurement at phone, tablet and desktop sizes in apps/demo/scripts/verify.ts
- [x] T086 [US2] Read every rule number and rule option the board shows (planning time, costs, caps, Tides per Bell, Bell weights, Toll, Tailwind) from the match's `params` through the rules package's helpers (`matchTides`, `tidesPerBell`, `bellAfterTide`, `bellMultiplier`), never from constants or fixed text (spec FR-018c; owner's first feedback), with a render test using non-default params and a source search for rule numbers in interface text, in games/conquest/ui/src/ and games/conquest/ui/test/params.test.ts

> **Note (2026-12-17)**: wave A2 (T027-T035, T085, T086) merged with PR #24 after two review rounds; the 18 findings of round 1 were fixed by the lead's agent after a takeover. Choices made while building are in `research.md` ("Details chosen while building wave A2"), the new public surface in `contracts/ui-package.md`. Two things the review moved to wave A3: the battle chips' tap targets (T037) and the Tailwind's reason, which is only a hover tooltip (T073). On a phone the board's frame is 5 to 7% larger than before, so the guild names fit on the rim (FR-016); shard spacing and tap targets are unchanged.

**Checkpoint**: Board passes SC-005 and SC-006; reduced motion reviewed

---

## Phase 5: User Story 3 - Understand what happened in a Tide (Priority: P2)

**Goal**: Battle results readable in busy Tides; Dim shards and the Toll visible where they act; rule options shown only when a match has them on.

**Independent Test**: Recorded busy Tides shown to test players; at least 80% correct answers (SC-007).

- [x] T036 [P] [US3] Extract the busiest Tides (most battles) from seeded simulations as fixtures in tools/sim/conquest/busy-tides.ts
- [x] T037 [US3] Replace the cryptic battle result chips, which overlap in busy rounds, with short worded labels placed by a deterministic non-overlap pass with a numbered-marker fallback in games/conquest/ui/src/labels.ts and Board.svelte. From the review of PR #24: at 360 px the chips on the map are 20.7 px (full) and 26.3 px (marker) tall, under FR-013's 44. The new labels and markers either have a 44 × 44 tap target that overlaps no other target, or are not interactive at phone width (the list of battles opens the same sentences), and `apps/demo/scripts/measure-targets.ts` judges them instead of logging them
- [x] T038 [US3] Battle explanation on selection: every force with its strength (Footing, Brace bonus) and the outcome in words, including ties, in games/conquest/ui/src/describe.ts
- [x] T039 [US3] Per-Tide summary of the player's shards gained and lost, Scatter, Glow and, after a Bell, the Toll paid and shards left Dim, each linked to its shard, in games/conquest/ui/src/Recap.svelte
- [x] T071 [US3] Mark Dim shards as scoring nothing during planning and explain Glow lost to Dim shards and unlit Reaches after a Bell (data-model.md `BellScore.dimShards`, `BellScore.unlitReaches`) in games/conquest/ui/src/Board.svelte and BellTrack.svelte
- [x] T072 [US3] Toll step in the playback after the Bell score, from `BellEvent.toll` (data-model.md Events), with shards left Dim called out, in games/conquest/ui/src/playback.ts
- [x] T073 [US3] Show rule options only when the match's params switch them on: the Tailwind as its own income line with its reason (`catchUpIncome > 0`; `incomeBreakdownOf`, `isBehind`) and a Bell's weight when it differs from the others (`bellMultiplier`); in the base game (draft 3) neither appears; in games/conquest/ui/src/OrderTray.svelte and BellTrack.svelte. From the review of PR #24: the Tailwind's reason is today only a `title` tooltip on the income line (`tailwindReason`), which touch and keyboard never show; make it readable without hover
- [ ] T040 [US3] Usability check with at least 6 players on the busy-Tide fixtures, including Bells with a Toll; record answers and fixes in games/conquest/ui/usability/tide-readability.md

> **Note (2026-12-17)**: a second interface round covering the four known weak spots (battle results, phone tap targets, keyboard, reduced motion), the display of Dim shards and the Toll, and the owner's first feedback (map layout on tablet and desktop, rule numbers from the match's parameters; T085, T086) is in progress. These tasks stay unchecked until the coordinator has reviewed its result and ticks them.

---

## Phase 6: User Story 4 - A fair game where nobody is out early (Priority: P2)

**Goal**: Balance targets of spec FR-027 met with recorded evidence; the open tuning questions of RULES.md answered.

**Independent Test**: The 10,000-match report for the rules to be published meets every FR-027 target (SC-002).

- [x] T041 [P] [US4] Add the share of owned shards at the cap as a maximum over all Bells (today reported at Bells 4 and 8 only) and the shared-places rate to tools/sim/run.ts. Done (B2): the cap share is printed for every Bell with its maximum, shared places as the share of matches with any shared place and with a shared 1st place
- [x] T042 [P] [US4] Write each run as a report file with seed, match count, params and rules draft or version in tools/sim/conquest/reports/. Done (B2): every run writes `tools/sim/conquest/reports/<name>.md` (`--report <name>`, `--no-report` to skip) with the seed, match counts, command, rule parameters, rules draft, the seat-filling personalities' weights and, for a normal run, the FR-027 table; the file holds no clock time, so the same command writes the same bytes
- [x] T043 [US4] Investigate why spark counts clustered at 0 and at the cap in draft 1 (answered by draft 2: Dim shards score no Glow, the Toll; evidence and rejected levers in RULES.md "Tuning record")
- [x] T044 [US4] Investigate why early leads compounded and comebacks were rare in draft 1 (answered by draft 2: slower income growth from territory and complete Reaches, the Tailwind; draft 3 later removed the Tailwind from the base game, see T081; evidence in RULES.md "Tuning record")
- [x] T045 [US4] Owner's balance targets decided on 2026-12-17 and written into spec FR-027; replaced the same day for draft 3 (ladder targets for the strong and weak bots, Bell 2 correlation floor, last-Tide lead-change cap; the target for a guild that passes its first two Tides dropped)
- [x] T046 [US4] Apply the chosen changes to games/conquest/RULES.md (draft 2, with tuning record) and `DEFAULT_PARAMS` in games/conquest/rules/src/types.ts (`unlit: 'glow'`, Toll parameters, `catchUpIncome`; draft 3's changes are recorded under T081), with focused tests in games/conquest/rules/test/score.test.ts and validate.test.ts
- [ ] T047 [US4] Run the 10,000-match acceptance report for the draft to be published, all-standard plus one strong among seven standard and one weak among seven standard (`--strong-matches`), and compare it with every FR-027 target (needs T041 for the cap share at every Bell); the tuning record's draft 3 figures meet the targets, but the strong bot's win rate there is from 500 matches only; if a seat target fails, examine the bots before the rules (research R7). Report in tools/sim/conquest/reports/ — Report run, task open (B2, 2026-12-17, seed 2027, 10,000 matches per configuration): with the bots as they were, all 13 targets pass (`tools/sim/conquest/reports/draft3-acceptance-seed2027-bots-before-retune.md`; strong bot 35.7% wins, place 2.84). With the personalities evened by T077, 12 pass and one FAILS: the Bell 2 rank correlation is 0.114 against a floor of 0.2 (`tools/sim/conquest/reports/draft3-acceptance-seed2027.md`). No seat target fails. The earlier 0.35 came from the uneven bots, not the rules: eight identical balanced bots give 0.14 under both. The same report has a mixed-skill field (2 strong, 4 standard, 2 weak) as its own section, for that decision. SC-002 is not met, and this task stays open until the Bell 2 target is decided on issue #2. Decided by Mihailo on 2026-12-18 (spec FR-027): the Bell 2 floor (at least 0.2) is judged on the mixed-strength field and the Bell 4 band (0.4 to 0.75) on equal bots, with no rule change. With this decision the draft 3 acceptance report (`tools/sim/conquest/reports/draft3-acceptance-seed2027.md`: mixed-skill field Bell 2 = 0.80, equal bots Bell 4 = 0.56) meets the target. Left: the lead records the decision and these figures in RULES.md's tuning record, then ticks this task
- [ ] T074 [US4] When the game is first published on the platform (before the first match played by players there, at the latest when the closed beta opens), freeze the current RULES.md draft as rules version 1 in games/conquest/rules/src/versions/v1.ts and point the registry entry at it; from then on every rule or number change is a new version module (spec FR-009). Test matches played before that are discarded
- [ ] T048 [US4] Golden replays for rules version 1, run nightly, in tools/sim/conquest/golden/

### Follow-up: open tuning questions of RULES.md (answered before public launch)

- [x] T081 [US4] Skill expression (is the game competitive?): built the skill ladder, a `strong` bot (`strongOrders`, one Tide of lookahead through the real reducer, `evaluateState`) and a `weak` bot (`weakOrders`) in games/conquest/bots/src/ladder.ts, exposed through `BotKind` and `decideBotOrders`, with scenarios `--strong-matches` and `--ladder` in tools/sim/run.ts. Decided (RULES.md draft 3): under draft 2 the strong bot won only about twice its fair share, so the Tailwind and the double final Bell were removed from the base game and every Bell counts the same; both stay as rule options (`catchUpIncome`, `finalBellMultiplier`, plus `tidesPerBell` and `bellWeights`) that are off. Rejected: three Tides per Bell, the Tailwind with equal Bells, the double final Bell alone; a larger map was not needed. The ladder bots are measurement and reference tools, not seat fillers (spec FR-023), and the strong bot is the reference for T083
- [ ] T075 [US4] Casual mode: should a casual mode turn the Tailwind and the double final Bell back on? Run the balance report with both options on under draft 3's other rules, ask beta players whether ranked matches feel too punishing, and give the owner a recommendation; if adopted, the mode gets its own parameter set, balance targets and rating treatment (spec Assumptions); record in RULES.md — Simulation part done (B2): `tools/sim/conquest/reports/draft3-casual-options-seed2027.md` (Tailwind +1 and double final Bell, 10,000 mixed matches, seed 2027; strong and weak bot 2,000 each). Three FR-027 targets fail there (Bell 2 correlation -0.06, Bell 4 correlation 0.34, lead change in the last Tide 37%); the strong bot wins 29.4%, last at Bell 4 reaches the top four 22.6%, the Tailwind is drawn in 36.6% of guild-Tides and the double Bell changes the winner in 22.7% of matches. Decided by Mihailo on 2026-12-18: no casual mode at launch; it can be proposed again after the beta. Left: the beta question, then, if the evidence supports it, a new proposal to the owner; the lead records the decision in RULES.md
- [ ] T076 [US4] Is falling behind now too harsh? Measure how often a guild last (and bottom three) at Bell 4 reaches the top four, with standard bots and with the strong bot, and compare with how beta players who fell behind rated their matches; record in RULES.md — Simulation part done (B2): `tools/sim/conquest/reports/draft3-acceptance-seed2027.md` (10,000 matches, seed 2027). Standard bots: last at Bell 4 reaches the top four 11.6%, bottom three 22.1% (5.4% and 15.2% with the bots before T077). The strong bot among seven standard: bottom three at Bell 4 in 1,264 of 10,000 matches, top four from there 34.0%; last 346 times, top four 21.1%. Beta comparison remains
- [x] T077 [US4] Uneven seat-filling personalities: under draft 3 the expander wins far more and the cautious bot far less than its share; add a per-personality win rate to tools/sim/run.ts, retune the personality weights in games/conquest/bots/src/index.ts toward even strength (or decide to keep the spread and say why), re-run the balance report because bot-only numbers depend on the mix, and set each bot's `strength` (T050); record in RULES.md. Done (B2) except `strength`, which stays with T050: the simulator prints win rate and average place per bot; the cautious bot's `guard` went from 1.3 to 1 and its `braceRatio` from 1 to 1.1 (it braced whenever a neighbour matched its sparks, which tied up income). Win rate per seat played, 10,000 mixed matches, seed 2027: expander 17.4% → 13.4%, balanced 14.0% → 11.4%, cautious 6.1% → 12.7%; average places 4.02/4.19/5.27 → 4.53/4.57/4.39. The balance report was re-run (T047). The tuning-record text for RULES.md is proposed in the same PR
- [ ] T078 [US4] How often rule 8 lets a weak shard survive two large attackers and whether players find it wrong: frequency from simulation (already reported), feedback from the beta; record in RULES.md
- [ ] T079 [US4] Is the limit on Drift and Brace orders enough late in the match: measure how often bots and beta players hit it in the last Tides (metric added to tools/sim/run.ts); record in RULES.md — Simulation part done (B2): metric added (guild-Tides using every Drift/Brace order, per quarter of the match and per bot). `tools/sim/conquest/reports/draft3-acceptance-seed2027.md`: standard bots use all 4 orders in 0.1% of guild-Tides in Tides 13-16 (about 1 order per Tide on average), the strong bot in 1.7% of its Tides there. The bots plan few orders, so this says little about people; beta measurement remains
- [ ] T082 [US4] The Adrift rules are untested because nobody goes Adrift in bot-only matches: add a scenario that forces guilds Adrift (for example two aggressive bots targeting one guild) in tools/sim/run.ts, test Rekindle and re-entry there, and watch Adrift guilds in the beta; record in RULES.md — Simulation part done (B2): `--hunt-matches N` seats hunters (`hunterOf` in games/conquest/bots/src/index.ts) on the 2, then the 4, nearest seats of one standard guild; tests of Rekindle and re-entry on those matches in games/conquest/bots/test/adrift.test.ts. `tools/sim/conquest/reports/draft3-acceptance-seed2027.md` (2,000 matches each, seed 2027): the hunted guild goes Adrift in 17.9% / 38.0% of matches, first around Tide 10, re-enters in 93% / 95.5% of those and ends the match Adrift in 12.6% / 14.1%; 97% of Rekindle orders take a shard. Watching Adrift guilds in the beta remains

---

## Phase 7: User Story 5 - Bots that fill seats well (Priority: P2)

**Goal**: Valid, fast, view-only bots with distinct styles.

**Independent Test**: Zero invalid orders in 10,000 matches; p99 decision under 50 ms on the production server (SC-008).

- [ ] T049 [P] [US5] Benchmark bot decisions on the production server size and report p99 per personality in tools/sim/conquest/bench-bots.ts
- [ ] T050 [P] [US5] Measure the seat-filling personalities' win rates and styles in simulation (after T077) and set each bot's `strength` in games/conquest/bots/src/seats.ts (today 3, 1 and 2 for expander, balanced and cautious, the order of their win rates in the tuning record; set in PR #39)
- [ ] T051 [US5] Test that a bot taking over mid-match continues from the current position with the engine RNG only, and that only the seat-filling personalities are registered (not `strong`, `weak` or `turtle`; spec FR-023), in games/conquest/bots/test/takeover.test.ts
- [ ] T052 [US5] Keep `botRng(state.seed, …)` and `botOrders` as simulator and demo helpers only; document that platform bots must not use them in games/conquest/bots/src/index.ts

---

## Phase 8: User Story 6 - An original game, clear of other games' rights (Priority: P2)

**Goal**: FR-030 to FR-038 verified and recorded.

**Independent Test**: The originality checklist passes and the trademark report exists (SC-010).

- [x] T053 [P] [US6] Originality checklist covering FR-030 to FR-038 in games/conquest/ORIGINALITY.md
- [x] T054 [P] [US6] Scan of all player-visible strings, metadata and the registry entry against a blocklist of trademarks and other games' terms in games/conquest/scripts/originality-scan.ts
- [x] T055 [US6] Asset provenance list: fonts used by the demo (`@fontsource` IM Fell English, IM Fell English SC, Alegreya Sans) with licences, sigils, colours and typography, in games/conquest/ORIGINALITY.md
- [x] T056 [US6] Glossary consistency review of every interface text against RULES.md Terms in games/conquest/ui/src/
- [ ] T057 [US6] Trademark search for the game name, CHOSEN8 and the eight guild names (Tidelamp, Emberwick, Nightjar, Sunmoth, Cinnabar, Mossglow, Hollyhock, Starling) (external service), plus an assessment of how close the working title and the lantern theme are to the published tile game whose title starts with "Lanterns" (on the originality blocklist), with the result recorded; rename the game or a guild before launch if it is not cleared, in games/conquest/ORIGINALITY.md
- [ ] T058 [US6] Lawyer review of genre and comparison wording for marketing, recorded in games/conquest/ORIGINALITY.md

---

## Phase 9: User Story 7 - Game badges and fair-play facts (Priority: P3)

**Goal**: Facts for 006 badges and 007 pair statistics; the reference-bot comparison for 007's automated-play signal.

**Independent Test**: Scripted matches award each badge once; aggression facts match hand-computed values.

- [ ] T059 [US7] `facts(state, outcome)` from the tally and Bells, with `maxHeartring` counting only lit (scoring) Heartring shards (data-model.md `Facts.maxHeartringAtBell`, `Facts.cameBackFromAdrift`, `Facts.completeReachAtFinalBell`, `Facts.aggression`) in games/conquest/rules/src/facts.ts
- [ ] T060 [P] [US7] Three game badges (`conquest:full-heartring`, `conquest:relit`, `conquest:reachholder`) per the 006 badge contract, awarding only for matches with end reason `tides-complete`, in games/conquest/rules/src/badges.ts
- [ ] T061 [P] [US7] Tests for facts on hand-built positions and for each badge condition in games/conquest/rules/test/facts.test.ts
- [ ] T062 [US7] Honest-bot aggression baseline by seat distance for 007's collusion statistics in tools/sim/conquest/aggression-baseline.ts
- [ ] T083 [US7] `decisionAgreement(view, seat, orders, rng)` using the strong ladder bot from T081 as the reference (`decideBotOrders(view, seat, 'strong', rng)`, spec FR-029a) (data-model.md `DecisionAgreement.agreement`, `DecisionAgreement.size`), registered as an optional member of the registry entry, with tests that it is deterministic, reads only the view, and scores identical orders 1, in games/conquest/bots/src/agreement.ts and games/conquest/bots/test/agreement.test.ts
- [ ] T084 [US7] Measure in simulation how well the agreement score separates the strong bot from the seat-filling bots, the weak bot and a noisy strong bot (as a stand-in for humans), and hand the distributions to 007 for threshold tuning, in tools/sim/conquest/agreement-baseline.ts

---

## Phase 10: User Story 8 - Closed beta (Priority: P3)

**Goal**: The M7 acceptance check on the live platform.

**Independent Test**: The beta record shows the agreed matches and a decision for every finding (SC-003).

- [ ] T063 [US8] Beta plan (testers, period, feedback channel, what is measured) agreed with the owner in games/conquest/BETA.md
- [ ] T064 [US8] Run the beta; record matches with at least 3 humans and every finding with its decision in games/conquest/BETA.md
- [ ] T065 [US8] Check that every beta match replays to its stored result (SC-009) with tools/sim/conquest/golden/

---

## Phase 10a: User Story 9 - Sound and an opening theme (Priority: P3)

**Goal**: cues and an original opening theme, synthesised in the browser, on after the first click, mutable and remembered (Mihailo's decisions of 2026-12-17 on [#17](https://github.com/thechosen8/platform/issues/17)). The contributor's prototype attached to #17 may be used as a starting point; it is not code of this repository until it lands through a PR.

**Independent Test**: User Story 9's scenarios in the demo; `demo:verify` with zero console errors.

- [ ] T088 [US9] The audio engine in games/conquest/ui/src/sound/engine.ts: one lazily made `AudioContext`, created or resumed on the first click or tap and never before; a master gain for mute and volume; the muted choice in `localStorage`; a silent no-op where audio is missing or refused (FR-041, FR-045). Tests in games/conquest/ui/test/sound.test.ts with a fake context: nothing is made before a gesture, mute is remembered, a missing context throws nothing
- [ ] T089 [US9] Cues as pure functions from what the interface already knows (planning actions, playback steps, Bell phases) to a list of timed notes, in games/conquest/ui/src/sound/cues.ts, and their scheduling on the engine following playback speed, pause, hold and reduced motion (FR-042, FR-043). Tests: each cue is chosen for its event and for no other, a paused playback schedules nothing, reduced motion gives no repeated loop
- [ ] T090 [US9] The opening theme in games/conquest/ui/src/sound/theme.ts, looping on the opening screen only and stopping when a match starts or sound is muted
- [ ] T091 [US9] The mute control (`SoundToggle.svelte`: a real button with its state in words, reachable by keyboard, at least 44 px on a phone) on the opening screen and in the match header of the demo and the platform's match page; the cues wired at the existing hooks of the board, the playback and the Bell
- [ ] T092 [US9] Originality check of the theme and the cues by ear against well-known film and game scores, and the provenance line "synthesised in this repository" in games/conquest/ORIGINALITY.md (FR-044); `demo:verify` passes with zero console errors and a check that no sound starts before the first gesture (FR-045)

---

## Phase 10b: User Story 10 - A long match (Priority: P3)

**Goal**: a long-match preset beside the standard 16-Tide match, tuned to FR-027's targets before it is offered (Mihailo's decision of 2026-12-18, after a player's feedback).

**Independent Test**: User Story 10's scenarios; the preset's balance report in RULES.md's tuning record.

- [ ] T093 [US10] Lead: candidate long presets as rules parameters (for example 24 Tides with Bells every second Tide, and 24 or 32 Tides with other Bell spacings), each run for 10,000 seeded matches with the balance report, in tools/sim; the chosen preset and the rejected ones recorded with seeds in RULES.md's tuning record, and the preset added to RULES.md as its own rules option (FR-046, FR-047; Ask first: RULES.md and `DEFAULT_PARAMS`)
- [ ] T094 [US10] The preset as a table option in the game's options schema (engine contract options, no engine change) and its own rules version, in games/conquest/rules/src; tests that a long table plays the preset's Tides and Bells and that the standard table is unchanged (golden replays still pass)
- [ ] T095 [US10] The length choice in room settings and the length with an estimated duration on the lobby, join screen and match history, in games/conquest/ui and the platform's room pages (FR-048); the board's counters and help text read the preset's numbers (FR-018c)
- [ ] T096 [US10] The demo offers the long preset; `demo:verify` plays one long match to its end with zero console errors

---

## Phase 10c: User Story 11 - A strategy look (Priority: P2)

**Goal**: the game looks like a strategy game rather than a casual one, readable on a phone (Mihailo's decision of 2026-12-18, after a player's feedback).

**Independent Test**: before-and-after screenshots at 390, 768 and 1440 px approved by Mihailo; `demo:verify` and the target-size check pass.

- [ ] T097 [US11] Art direction in games/conquest/ui/ART-DIRECTION.md: palette (with contrast pairs), shard and sigil style, typography, density of the scoreboard and recap, motion; sketched for this game only, with no reference images from other games (FR-050, FR-052). Mihailo approves it on #2 before T098 starts
- [ ] T098 [US11] Restyle the board (shards, links, sparks, sigils, markers) to the art direction in games/conquest/ui/src, keeping FR-016 and FR-017 (the label and marker sweeps of wave A3 still pass)
- [ ] T099 [US11] Restyle the scoreboard, playback bar, recap, Bell screen, results and the opening screen in games/conquest/ui and apps/demo
- [ ] T100 [US11] Screenshots at 390, 768 and 1440 px of the opening screen, planning, a busy playback, a Bell and the results, before and after, posted on #2 for Mihailo's sign-off; `demo:verify` and `measure-targets` pass; contrast checked against WCAG AA (FR-051)

---

## Phase 11: Polish & Cross-Cutting Concerns

- [ ] T066 [P] Rewrite help text in the game's own words from RULES.md, without numbers that can drift from the rules, in games/conquest/ui/src/HelpDialog.svelte
- [ ] T067 Engine diff review: only additive changes to packages/engine during this feature (SC-001)
- [ ] T068 Re-run the Constitution Check in specs/008-lanternreach/plan.md
- [ ] T069 Run quickstart.md end to end
- [ ] T070 Remove scratch output: apps/demo/.shots/, simulator outputs not kept as reports, test containers and processes

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: T005 and T006 need 001; T007 has no dependency.
- **Foundational (Phase 2)**: T014-T016 have no platform dependency and can start now.
- **US1 (Phase 3)**: needs Phase 2 and 002 (contract, property kit), which is complete since 2026-12-17; T018, T025 and T080 also need 004 and 005, and T022 waits for publication (T074) and for the fields of 005 and 006.
- **US2, US3 (Phases 4-5)**: need T023 (board moved); can start before the platform exists, because the demo hosts the same ui package. A second interface round on these tasks is in progress (2026-12-17); they are ticked after review.
- **US4 (Phase 6)**: T043-T046 and T081 are done (draft 3); T041, T042, T047 can run now (T047 after T041); T074 happens at first publication on the platform and before US8; T048 follows T074; T077 can run now and precedes T050 and the final T047 run if it changes the personalities; T075, T076, T078, T079 and T082 need the beta for their final answers, and any rule change they cause is a new rules version (before T074 a new draft).
- **US5 (Phase 7)**: needs T021, which is done (002 wave 6), so T049-T052 can start.
- **US6 (Phase 8)**: T053-T056 can start now; T057 must finish before public launch, not before beta.
- **US7 (Phase 9)**: needs T015 and 006/007 contracts; T083-T084 use the strong bot of T081 (done).
- **US8 (Phase 10)**: needs US1, US2, T047, T074 and 005-007 live.
- **US9 (Phase 10a)**: after wave A3 (the same package and the same playback hooks); needs nothing from the platform.
- **US10 (Phase 10b)**: T093 can start now (simulator only); T094-T096 after T093. Needs nothing from the platform except T095's room pages (004 wave 9).
- **US11 (Phase 10c)**: T097 can start now; T098-T100 after Mihailo approves T097 and after wave A3 merges (the same package). Before the beta (US8).
- **Polish (Phase 11)**: last.

### User Story Dependencies

- US1 is the MVP. US2 and US3 depend on T023 only. US4, US5, US6 are independent of each other. US7 depends on T015. US8 depends on everything it puts in front of testers.

### Parallel Opportunities

- Now, without the platform: T007, T014-T016, T041, T042, T047, T053-T056, and T023 followed by Phases 4-5 in the demo.
- Respect the machine limit: at most two heavy jobs (10,000-match simulations, browser checks) at once.

---

## Parallel Example: User Story 2

```bash
Task: "Tap-target measurement script in apps/demo/scripts/measure-targets.ts"
Task: "Keyboard-only and reduced-motion runs in apps/demo/scripts/verify.ts"
Task: "Sigil and name with colour in games/conquest/ui/src/Sigil.svelte and guilds.ts"
Task: "Assistive text per shard in games/conquest/ui/src/describe.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Finish Phase 1-2 (T005-T016).
2. Phase 3: wrap, register, move the board, mount it.
3. Validate with a private-room match on the platform; stop and review.

### Incremental Delivery

1. Before the platform exists: T014-T016, T023, Phases 4-5 in the demo, balance measurement T041, T042, T047, originality T053-T056.
2. With 002: T017, T019-T022.
3. With 004-005: T018, T025; then US5 and US7.
4. Freeze rules version 1 at first publication (T074), then the beta (US8) and the follow-up tuning questions (T075-T079, T082).
5. Trademark result (T057) before public launch.
