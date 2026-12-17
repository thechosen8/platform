# Contract fit: Lanternreach on engine contract version 1

**Feature**: 002-engine-core, Story 5 (tasks T038 to T041) | **Date**: 2026-12-17

The Lanternreach rules core in `games/conquest/rules` was written before the contract. This note records what it took to run it through the contract unchanged: each adaptation the prototype wrapper makes, what the property kit and the simulator found, and each place where the contract did not fit, with the additive change that would close it. The lead decided on those changes in the review of PR #39 (T042); section 6 has each decision. Nothing here edits a rule, `RULES.md`, `DEFAULT_PARAMS` or a file of the core.

## 1. What was built

| Piece | Where |
|---|---|
| The wrapper, a `GameDefinition` with the id `conquest-prototype`, rules version 1 | `games/conquest/rules/src/game.ts` |
| Its testing hooks | `games/conquest/rules/src/testing.ts` |
| The three seat-filling bots as `BotDefinition`s, and the stand-in's name | `games/conquest/bots/src/seats.ts` |
| The registry entry `conquestPrototypeV1` and its line in the testing entry point | `packages/games-registry/src/index.ts`, `src/testing.ts` |
| `createMatch` in a file of its own, and the personality bots in one, both moved unchanged (review of PR #39) | `games/conquest/rules/src/create.ts`, `games/conquest/bots/src/personality.ts` |
| Wrapper equals core, for 20 map seeds and the same recorded orders, after every Tide | `games/conquest/rules/test/game.test.ts` |
| The property kit on the entry, two matches | `games/conquest/bots/test/kit.test.ts` |

The core's rules are unchanged. Two pieces moved byte for byte out of the two `index.ts` files into files of their own (3.5), which re-export them along with the new files, and each `package.json` the engine as a dependency (the bots also the kit, for their test).

## 2. The mapping, member by member

The wrapper follows the table in section 11 of the engine contract. Where it does something the table does not say, the row says so.

| Member | What the wrapper does | Adapted? |
|---|---|---|
| Types | state and view `MatchState`, action `Orders`, event `TideEvent`, options `{}`, facts none | Facts are left out, see 3.1 |
| `seats`, `teams` | `{ min: 8, max: 8 }`, `'ffa'` | As the table says. The core's `SEATS` is a constant; the host's `checkConfig` refuses any other table, so `setup` does not look at `seats` |
| `optionsSchema` | Accepts the empty object and nothing else | New: the core has no options. A key that names no variant is refused, not dropped |
| `actionSchema` | Written by hand; hands on the four members of `Orders` with whole numbers only | New, see 3.2 |
| `clockPresets` | `standard: { turnMs: 75000, firstTurnMs: 90000, bankMs: 0, incrementMs: 0 }`, from the core's `PLAN_MS` and `FIRST_PLAN_MS` | As the table says |
| `maxSteps` | `matchTides(DEFAULT_PARAMS)`, 16 | As the table says. The prototype plays the default parameters only |
| `setup` | `createMatch(input.publicRng.int(2 ** 32))` | As the table says. `secretRng`, `publicSeed`, `seats` and `options` are not used |
| `decision` | `null` when `isOver(state)`, otherwise all eight seats, `'all'`, revisable; a new object each call | As the table says |
| `view` | The state itself, the same object, for every viewer | As the table says |
| `validate` | `validateOrders(view, seat, action)`; `order` and `message` go into `detail` | As the table says |
| `defaultAction` | `null` | As the table says |
| `resolve` | The batch becomes the core's list by seat, a missing seat `null`; `resolveTide`; every event wrapped as `{ to: 'all', data }`; `rng` unused | As the table says |
| `outcome` | `ranking(state)` without its tiebreak values, and a reason | See 3.3 |
| `facts` | Not given | See 3.1 |
| Entry | bots `expander`, `balanced`, `cautious` calling `decideOrders(view, seat, name, rng)`; stand-in `balanced` | As the table says; labels and strengths in 3.4 |

## 3. Adaptations

### 3.1 No facts yet

Section 11 names the facts "as 008 defines them". They are 008's task T059 (`facts.ts`, with the tests of T061) and are not built here: the wrapper gives no `facts` member, which the contract allows, and its facts type is `never`. The state already carries what they need (`tally`, `bells`). No contract change.

### 3.2 An action schema, which the core never had

The core takes orders as they come: `normaliseOrders` fills in missing lists and `validateOrders` checks every field. The contract wants a schema in front of `validate` whose output is what is stored and resolved, and that output must be plain JSON. The wrapper's schema:

- takes a plain object; a missing or `null` list is the empty list and a missing rekindle is `null`, as in `normaliseOrders`;
- hands on a new value with the four members of `Orders` and, inside them, only the fields an order has; unknown keys are not handed on;
- requires every `shard`, `from`, `to` and `count` to be a whole number that JSON holds exactly, and turns `-0` into `0`;
- leaves every range to `validate`: a shard that does not exist or a count of 0 passes the schema and is refused by the core with its code and the failing order.

Consequence: three refusals of the core cannot be reached through the host any more, because the schema refuses first: `MALFORMED` (orders or an order that is no object), and `BAD_COUNT` and `UNKNOWN_SHARD` for a number that is not whole. Through the host these are `INVALID_ACTION` without a `detail` (gap 2 below). The core keeps them for callers that do not go through a schema (the demo, the balance simulator). No orders that the core accepts are refused by the schema; the test compares the schema's output with the orders of 20 recorded matches, and they are equal.

### 3.3 The outcome

`ranking(state)` gives competition ranking (1, 1, 3), which is the contract's rule, for every state. The wrapper keeps `seat` and `place` and drops `glow`, `finalBellGlow`, `shards` and `sparks`; they stay readable from the state. The reason is `'tides-complete'` for a finished match (008 data model) and `'unfinished'` for any other state, as the reference game does. The contract does not say what `reason` should be for a state that is not final (gap 4).

### 3.4 Bots

`decideOrders` already takes a view, a seat, a personality and a random source with `next` and `int`; the engine's `Rng` has both, so it is passed as it is. The core's own generator (`botRng`, seeded from the map seed) plays no part under the host, as fit point 4 of section 11 says. Each bot is one frozen `BotDefinition`: labels `Expander`, `Balanced`, `Cautious`; `strength` 3, 1 and 2, the order of their win rates in the tuning record of `RULES.md` (13.4%, 11.4%, 12.7%). They are tuned to be about even, so the number orders a lobby list and says little else. The advisory time budget is not used: one decision took 0.07 ms on average and 30 ms at worst over 7,680 decisions on Node, against a budget of 2 seconds. `turtle`, `strong` and `weak` are not registered (008 data model).

### 3.5 Two pure moves, so that no file imports the index that exports it

`createMatch` lived in the core's `index.ts`, and `decideOrders` with the personalities in the bots' `index.ts`. As first built, `game.ts` and `seats.ts` imported them from there while those index files exported `game.ts` and `seats.ts`: each pair imported each other. The review of PR #39 approved a pure move to end that. `createMatch` is now in `create.ts` and the personality bots (the weight sets, `planOrders`, `decideOrders` and their helpers) in `personality.ts`, each body byte for byte what the index held; both index files re-export the same names, so nothing that imports the packages changes. The 20-seed test passes and the balance simulator prints the same report for `--matches 200 --seed 1` before and after. One older pair is left as it was: the bots' `ladder.ts` and `index.ts` import each other, which predates this feature.

### 3.6 Names

The core exports its own `Seat`, `Placement` and `Rng`, which the engine also has. They do not collide in the wrapper, which imports the engine's by name. A file that imports both packages has to pick. For 008 to tidy when it finishes the definition; no contract change.

## 4. The fit points of section 11, checked

1. **`resolveTide` validates again and can throw.** Confirmed as harmless under the host: in 100 simulated matches on each runtime plus the kit's runs no step threw. It costs a second validation of every order per Tide.
2. **`MatchState.seed` is the map seed.** It is drawn from `publicRng`; the test holds that it equals `createRng(publicSeedOf(matchSeed)).int(2 ** 32)`, and the kit's public-seed property that the map does not change when the secret seed does (2,700 comparisons in 100 simulated matches).
3. **Shard positions from `Math.cos` and `Math.sin`.** Already closed in the core by 008's T087: `createMap` rounds them to four decimals. The hash files of Bun and Node are identical.
4. **The core's bot runner seeds bots from the state.** Unchanged and unused under the host (3.4).
5. **Same seed, same scores cannot hold.** The check that holds is built: the same map seed and the same recorded orders give the same state after every Tide, the same events, and the same ranking.

## 5. What the kit and the simulator found

`tools/sim/match.ts --game conquest-prototype --seats 8 --matches 100 --seed 1`, on Bun 1.4.5 and on Node 24.22.1, development machine, 2026-12-17:

- All ten properties pass in all 100 matches on both runtimes, on the first run; nothing in the wrapper had to be fixed for the kit. Finish rate 100%, 16 steps in every match, no bot answer refused, no stand-in used.
- The two hash files are identical (100 lines each).
- Counted: 2,700 public parts compared, 12,800 default actions asked, the three bots seated 261, 277 and 262 times. Hidden variants and hidden batches: 0, see below.
- Time, two runs on a machine shared with other work: 151 s and 80 s on Bun, 77 s and 82 s on Node. One match costs about 0.8 s, ten to twenty matches of the reference game (0.03 to 0.09 s each), nearly all of it in the kit's checks of a large state (below).

What the core was checked for and passed: no `undefined`, `NaN`, `-0` or non-plain value in any state, view, event or outcome (round trip); no result that depends on key order; no write to an argument, with every argument frozen deeply, by the rules or by the bots (the bots read a frozen view); the same match under another clock and another `Math.random`; `validateOrders` never throws on the kit's awkward and generated values. The new lint (T050) reports nothing in the core or in the engine.

What these runs do **not** show:

- **Non-interference checks nothing for this game.** It gives no `hiddenVariant` and no `hiddenBatch`, because the view is the whole state: there is no second state a viewer could not tell from the real one. The one hidden thing, the orders of the Tide being planned, never enters the state; that the host keeps them is tested on the host for every game. If 008 ever keeps something in the state that a seat must not see, `view` and both hooks have to change together, and the kit will only check what the hooks then offer.
- **`tally` is in every view.** It holds per-pair aggression counts for 007. Everything in it follows from events every viewer already got, so it gives nothing away, but whether players should be shown it is a product question for 008, not a contract one.
- **Parameters other than the defaults.** The prototype has no options. `RuleParams.tidesPerBell` and `bellWeights` are optional members; `createMatch(seed, { tidesPerBell: undefined })` would put a key holding `undefined` into the state, which rule 3 of section 3 forbids. It cannot happen through the prototype. If 008 exposes parameters as options, its options schema must leave such keys out.

Sizes, measured on one bot match (map seed 7): the first state is 7.0 kB of JSON, of which the map is 4.8 kB; the last state is 21.4 kB (the Bell history grows by a full score breakdown per seat per Bell); the events of a match are 150 kB, the largest step 13.6 kB. The view is the state, so every viewer is sent 7 to 21 kB after every Tide, the unchanging map included. Nothing breaks; it is a cost for 004 and 008 to know (gap 5).

## 6. Contract gaps and what was decided

Decided by the lead in the review of PR #39 (2026-12-17). Gaps 1 and 3 are closed in that PR (T042); the contract's text for them is the lead's.

| # | Gap | Decision |
|---|---|---|
| 1 | **Nothing in a `GameEntry` said that it must not be offered to players.** The prototype sits in `games` beside real games; `findGame` and `newestGame` return it like any other, and a shell that listed the registry would have offered it. | **Closed, additively.** `GameEntry` has an optional `audience?: 'players' \| 'tools'`, absent meaning players, so an entry written before behaves as before. A shell offers, matches and lists only entries for players; `checkConfig`, the host, the kit and the simulator ignore the member, so a tool can start a match of any entry. Both registered entries are `'tools'`: the prototype and the reference game. The registry exports `offeredGames()`, the entries a shell may offer, which is empty today. |
| 2 | **A refusal of the action schema reaches the client as `INVALID_ACTION` with nothing else.** A schema's issues carry a message and a path, and the host drops them. For this game that is every order that is not shaped right (3.2). A client that runs the rules loses nothing; one that cannot (spec FR-035) cannot point at the field. The additive change would be the schema's issues in the reply's existing optional `detail`. | **Not now.** Left for later, for 004; the lead lists it in section 13 of the contract. |
| 3 | **`hiddenVariant` was required of a game that hides nothing.** The prototype wrote a function that returned `null`. | **Closed, additively.** `GameTesting.hiddenVariant` is optional. The kit treats a missing hook exactly as one that answers `null` for every state and viewer, and the prototype gives none. A game that hides something and leaves the hook out is not checked, as with a hook that answers `null`: the kit's report counts the variants compared, and a game's suite asserts the count. |
| 4 | **The contract did not say what `Outcome.reason` is for a state that is not final.** `outcome` must work on every state (section 8); the reference game answers `'unfinished'` and the wrapper follows it. | **Wording only,** the lead's, in section 8 of the contract. No type changes. |
| 5 | **A view cannot say which part of it never changes.** This game sends its 4.8 kB map in every view after every Tide. A later optional member (a view of the static part, sent once) could be added without touching existing games. | **Not now.** Left for later, for 004 to measure; the lead lists it in section 13 of the contract. |

No gap was found in: the decision shape (one simultaneous, revisable decision per Tide fits as it is), the random sources (a public map seed and no other draw), passing (a missing seat is no orders), `validate` on the seat's own view, `defaultAction`, `maxSteps`, the clock (`firstTurnMs`), the outcome's ranking rule, the bot signature, the registry key, or the testing hooks for tables and public parts. No rule of the game had to change. In `packages/engine` only the two optional members of gaps 1 and 3 were added to `contract.ts`.

## 7. A prototype in the registry

- It is there for the tools: the simulator in CI and nightly, and the kit. `tools/sim/match.ts --game all` plays it.
- Its entry says `audience: 'tools'`, and so does the reference game's. A shell takes the games it offers, matches and lists from the registry's `offeredGames()`, which leaves both out; today it is empty. No shell reads the registry yet (the server and the web app do not import it).
- `findGame` and `newestGame` still return an entry for tools: a stored match is loaded by its game and version whoever it was for, and the tools look games up the same way. Offering is the one thing the member decides.
- Its id is `conquest-prototype`, not `conquest`: the finished game is registered by 008 as `('conquest', 1)`, for players, so no stored match of the finished game can ever name the prototype's rules, and the prototype's entry can be removed when 008's lands. An id is never reused (section 2), so `conquest-prototype` is spent.
- Its rules version 1 is not a published version in the sense of section 9: the core is still a draft under 008 and may change, and the prototype keeps no golden replays for that reason.
- The nightly workflow names each game it simulates; a test (`tools/sim/test/nightly.test.ts`) fails when a registered game has no simulate step there or is missing from the comparison of the two runtimes.
