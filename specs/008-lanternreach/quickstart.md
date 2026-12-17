# Quickstart: Validating Lanternreach

Run guide for M7. Steps 1-3 work today with Node 24 and npm (Bun is not installed yet); later steps need the platform (001-007). Keep to two heavy jobs at once; the 10,000-match runs are heavy, so run one at a time and nothing else heavy alongside. Delete `apps/demo/.shots/` and simulator output after each check.

## 1. Rules and bots tests (works now)

```bash
npm test                       # node --test, concurrency 2: rules (39) and bots (13, including the ladder bots) tests, RULES.md draft 3
npm run typecheck
```

After the move to the platform tooling (task T005): `bun run test --filter conquest -- --maxWorkers=2`, plus the shared property kit at 10,000 matches (SC-004) on Bun and on Node.

## 2. Simulator and balance report (works now)

```bash
node tools/sim/run.ts --matches 1000 --seed 1          # quick report under DEFAULT_PARAMS (draft 3): seat win rates, comebacks, Bell 2 and Bell 4 correlation, last-Tide lead change, sparks at 0/cap per Bell, spark flow incl. Toll, turtle, handicap
node tools/sim/run.ts --matches 1000 --seed 1 --strong-matches 1000   # adds one strong among 7 standard and one weak among 7 standard
node tools/sim/run.ts --matches 1000 --seed 1 --ladder                # 4 strong vs 4 standard and 4 standard vs 4 weak
node tools/sim/run.ts --sweep --matches 500 --seed 1 --grid "catchUpIncome=0,1;finalBellMultiplier=1,2"   # example sweep over the rule options (casual-mode question)
```

Both tuning passes are recorded in RULES.md ("Tuning record"); compare a fresh run with it before changing anything.

For acceptance (SC-002): the configuration to be published at 10,000 or more matches (`--matches 10000`, run alone), report saved under `tools/sim/conquest/reports/`. Run the strong and weak scenarios at 10,000 matches as well (`--strong-matches 10000`). Expected: every target of spec FR-027 met (seat win rates within 12.5% ± 1.5, brace-only bot under 5%, strong bot's win rate and average place, weak bot's average place, Bell 2 and Bell 4 rank correlation, last-Tide lead changes, comebacks from the bottom half, Glow ratio, captures per Tide, shards at 0 and at the cap at every Bell). The handicap run is still reported but no longer has a target. The cap share at every Bell and the shared-places rate need the metric additions of task T041.

## 3. Demo full-match browser check (works now)

```bash
npm run demo:build
npm run demo:verify            # plays a full match in headless Edge, desktop and phone; fails on console errors
```

Expected: `PASSED`. Must still pass after the board moves to `games/conquest/ui` (task T023).

## 4. Accessibility checks (after Phase 4 of tasks.md)

- Tap targets: the measurement script reports every shard and control ≥ 44 × 44 px at 360 px width, no overlaps (SC-005).
- Keyboard: a Playwright run plays a full match with keyboard only; the map is one tab stop; worst-case arrow presses between two shards ≤ 12 (SC-006).
- Reduced motion: a Playwright run with `reducedMotion: 'reduce'` finds no running CSS animations during playback; screenshots of each step are reviewed.
- Rules on screen: after a Bell the Toll step and the Tide summary list the tolled shards and those left Dim; Dim shards carry the "scores nothing" mark; in the base game no Tailwind line and no Bell weight appear, and with those options switched on in a test match both appear.
- Layout: at tablet and desktop sizes the map fills its area and shards are further apart than at phone size, with resolution effects not covering shards; phone portrait matches the previous layout (FR-018b).
- Rule numbers: the board rendered with non-default parameters shows the match's numbers everywhere (FR-018c).

A second interface round on these points is in progress on 2026-12-17; run this step on its result.

## 5. On the platform (after 002-007)

1. Private room with 3 browsers and 5 bots plays to the end; one tab closed and reopened mid-Tide; server restarted mid-match. Expected: the match resumes, ends, settles once.
2. The replay of that match reaches the stored places (SC-009).
3. Non-interference: the property kit's view test passes for `conquest`.
4. Badges: scripted matches award `conquest:full-heartring`, `conquest:relit`, `conquest:reachholder` once each; backfill equals live (006).
5. `aggression` facts stored for every finished match; 007's honest-bot baseline generated from simulation.
6. All humans leave a running rated match (scripted): the match ends at once, the humans are placed by leave order (later leavers above earlier ones), it stays rated and each human has one rating change.
7. Engine diff review: `git log -p packages/engine` since the start of this feature shows only additions (SC-001).

## 6. Originality and beta

- Run the originality checklist (`games/conquest/ORIGINALITY.md`): text search of strings and metadata against the blocklist, map comparison, asset provenance (SC-010).
- At first publication on the platform, before players play there: the current RULES.md draft is frozen as rules version 1 (task T074).
- Closed beta: invite the testers, run for the agreed period, record matches with ≥ 3 humans and the findings with decisions (SC-003).
- Before public launch: trademark search report for the game name and CHOSEN8 recorded.
