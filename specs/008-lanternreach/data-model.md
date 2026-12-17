# Data Model: Lanternreach, the First Game

The game stores nothing itself; the platform stores matches, steps, facts and replays (004/005). This document defines the game's data as the platform sees it. Types exist in `games/conquest/rules/src/types.ts` unless marked **new**. Every numeric limit below is defined in `games/conquest/RULES.md` (draft 3 at the time of writing) and mirrored by the constants and `DEFAULT_PARAMS` in `types.ts`; this document names the constant or parameter instead of the value.

## MatchState (exists, one addition)

| Field | Type | Rules |
|---|---|---|
| seed | uint32 | map seed; on the platform drawn in `setup` from the engine's public random source (`publicRng`); public (research R1) |
| tide | int | Tides resolved so far, `0..matchTides(params)` (equal to `TIDES` unless the `tidesPerBell` option is set) |
| map | MapDef | static, from `createMap(seed)`; `SHARD_COUNT` shards with symmetric links, rotationally symmetric per RULES.md |
| shards | ShardState[] | indexed by shard id; `owner` seat or null; `sparks` in `0..SPARK_CAP` between Tides; an owned shard with 0 sparks is Dim, with 1 or more Lit |
| glow | int[] | banked Glow per seat, never decreases |
| bells | BellRecord[] | one per Bell rung, with per-seat breakdown (`BellScore`, below) |
| params | RuleParams | the tuning numbers of the match, copied from the rules version's `DEFAULT_PARAMS` (below) |
| tally | **new** Tally | per-match counters for facts (below); read by no rule |

State is plain JSON; `structuredClone` and JSON round-trip are lossless (tested).

## RuleParams (exists; values only from RULES.md)

| Parameter | Draft 3 meaning |
|---|---|
| `baseIncome`, `incomeDivisor`, `reachIncomeBonus`, `heartringIncomeBonus` | the income formula of RULES.md; `baseIncome` is also the Adrift allowance |
| `catchUpIncome` | the Tailwind (code name "catch-up income"); a rule option, 0 (off) in draft 3 |
| `braceCost` | Brace cost |
| `shardGlow`, `heartringGlowBonus`, `reachGlowBonus` | Bell scoring |
| `finalBellMultiplier` | weight of the final Bell; a rule option, 1 (every Bell counts the same) in draft 3 |
| `tidesPerBell?` | optional rule option, absent in draft 3: Tides between Bells; sets the match length through `matchTides(params)` |
| `bellWeights?` | optional rule option, absent in draft 3: a weight per Bell, overriding `finalBellMultiplier`; read through `bellMultiplier(params, bell)` |
| `unlit` | how Dim shards are treated; the current value is `'glow'` (no Glow, still counts toward income). The other values are simulator levers only |
| `bellTollFrom`, `bellTollAmount` | the Toll: which owned shards pay after a Bell scores and how much; the current values make every lit owned shard pay |
| `havenStartSparks`, `neutralReachSparks`, `neutralHeartringSparks` | starting position |

Validation rule: a published rules version accepts no `params` from players or options; `createMatch` receives exactly that version's `DEFAULT_PARAMS`. Lever values other than the defaults exist only in `tools/sim`. The board reads every rule number and option it shows from `params` through the rules package's helpers, never from constants or fixed text (spec FR-018c).

## BellScore (exists; per seat per Bell)

`shards`, `heartring` (owned, lit and Dim), `scoringShards`, `scoringHeartring` (lit only), `dimShards`, `completeReaches` (complete and fully lit), `unlitReaches` (complete but denied the bonus by a Dim shard), `shardGlow`, `heartringGlow`, `reachGlow`, `subtotal`, `multiplier`, `glow`, `total`. The interface uses `dimShards` and `unlitReaches` to explain lost Glow.

## Income (exists, derived)

`incomeBreakdownOf(state, seat)` gives each part of a seat's income, including the Tailwind part (always 0 while `catchUpIncome` is 0, as in draft 3); `isBehind(state, seat)` says whether the seat would qualify for the Tailwind as RULES.md describes the option. The interface shows these values, shows the Tailwind line only when the option is on, and never recomputes them.

## Tally (**new**, additive)

| Field | Type | Meaning |
|---|---|---|
| maxHeartring | int[] per seat | most Heartring shards that scored (lit) at any Bell, from `BellScore.scoringHeartring` |
| wentAdrift | boolean[] per seat | the guild was Adrift at least once |
| reentered | boolean[] per seat | it owned a shard again after being Adrift |
| captures | int[] per seat | shards taken from neutral or other guilds |
| aggression | int[seat][seat] | `aggression[a][b]`: sparks that seat a drifted into shards owned by seat b at departure time, plus sparks of b's forces destroyed by a's forces in clashes and battles |
| battlesWon | int[seat][seat] | battles a won where b was the defender or a runner-up |

Updated only inside `resolveTide` from values it already computes. The Toll is not aggression and does not count.

## Orders (exists; the action type)

`{ kindles: {shard, count}[], drifts: {from, to, count}[], braces: {shard}[], rekindle: {shard} | null }`. Validation (`validateOrders`) returns one of the stable `OrderErrorCode` values; limits (orders per Tide, cap, budget (including the Tailwind when that option is on), links, braced origins, Rekindle targets) are those of RULES.md. Action schema: **new** `schema.ts` describing the same shape as a Standard Schema for the engine's edge validation (002).

## View (**new** name for an existing shape)

`LanternreachView = MatchState`. The same view for every seat and for spectators (spectator delay is applied by the host, 004). Contains no secret: unrevealed orders are not in state; the engine's seed is never in state.

## Events (exists)

`TideEvent` union: `tideStart` (with each seat's income), `kindle`, `brace`, `depart`, `clash`, `rekindle`, `arrive`, `battle`, `scatter`, `adrift`, `reenter`, `bell`, `matchEnd`, emitted in resolution order. `BellEvent` carries the scores and `toll: BellTollEntry[]`, one entry per tolled shard with sparks before, sparks lost, sparks after and `dimmed`; the Toll is applied after the Bell has scored. All events go to every viewer (`to: 'all'`) because they describe resolved, public results.

## Outcome (exists as `Placement[]`)

`ranking(state)` → per seat `{ seat, place, glow, finalBellGlow, shards, sparks }`, ties sharing a place. Mapped to the engine's `Outcome { placements: {seat, place}[], reason: 'tides-complete' }`. A match that ends because no human controls any seat is not ranked by the game; the host places the humans by leave order (research R10).

## Facts (**new**, `LanternreachFacts` per seat)

| Field | Source | Used by |
|---|---|---|
| maxHeartringAtBell | `tally.maxHeartring[seat]` | badge `conquest:full-heartring` |
| cameBackFromAdrift | `tally.wentAdrift && tally.reentered` and final place in top half | badge `conquest:relit` |
| completeReachAtFinalBell | final Bell's `BellScore.completeReaches.length > 0` (complete and fully lit) | badge `conquest:reachholder` |
| captures | `tally.captures[seat]` | stats |
| glow, finalBellGlow | `ranking` | stats |
| aggression | row `tally.aggression[seat]` (towards every other seat) | 007 pair statistics |

Badge rules award only for matches played to the end: end reason `complete` (006 `match.settled.endReason`, the host's end kind), which for Lanternreach always comes with the game's reason `tides-complete`. Matches ended by the cap or because every human left (`cap`, `all-left`) earn no game badge.

## DecisionAgreement (**new**, `games/conquest/bots/src/agreement.ts`; for 007's automated-play signal)

Input: the player's view at the decision, the seat, the orders the player submitted, and an RNG the platform derives from (match, step, seat). Output `{ agreement: 0..1, size: int }`.

- Reference orders: `decideBotOrders(view, seat, 'strong', rng)` (that is, `strongOrders` from `ladder.ts` with default `StrongOptions`): the strong ladder bot, which is not a seat-filling bot (spec FR-023). The reference is versioned with the agreement's `algoVersion`; changing the strong bot or its options changes the version.
- Agreement: the mean of three overlaps between player orders P and reference orders R: Kindle distribution (shared sparks per shard divided by total sparks kindled, 1 if both kindle nothing), Drift set (Jaccard index over origin-destination pairs, weighted by count), Brace set (Jaccard index); Rekindle counts as one Drift. Empty orders on both sides agree fully.
- Size: owned shards plus orders given.
- Rules: pure and deterministic; reads only the view; never called during a match (007 R10).

## Game badges (**new**, `badges.ts`; names are proposals in the game's glossary)

| Id | Name | Condition | Rated only |
|---|---|---|---|
| `conquest:full-heartring` | Ringkeeper | Every Heartring shard owned and lit when a Bell scores | yes |
| `conquest:relit` | Relit | Go Adrift, re-enter, and finish in the top half | yes |
| `conquest:reachholder` | Reachholder | A complete, fully lit Reach at the final Bell | yes |

## Bot personality (exists)

Two kinds (spec FR-023), both behind `BotKind = Personality | PersonalityName | 'strong' | 'weak'` and `decideBotOrders(state, seat, kind, rng)`:

- **Seat-filling personalities**: `Personality` weight sets `expander`, `balanced`, `cautious` (`MIXED_PERSONALITIES`), decided by `decideOrders`. Registered as `bots: { expander, balanced, cautious }` with labels and relative strengths measured in simulation; the stand-in is `balanced`. Under draft 3 their strengths are far apart (RULES.md open question; task T077).
- **Ladder bots** (`ladder.ts`): `strong` (`strongOrders`, looks one Tide ahead using `evaluateState`; options `StrongOptions`) and `weak` (`weakOrders`). Measurement and reference tools only: the balance report's ladder runs and the reference of DecisionAgreement. Not registered as seat fillers. Assumption: this holds unless the owner later offers difficulty levels.
- `turtle` (brace-only): simulation only.

## Rules version (**new** registry data)

`{ gameId: 'conquest', rulesVersion: n, module }`: the frozen rules module with its `DEFAULT_PARAMS`, bots and badges. RULES.md drafts are not versions. The draft current when the game is first published on the platform (draft 3 today) becomes rules version 1 at that moment, before the first match played by players there and so before the closed beta, because every such match must replay (test matches before it are discarded); each later change is a new version.

## Balance report (**new**, files under `tools/sim/conquest/reports/`; summaries go into RULES.md's tuning record)

`{ rulesVersion | params, seed, matches, scenario, metrics: { seatWinRate[], personalityWinRate{}, turtleWinRate, strongOneWinRate, strongOneAveragePlace, weakOneAveragePlace, ladder4v4AveragePlaces, bottomHalfAtBell4ToTopHalf, lastAtBell4ToTopFour, glowRatio1stTo8th, capturesPerTide, zeroShareMaxOverBells, capShareMaxOverBells, rankCorrelationBell2, rankCorrelationBell4, handicapAveragePlace, rule8PerMatch, adriftRate, reenterRate, leadChangeLastTide, stuckGuildTides, sparkFlow { income, kindled, combat, scatter, toll, endOnMap }, lostIncomeLate, sharedPlacesRate } }`. All exist in `tools/sim/run.ts` (the strong and weak runs via `--strong-matches`, the 4-against-4 ladder via `--ladder`) except `capShareMaxOverBells` (today reported at Bells 4 and 8 only), `sharedPlacesRate` and `personalityWinRate` (win rate and average place per seat-filling personality; today only per bot kind). `leadChangeLastTide` today compares the leader after the second-to-last Bell with the winners, which matches the last Tide only while `tidesPerBell` is absent. The targets for these metrics are spec FR-027.
