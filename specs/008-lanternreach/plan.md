# Implementation Plan: Lanternreach, the First Game

**Branch**: `008-lanternreach` (no git branch; folder created directly) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: Written to the output of the `/speckit-plan` command. Depends on 002 (engine contract, MatchCore, property-test kit, registry), 004 (live play), 005 (settlement, replays), 006 (badges) and 007 (pair statistics). Rule numbers live only in `games/conquest/RULES.md`.

## Summary

Lanternreach already exists headless: a pure rules core (`games/conquest/rules`), heuristic bots (`games/conquest/bots`), a simulator (`tools/sim/run.ts`) and a single-player Svelte demo (`apps/demo`) with a full-match browser check. M7 makes it a platform tenant:

1. **Wrap** the rules as a `GameDefinition` (002) in `games/conquest/rules/src/game.ts`: `setup` → `createMatch`, `decision` → all seats, simultaneous, revisable, `resolveWhen: 'all'`; `validate` → `validateOrders` on the view; `resolve` → `resolveTide`; `view` → the full `MatchState`, whose `seed` becomes a public map seed drawn from the engine's `publicRng` (research R1); `outcome` → `ranking`; `facts` → badge facts and the per-pair `aggression` matrix. Details in [contracts/game-definition.md](./contracts/game-definition.md).
2. **Bots** adapt to the contract's `decide(view, seat, rng, budgetMs)`; `decideOrders` already takes an injected RNG. `botRng(state.seed, …)` stays a simulator and demo helper only, because on the platform the map seed is public.
3. **Move the board** from `apps/demo/src/game` (and the game-specific parts of `apps/demo/src/shell`) into `games/conquest/ui`, behind the interface in [contracts/ui-package.md](./contracts/ui-package.md); the demo and `apps/web`'s match screen both import it. Fix the demo's known weak spots on the way.
4. **Tune**: two tuning passes are done (RULES.md draft 3; evidence in its "Tuning record"). Draft 2 made Dim shards score no Glow, slowed income growth from territory and added the Toll; draft 3, measured with the skill ladder (strong and weak bots), removed the Tailwind and the double final Bell from the base game, keeping both as rule options that are off. Remaining: confirm every target of spec FR-027 at 10,000 matches, including the ladder targets, and answer RULES.md's "Open tuning questions" with simulation and beta data.
5. **Show the rules** in the board: Dim shards marked as scoring nothing, a Toll step after each Bell, rule options shown only when a match has them on; every rule number read from the match's parameters; on tablet and desktop a map that fills its area with more space between shards (owner's first feedback; contracts/ui-package.md).
6. **Ship**: register `conquest` in `packages/games-registry`, freeze the then-current RULES.md draft as rules version 1 at first publication on the platform, declare badges, run the originality review and the closed beta.

## Technical Context

**Language/Version**: TypeScript (strict). The existing packages run on Node 24 with npm workspaces and `node --test`; they move to the monorepo tooling of 001 (Bun workspaces, Vitest) as part of this feature. Versions confirmed at install time.

**Primary Dependencies**: None for rules (engine contract types only). Bots: rules. UI: Svelte 5 and `packages/ui-kit`. Demo: Vite, Svelte, `playwright-core` (existing). Fonts in the demo: `@fontsource` packages (existing; licences to be checked in the originality review).

**Storage**: None in the game; matches, steps and facts are stored by the platform (004/005).

**Testing**: Existing 52 tests (39 in rules: map, resolve, score including Dim scoring, the Toll and the rule options, validate; 13 in bots: behaviour, properties and the ladder bots) move to Vitest; the shared property kit from 002 is added; `apps/demo/scripts/verify.ts` stays as the demo's full-match browser check; Playwright on `apps/web` for the platform match; automated tap-target and keyboard checks.

**Target Platform**: Evergreen desktop and mobile browsers (360 px wide minimum); server per 001.

**Project Type**: Game packages (rules, bots, ui) inside the monorepo plus registry entry.

**Performance Goals** (targets set by this plan; the existing bot test already asserts a decision "well under 5 ms" on the development machine): `resolveTide` under 5 ms; bot decision under 50 ms p99 on the production server (FR-022); board renders 60 fps during playback on a mid-range phone; 10,000-match simulation completes on the development machine within the two-heavy-jobs limit.

**Constraints**: Rules import only the engine contract; bots import rules and engine; ui imports rules, ui-kit and engine (dependency-cruiser, 001). No rule number outside RULES.md and `DEFAULT_PARAMS` (which mirrors RULES.md). Additive engine changes only.

**Scale/Scope**: One game, one mode, one pace; later layers excluded (FR-039).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | Existing rules are pure with plain-JSON state; tests cover determinism and JSON round-trip; the wrapper adds no I/O, clock or `Math.random`. |
| II | Server Authority, Per-Player Views | Pass | Unrevealed orders are held by the host, never in state; the engine's secret seed never enters game state (the map seed in state is public by design, research R1); bots draw randomness only from the engine RNG; the host's tests keep pending orders hidden, and the public-seed independence check varies the match seed under a fixed public seed. |
| III | The Engine Knows No Game | Pass | Game added through `GameDefinition` + one registry entry; the longer first Tide uses the clock's `firstTurnMs` from 002 version 1; any engine addition is proven on `refbid` first. |
| IV | Proven by Tests and Simulation | Pass | Every rule has a focused test (rules 1-9, Bells, Dim scoring, Toll, Adrift, and each rule option switched on); shared property tests at 10,000 matches; the skill ladder measures whether skill pays; draft 2's and draft 3's changes carry their evidence in RULES.md's tuning record, and so must every later change. |
| V | Settled Once, Recomputable Forever | Pass | RULES.md drafts become a frozen rules version (v1) at first publication on the platform; after that every change is a new frozen module; golden replays per version. |
| VI | Original Work Only | Pass | Original theme, map, glossary and art; FR-030 to FR-038 as requirements; trademark check before launch. |
| VII | Small, Portable, Explicit | Pass | No new runtime dependency; the game's packages stay dependency-free except Svelte in `ui`. |
| VIII | Players First | Pass after the UI tasks | Sigils plus colour, 44 px targets, keyboard navigation, reduced motion are requirements here because the demo misses them today (tasks T027-T035); Adrift/Rekindle means no elimination. |

Post-design re-check: unchanged; row VIII is re-verified when Phase 4 of tasks.md is done.

## Project Structure

### Documentation (this feature)

```text
specs/008-lanternreach/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── game-definition.md
│   └── ui-package.md
├── checklists/
│   └── requirements.md
├── spec.md
└── tasks.md
```

### Source Code (repository root)

```text
games/conquest/
├── RULES.md                 # source of truth for rules and numbers (not edited by this plan)
├── rules/src/               # exists: types, map, income, validate, resolve, score, rng, index
│   ├── game.ts              # new: GameDefinition wrapper
│   ├── view.ts              # new: view type and view() (full state; no secrets in state)
│   ├── facts.ts             # new: badge facts + aggression matrix (needs per-match tallies in state)
│   ├── badges.ts            # new: BadgeRule[] (006)
│   └── schema.ts            # new: action schema (Orders) as Standard Schema
├── rules/test/              # exists: map, resolve, score, validate (+ properties via 002 kit)
├── bots/src/index.ts        # exists: personalities, planOrders, decideOrders, runBotMatch
├── bots/src/contract.ts     # new: bots record and stand-in for the GameEntry
├── bots/test/               # exists: bots, properties
└── ui/                      # new package, moved from apps/demo/src/game and parts of shell
    └── src/
        ├── Board.svelte, Sigil.svelte, geometry.ts, guilds.ts, planner.ts, playback.ts, describe.ts
        ├── OrderTray.svelte, BellTrack.svelte, Scoreboard.svelte, PlaybackBar.svelte,
        │   Recap.svelte, GlowChart.svelte, HelpDialog.svelte, EndScreen.svelte
        ├── keyboard.ts      # new: arrow-key navigation over links
        ├── labels.ts        # new: non-overlapping battle label placement
        └── index.ts         # GameUi export (contracts/ui-package.md)
apps/demo/                   # stays: single-player page, imports games/conquest/ui
├── src/session.svelte.ts    # local match loop (moved from src/game; not part of ui)
└── scripts/verify.ts        # full-match browser check (exists)
packages/games-registry/src/index.ts   # add ('conquest', rulesVersion) entries
tools/sim/
├── run.ts                   # exists: scenarios, sweep, metrics
└── conquest/                # new: 10k reports, aggression baseline for 007, golden replays
```

**Structure Decision**: The constitution's `games/<game>/{rules,bots,ui}` layout. `session.svelte.ts` stays in the demo because on the platform the match loop is the server's MatchCore (002/004), not the client's.

## Complexity Tracking

No violations. One open design point is recorded in research R4: the `aggression` fact needs per-match tallies, which adds a field to `MatchState`; it is additive and does not change any rule.
