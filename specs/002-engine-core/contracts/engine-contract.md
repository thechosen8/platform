# Contract: Game Definition (engine contract)

**Feature**: 002-engine-core | **Version**: 1 | **Date**: 2026-12-17

**Status: version 1, published by the lead on 2026-12-17.** It replaces draft v0. Games and platform features build against it; later changes are additive (constitution III). The six owner questions on leaving, cancelling, reclaiming and timeouts (issue #7) were decided by Mihailo on 2026-12-18, each as written here. What changed from v0, and why, is listed in [section 12](#12-what-changed-from-draft-v0).

The types live in `packages/engine/src/contract.ts`. The engine package has no third-party dependencies. The match host that calls these functions is specified in [match-state-machine.md](./match-state-machine.md).

## 1. Words

| Word | Meaning |
|---|---|
| Seat | A place at the table, numbered from 0 without gaps. A match has 2 to 8. |
| State | The full game state of one match. Plain JSON. It may hold secrets and never leaves the server while the match runs. |
| View | What one viewer may see of a state. The only form in which game state reaches a player, a spectator or a bot. |
| Viewer | A seat, `'spectator'`, or `'omniscient'` (everything; only after the match has ended). |
| Decision | The question the game asks next: which seats may act, and how the answers are collected. |
| Step | One resolution: the host hands the game a batch of actions and gets a new state. Steps are numbered 1, 2, 3 and so on. |
| Batch | The actions resolved in one step, at most one per seat, sorted by seat. |
| Match seed | 256 secret random bits per match. Only the host holds it. A game never receives it. |
| Public seed | A value derived one-way from the match seed. Safe to show. |

## 2. The types

```ts
// packages/engine/src/contract.ts (version 1)

export type Seat = number;                                // 0..7, dense from 0
export type Viewer = Seat | 'spectator' | 'omniscient';   // 'omniscient' only after the match has ended

/** Deterministic random source. The engine builds it; a game never constructs one. */
export interface Rng {
  next(): number;                        // float in [0, 1) with 32 random bits
  int(n: number): number;                // uniform integer in [0, n), 1 <= n <= 2**32
  shuffle<T>(items: readonly T[]): T[];  // a new array; the input is not changed
}

/** The six types a game chooses. All are plain JSON (section 3). */
export interface GameTypes {
  state: unknown;    // full state, may hold secrets
  action: unknown;   // what one seat submits for one decision
  view: unknown;     // what one viewer sees
  event: unknown;    // one thing that happened in a step, for drawing and animating
  options: unknown;  // variant choices made in the lobby
  facts: unknown;    // per-seat end-of-match facts for badges and statistics
}

export interface SeatSetup { seat: Seat; team: number | null }   // team is null in free-for-all

export interface SetupInput<O> {
  seats: readonly SeatSetup[];
  options: O;            // already checked by optionsSchema
  publicSeed: string;    // 64 hex characters; may be kept in state and shown
  publicRng: Rng;        // for content every viewer sees from the first view on
  secretRng: Rng;        // for everything hidden, even if it is revealed later
}

export interface Decision {
  seats: Seat[];                // who may act: non-empty, ascending, no repeats
  resolveWhen: 'all' | 'any';   // 'all': wait for every listed seat. 'any': the first valid action resolves alone
  revisable: boolean;           // 'all' only: a seat may replace its submission until the step resolves
  turnMs?: number;              // time for this decision instead of the clock's turn time
}

export interface Move<A> { seat: Seat; action: A }

export interface GameEvent<E> { to: 'all' | Seat[]; data: E }

export type Verdict = { ok: true } | { ok: false; code: string; detail?: unknown };

export interface Placement { seat: Seat; place: number }
export interface Outcome { placements: Placement[]; reason: string }

export interface ClockSpec {
  turnMs: number;          // time per decision
  bankMs: number;          // per-seat reserve for the whole match, used after turn time runs out
  incrementMs: number;     // added to a seat's bank after each decision it answered itself
  firstTurnMs?: number;    // turn time for a seat's first decision, when longer than turnMs
  matchCapMs?: number;     // the match is stopped and ranked this long after its first decision opened
}

export interface GameDefinition<G extends GameTypes> {
  // Identity
  readonly id: string;                 // lower-case, stable, never reused
  readonly rulesVersion: number;       // integer >= 1; a published version is frozen (section 9)

  // Shape of a match
  readonly seats: { min: number; max: number };   // within 2..8
  readonly teams: 'ffa' | 'teams' | 'both';
  readonly optionsSchema: StandardSchemaV1<unknown, G['options']>;
  readonly actionSchema: StandardSchemaV1<unknown, G['action']>;
  readonly clockPresets: Readonly<Record<string, ClockSpec>>;   // at least one
  maxSteps(setup: { seats: readonly SeatSetup[]; options: G['options'] }): number;

  // Rules. All pure; none may change its arguments.
  setup(input: SetupInput<G['options']>): G['state'];
  decision(state: G['state']): Decision | null;              // null: the match is over
  view(state: G['state'], viewer: Viewer): G['view'];
  validate(view: G['view'], seat: Seat, action: G['action']): Verdict;
  defaultAction(view: G['view'], seat: Seat): G['action'] | null;   // null: the seat passes
  resolve(state: G['state'], batch: readonly Move<G['action']>[], rng: Rng):
    { state: G['state']; events: GameEvent<G['event']>[] };
  outcome(state: G['state']): Outcome;                       // the ranking if the match stopped at this state
  facts?(state: G['state'], outcome: Outcome): G['facts'][]; // one entry per seat, indexed by seat
}

/** A bot. Lives in the game's bots package, which imports the rules; the rules never import bots. */
export interface BotDefinition<G extends GameTypes> {
  readonly label: string;       // shown in the lobby
  readonly strength: number;    // integer, higher is stronger; only for ordering in the lobby
  decide(view: G['view'], seat: Seat, rng: Rng, budgetMs: number): G['action'] | null;   // null: pass
}

/** What the registry holds for one (id, rulesVersion). */
export interface GameEntry<G extends GameTypes> {
  readonly definition: GameDefinition<G>;
  readonly bots: Readonly<Record<string, BotDefinition<G>>>;   // at least one
  readonly standInBot: string;   // key of `bots`: plays for an absent player and takes over a seat that was left
  // Who the entry is for. Absent means `'players'`. An entry for `'tools'` (a prototype, a reference
  // game) is registered for the simulator and the property kit: a shell offers, matches and lists
  // only entries for players. `checkConfig`, the host, the kit and the simulator ignore the member,
  // so a tool can start a match of any entry.
  readonly audience?: 'players' | 'tools';
}

/** Hooks for the property kit. Exported from the rules package next to the definition; never registered. */
export interface GameTesting<G extends GameTypes> {
  // A different state that `viewer` must not be able to tell from `state`, or null when the state
  // hides nothing from that viewer. `throughNextStep` says whether the difference also stays hidden
  // from that viewer in everything the next step sends it. A game whose state hides nothing from
  // anyone (every view is the whole state) leaves the hook out; that is the same as answering null
  // for every state and viewer.
  hiddenVariant?(state: G['state'], viewer: Seat | 'spectator', rng: Rng):
    { state: G['state']; throughNextStep: boolean } | null;
  // The parts of a view that setup generated from public randomness.
  publicParts?(view: G['view']): unknown;
  // Another batch for the step about to resolve that `viewer` must not be able to tell from `batch`:
  // the same seats in the same order, every action legal, at least one action different. null when
  // that viewer may tell every other batch apart. For a game whose actions stay hidden after they
  // resolve (a bid laid face down); a game whose steps reveal their actions leaves it out.
  hiddenBatch?(state: G['state'], viewer: Seat | 'spectator', batch: readonly Move<G['action']>[], rng: Rng):
    readonly Move<G['action']>[] | null;
  // The tables the kit and the simulator play when they are given none.
  tables?: readonly TestTable<G['options']>[];
}

/** A table for a tool to play: the game's options and each seat's team, by seat (null without teams). */
export interface TestTable<O> {
  label: string;
  options: O;
  teams: readonly (number | null)[];   // its length is the number of seats
}

/** Everything that defines a match before its first step. Stored once; server-only until the match ends. */
export interface MatchConfig<O = unknown> {
  v: 1;                          // engine protocol version (section 9)
  gameId: string;
  rulesVersion: number;
  seats: { seat: Seat; team: number | null;
           occupant: { kind: 'human' } | { kind: 'bot'; bot: string } }[];
  options: O;                    // the output of optionsSchema, stored as parsed
  clock: ClockSpec;              // a preset copied in full
  seed: string;                  // match seed, 64 lower-case hex characters; secret until the match ends
  standInBot: string;            // copied from the GameEntry
  settings: HostSettings;        // host configuration, see match-state-machine.md
}

// Engine functions a game, a shell or a tool may call. All pure.
export function createRng(seed: string): Rng;
export function deriveSeed(seed: string, domain: number, a?: number, b?: number): string;
export function publicSeedOf(matchSeed: string): string;
export function checkConfig<G extends GameTypes>(entry: GameEntry<G>, config: MatchConfig): Verdict;
export function checkOutcome(outcome: Outcome, seats: readonly SeatSetup[]): Verdict;
export function finalPlacements(                    // host contract, section 9, rules 2 to 5
  outcome: Outcome, seats: MatchConfig['seats'], leaves: readonly { seat: Seat; step: number }[],
): Outcome;
export function initialState<G extends GameTypes>(def: GameDefinition<G>, config: MatchConfig<G['options']>): G['state'];
export function applyStep<G extends GameTypes>(
  def: GameDefinition<G>, config: MatchConfig<G['options']>, state: G['state'],
  step: { step: number; batch: readonly Move<G['action']>[] },
): { state: G['state']; events: GameEvent<G['event']>[] };
```

`StandardSchemaV1` is the small Standard Schema interface, copied as types into `packages/engine/src/standard-schema.ts` so the engine keeps zero dependencies. A Zod schema satisfies it as it is, which suits platform packages. A game's rules package may import only the engine (constitution III), so a game writes its two schemas by hand as small objects with a `validate` function; the property kit fuzzes them like `validate`. The engine calls a schema's `validate` and requires a synchronous result; a schema that returns a promise counts as a failed check.

One type parameter, a bag of six named types, replaces v0's five positional ones. A game writes `GameDefinition<{ state: MatchState; action: Orders; ... }>`, and a seventh type can be added later without reordering anything.

## 3. Rules for every game

These hold for every function in the definition. The property kit checks the ones marked (kit).

1. **Pure.** No clock, no `Math.random`, no I/O, no globals, no module-level variables that change. The only randomness is the `Rng` passed in (kit: determinism).
2. **Arguments are read-only.** A function returns new values and never changes what it was given. The kit freezes every argument deeply, so a write throws (kit).
3. **Plain JSON everywhere.** State, actions, views, events, options and facts hold only `null`, booleans, finite numbers, strings, arrays and plain objects. No `undefined` anywhere (not inside an array and not as the value of a key: leave the key out), no `NaN`, no `Infinity`, no `-0`, no `Date`, `Map`, `Set` or class instances, and integers stay within ±2^53 (kit: round trip).
4. **No meaning in key order.** A store may return an object's keys in another order. Where order matters, use an array. The kit's round trip reorders keys before it continues a match (kit).
5. **Numbers that agree on every runtime.** Use integers where possible. `+ - * /`, `Math.floor`, `ceil`, `round`, `trunc`, `abs`, `min`, `max`, `sqrt` and `imul` give the same result everywhere. `Math.sin`, `cos`, `tan`, `exp`, `log`, `pow` with a fractional exponent and the like may differ in the last digit between runtimes, so their results must not enter state, views or events unless snapped to a fixed grid first (for example `Math.round(x * 1e4) / 1e4`). The simulator's hash comparison between Bun and Node is the judge.
6. **Total where players can reach it.** `validate` never throws and always returns a `Verdict`, whatever it is given (kit: fuzzing). `defaultAction`, `view`, `decision` and `outcome` never throw on a state the game itself produced.
7. **Every match ends.** `decision` returns `null` after at most `maxSteps(setup)` steps (kit: termination).

What the host promises a game in return:

- `setup` is called once per match. `decision(state)` is asked after `setup` and after every `resolve`.
- `validate` is only called for a seat listed in the open decision, with that seat's view of the current state and an action that already passed `actionSchema`. The value passed on, stored and resolved is the schema's output.
- `resolve` gets a batch that holds only seats of the open decision, each at most once, in ascending seat order. Every action in it passed `validate` against the view of exactly this state. The state never changes between a submission and its resolution.
- With `'all'`, a listed seat that is missing from the batch passed. With `'any'`, the batch holds one move, or none when the time ran out.

`resolve` must accept every such batch without throwing, also when the actions conflict (two seats bidding the same value, two forces entering one space). Conflicts are game rules, not errors.

## 4. Decisions: one shape for every turn style

`decision(state)` is the only thing that drives the flow of a match. The game keeps in its state whatever it needs to know which decision comes next.

| Turn style | `decision(state)` returns | What the host does |
|---|---|---|
| One seat at a time | `{ seats: [current], resolveWhen: 'all', revisable: false }` | Waits for that seat, then resolves a batch of one. |
| Everyone at once, hidden | `{ seats: [every seat], resolveWhen: 'all', revisable: true }` | Holds each submission unseen, tells the table only who has submitted, and resolves a batch of up to 8 when every seat has answered or run out of time. |
| A short window in which any of several seats may act first | `{ seats: [eligible seats], resolveWhen: 'any', revisable: false, turnMs: 3000 }` | Resolves the first valid action alone. Later ones are answered `STALE_STEP`. If nobody acts, resolves an empty batch when the window closes. |
| A turn that others may answer | The turn as a decision of one seat, then a window as the next decision | Nothing special: the game's state says which of the two is open. |

Rules:

- **A decision is public.** It is sent to every viewer, so it must depend only on what everyone may know. The kit compares it across hidden variants like a view.
- **`'all'` puts seats on the clock.** A seat that runs out of time is answered by the stand-in bot in that same decision, and a missed decision is counted (see the host contract).
- **`'any'` puts nobody on the clock.** Not acting in a window is never a missed decision, costs no bank time and uses no default action.
- **`revisable`** matters only with `'all'` and more than one seat. Without it a seat's first accepted submission is final.
- **The batch order is fixed.** The host sorts by seat, so the order in which simultaneous submissions arrive can never change a result. In a window, which action arrived first is recorded in the stored step, so a replay repeats it exactly. Determinism is over the stored steps, not over network timing.

Left out on purpose: a decision in which one seat is on the clock while others may interrupt at the same moment. It can be added later as an optional field of `Decision` without touching existing games; no planned game needs it.

## 5. Randomness and the seed

**How a game gets randomness.** The host creates the match seed (the shell supplies 32 bytes from a cryptographic source) and keeps it in `MatchConfig`. A game never receives the seed, only `Rng` objects and the public seed:

| Function | Gets | Built by the host as |
|---|---|---|
| `setup` | `secretRng` | `createRng(deriveSeed(seed, 2))` |
| `setup` | `publicSeed`, `publicRng` | `publicSeedOf(seed)` = `deriveSeed(seed, 1)`, and `createRng(publicSeed)` |
| `resolve` for step `n` | `rng` | `createRng(deriveSeed(seed, 3, n))` |
| a bot deciding for `seat` in the decision after step `n` | `rng` | `createRng(deriveSeed(seed, 4, n, seat))` |

Because every step has its own stream, resuming from a snapshot draws the same values as playing straight through (spec FR-004), and a game that draws a different number of values in one step cannot shift the next.

**Which source for what.**

- `publicRng` is for content that every viewer sees from the first view on: a map, a starting layout, who goes first. Anyone who knows the public seed can reproduce it, so never use it for something that should surprise anyone later.
- `secretRng` and the step `rng` are for everything else: shuffled decks, hidden assignments, dice rolled during a step. A value drawn from them may be shown once the rules reveal it. Showing drawn values is safe; see below.
- A game must not build public setup content from `secretRng`. The kit checks this for games that export `publicParts`: with the public seed fixed and the match seed varied, the public parts are identical (spec FR-005a).

This narrows the wording of spec FR-005a, which reads as if all public randomness had to come from the public seed. A die rolled in step 9 is public the moment it lands, but it must not be predictable in step 1, so it comes from the step's secret stream.

**The generator (frozen).** These definitions are part of engine protocol version 1 and never change, because every stored match depends on them.

- A seed is 32 bytes written as 64 lower-case hex characters.
- `deriveSeed(seed, domain, a = 0, b = 0)`: one ChaCha20 block (RFC 8439: 20 rounds, 32-bit block counter, 96-bit nonce) with the seed as key, block counter 0 and the nonce made of `domain`, `a`, `b` as three little-endian 32-bit words. The result is the first 32 bytes of that block. It is one-way: the derived seed tells nothing about the seed it came from or about any other derived seed.
- Domains: 1 public seed, 2 setup, 3 step (`a` = step number), 4 bot (`a` = number of resolved steps, `b` = seat). 5 to 99 are reserved for the engine, 100 and above for tools (the simulator derives match `i` of a run as `deriveSeed(runSeed, 100, i)`). Domain 0 is never used: `deriveSeed` refuses it, because with `a` and `b` at 0 it would return the first words of `createRng(seed)`.
- `createRng(seed)`: the ChaCha20 keystream with the seed as key and a zero nonce, block counter 0, 1, 2 and so on, read as little-endian 32-bit words in order.
- `next()` is one word divided by 2^32. `int(n)` draws words until one is below `2^32 − (2^32 mod n)` and returns it modulo `n`, so it has no bias. `shuffle` copies the array and, for `i` from the last index down to 1, swaps element `i` with element `int(i + 1)`.
- Arguments outside these definitions throw and never give a value: a seed in any other form (upper case included) is a `TypeError`; a `domain` outside 1 to 2^32 − 1, an `a` or `b` outside 0 to 2^32 − 1, and an `n` outside 1 to 2^32 or not whole, are a `RangeError`. A stream ends after 2^32 blocks with a `RangeError` and never repeats.

A player who sees revealed draws (the first cards of a deck, a public map) cannot predict the unrevealed ones or work back to the seed faster than by guessing 256 bits (spec FR-005). The published ChaCha20 test vectors, plus vectors for `deriveSeed`, `int` and `shuffle`, are kept in the engine's tests; a port of a game to another language uses the same vectors.

## 6. Hidden information

Where each secret lives and who can reach it:

| Secret | Lives in | Reaches |
|---|---|---|
| Match seed | `MatchConfig`, the host's state and snapshots | Nobody until the match ends. A game function never gets it, so no view can contain it even by mistake. Published with the result at the end. |
| Hidden game state (hands, decks, face-down bids) | The game's state | A viewer only through `view(state, viewer)`. |
| Submissions not yet resolved | The host's state, never the game's | Only the seat that made them. The game first sees them in `resolve`. Others learn only which seats have submitted. |
| Bot randomness | Derived per step and seat | Only that bot call. |

Rules that keep it that way:

1. **Only views leave.** While a match runs, the only game data sent to anyone is `view(state, viewer)` for that viewer, the events addressed to that viewer, and the public decision. The host builds these payloads itself (see the host contract), so a shell has no reason to touch the state.
2. **Non-interference** (kit). For every viewer and every reachable state, `view` and `decision` are identical between the state and its `hiddenVariant`. When the variant says `throughNextStep` and the next batch is legal in both, the events addressed to that viewer and that viewer's view after the step are identical too. The flag exists because a step may rightly reveal a secret: a variant that differs in the card about to be turned over is hidden now, but not through the next step. A variant is resolved with the batch the match really played, so this cannot see what a step's own actions give away. A game whose actions stay hidden after they resolve also gives `hiddenBatch`: for the state and the batch about to resolve, the events addressed to that viewer, its view after the step and the decision after the step are identical between the real batch and the other one.
3. **Events name their audience.** `to: 'all'` reaches every seat and spectators. `to: [seats]` reaches only those seats. Spectators never get seat-addressed events. After the match, the omniscient replay gets all of them.
4. **Legality cannot leak.** `validate` sees only the acting seat's own view, so a rejection can never depend on something that seat cannot see (section 7).
5. **`'omniscient'` is for finished matches.** The host refuses it while a match runs. A game's `view(state, 'omniscient')` shows everything a replay should show.
6. **Logs.** A shell may log an effect's type, step, seat and reply codes. It must not log states, views, batches, pending submissions, bot inputs or the seed of a running match.
7. **Fixtures.** Recorded matches that ship in the repository (golden replays, test fixtures) come from the simulator with made-up seeds and bots, never from live matches.

## 7. Legality, timeouts and bots

- **Legality is judged on the acting seat's own view.** The host calls `validate(view(state, seat), seat, action)`. A client that can run TypeScript reuses the same function on the view it already has for instant feedback. A client that cannot gets the `code` and the optional `detail` from the server and loses nothing but the preview (spec FR-035). `detail` is plain JSON for the interface (for example which order failed); it is computed from the seat's own view and action, so it is safe to return.
- **Timeout.** When a player on the clock runs out of turn time and bank, the stand-in bot answers that decision for the seat (host contract, section 6). `defaultAction(view(state, seat), seat)` is the fallback when a bot gives no usable answer: it was late, it threw, or its action was illegal. `null` means the seat passes and is simply missing from the batch. The default must be legal: the host validates it like any action and treats an illegal default as a pass.
- **Bots see what a player in that seat sees.** `decide` gets the seat's view, the seat number, its own `Rng` and an advisory time budget, and returns an action or `null` to pass. It gets no state and no seed. The host validates a bot's action like a player's. If it is illegal or late, the default action is used and the incident is counted (spec FR-026).
- **Bots are not part of the rules.** `GameDefinition` has no `bots` member. They are joined to the definition in the `GameEntry`, because a game's rules package may import only the engine while its bots package imports the rules. A bot may be improved at any time: stored steps record what it played, so replays do not depend on bot code.
- **The stand-in.** `GameEntry.standInBot` names the bot that plays for a player who ran out of time or is on autopilot, and takes over a seat whose player left. It replaces v0's choice between "the default action or the easiest bot".

## 8. Outcome and facts

- **`outcome(state)` works on every state.** It returns the ranking the match would have if it stopped now. The host uses it when `decision` returns `null`, when the match cap is reached, and when no human is left. This replaces v0's `outcome` that returned `null` until the end and the separate `adjudicate`. `decision(state) === null` is the only sign that a match is over.
- **A valid outcome** has exactly one placement per seat. Places are 1-based and tied seats share a place: a seat's place is 1 plus the number of seats placed strictly better, which gives 1, 2, 2, 4. Teammates always share a place, so two teams of four finish 1, 1, 1, 1, 5, 5, 5, 5. `checkOutcome` tests this; the host runs it on every outcome it uses. It never throws, accepts the placements in any order, and refuses with one of four codes, checked in this order: `OUTCOME_SHAPE` (not `{ placements, reason }` with whole-number places from 1), `OUTCOME_SEATS` (a seat missing, repeated or unknown), `OUTCOME_TEAMS` (teammates with different places), `OUTCOME_PLACES` (a place that is not 1 plus the number of seats placed strictly better).
- **`reason`** is a short code chosen by the game (`'complete'`, `'deck-empty'`). For a state whose decision is not `null`, it is the game's code for a match that stopped before its end (both registered games answer `'unfinished'`). How the host ended the match (played to the end, cap, everyone left) is recorded separately by the host.
- **Leavers are the host's business.** A game ranks every seat by its position in the game. The host then moves the seats whose players left below the others (host contract, "Final placements"). A game has no hook for a player leaving: the stand-in bot plays the seat on, so the game's state is the same whether or not someone left. v0's `seatLeft` is removed (section 12).
- **Facts.** `facts(state, outcome)` returns one plain-JSON entry per seat, indexed by seat, from the final state and the final outcome (after the host's leaver rule). It is called once when the match ends. A game that wants a fact about the course of the match (a longest streak, the most spaces held at once) keeps what it needs in its state as it goes. Facts describe the seat; who controlled the seat at the end is in the host's result.
- **Recomputable.** The final state follows from `MatchConfig` and the stored steps through `initialState` and `applyStep`, and outcome and facts follow from the final state and the stored leave records. So the same stored match always gives the same result, on any day.
- **Settlement, the contract's side.** The host hands over a result when a match ends, and hands over the same result again if it recovers a match that had ended but was not yet settled. The result can therefore arrive more than once and is the same each time. Making it count once is settlement's job (005 keys on the match id).

## 9. Versions and replays

- **Identity.** A game at one rules version is `(id, rulesVersion)`. `MatchConfig` carries both, so every stored match names the exact rules it was played under.
- **Frozen.** A published version never changes its behaviour: for the same config and steps, `setup`, `decision`, `resolve`, `view`, `outcome`, `facts` and `maxSteps` give the same results forever, and `validate` accepts and rejects the same actions. A change to a rule, a number or the shape of state, view or events is a new version. Refactoring that changes no result is allowed.
- **How freezing is checked.** Each published version ships golden replays made by the simulator: a config, the version's `maxSteps` for it, its steps, and what the rules must give again. Before the first step and after every step that is the hash of the state, one hash over every viewer's view (each seat in order, then the spectator) and the hash of the decision; for every step the hash of its events; at the end the outcome and the facts. A check replays them on every change and nightly, on both runtimes. Any difference fails, and the first one is named with its step. So a golden replay holds `setup`, `resolve`, `view`, `decision`, `maxSteps`, `outcome` and `facts` for the matches it records. It does not hold `validate` or `defaultAction`: a replay hands the rules the actions that were accepted and never asks which others would have been; those two stay with the property kit and the review of a change.
- **A replay** is `{ config, steps }`, where a step is `{ step, batch }`. `initialState` and `applyStep` rebuild every state and every event. They are the same functions the host uses, so a replay cannot drift from live play. A stored match is `{ config, steps, leaves }`: the play needs only the config and the steps, and the final placements also need the leave records (section 8). Stored options are passed to `setup` as stored and stored actions to `resolve` as stored; neither is parsed again.
- **Drafts.** Before a game's first publication its rules may change freely and carry no version history. Publication makes the current rules version 1.
- **Which version a match uses.** A new match takes the newest published version. A running match keeps its version through restarts and deploys; the host looks the definition up by `(gameId, rulesVersion)` from the config. A version stays in the registry as long as any stored match names it.
- **Not frozen with a version.** Bots, labels and clock presets. The clock a match uses is copied into its config.
- **Engine protocol version.** `MatchConfig.v` is 1. It freezes what replays depend on in the engine: the generator and its domains (section 5), the batch order, and what each rules function is given. A different scheme would be version 2 beside version 1, never a change to it.
- **Changing this contract.** Additions only: new optional members, new optional fields. A game written against version 1 keeps compiling and behaving the same.

## 10. What the property kit asks of a game

| Property | Needs from the game |
|---|---|
| Determinism, round trip with reordered keys, resume from a snapshot, termination, valid outcome, robust `validate`, bots never rejected | Only the `GameEntry` |
| Non-interference | `GameTesting.hiddenVariant` (return `null` for a state that hides nothing from that viewer; a game whose state never hides anything leaves the hook out, and the kit then counts 0 variants); `GameTesting.hiddenBatch` when an action stays hidden after it resolves |
| Public-seed independence | `GameTesting.publicParts`, when setup uses `publicRng` |

That submissions stay hidden until they resolve is a property of the host, tested once on the host, for every game at the same time.

## 11. Three games on this contract

None of the three needs anything from the engine beyond the types above.

### Lanternreach: eight seats, hidden simultaneous orders

The rules core in `games/conquest/rules` predates the contract. The wrapper `games/conquest/rules/src/game.ts` maps it like this. It was built as the prototype `('conquest-prototype', 1)` in wave 6 (#39), registered with `audience: 'tools'`; the finished game is 008's own entry `('conquest', 1)`. What had to be adapted, and the gaps found, are in [contract-fit-lanternreach.md](../contract-fit-lanternreach.md).

| Member | Lanternreach |
|---|---|
| Types | state and view `MatchState`, action `Orders`, event `TideEvent`, options `{}`, facts as 008 defines them (the prototype has no `facts` member; they are 008's T059) |
| `actionSchema`, `optionsSchema` | Written by hand in the wrapper. The action schema hands on a new value with the four members of `Orders` and only whole numbers (a missing list is the empty list, a missing rekindle is `null`, `-0` becomes `0`, unknown keys are dropped) and leaves every range to `validate`. The options schema takes the empty object and nothing else. |
| `seats`, `teams` | `{ min: 8, max: 8 }`, `'ffa'`; the lobby fills empty seats with bots |
| `setup` | `createMatch(input.publicRng.int(2 ** 32))`. The map is public, so its seed comes from the public source. `secretRng` is not used: the base game has no hidden draws. |
| `decision` | `null` when `isOver(state)`, otherwise `{ seats: [0..7], resolveWhen: 'all', revisable: true }` |
| `view` | The state itself for every viewer. The state holds no secret: the only hidden information is the unrevealed orders, and those are in the host until `resolve`. |
| `validate` | `validateOrders(view, seat, orders)`; its `order` and `message` go into `detail` |
| `defaultAction` | `null`: a guild whose bot fails does nothing this Tide. A player who runs out of time is played by the stand-in (008 FR-007) |
| `resolve` | `resolveTide(state, ordersBySeat)` with a missing seat as no orders; every event `to: 'all'`; `rng` unused |
| `outcome` | `ranking(state)`, which already works mid-match, as seat and place; reason `'tides-complete'` for a finished match and `'unfinished'` before |
| `maxSteps` | `matchTides(params)`, 16 in the base game (the prototype plays `DEFAULT_PARAMS` only) |
| `clockPresets` | `standard: { turnMs: 75000, firstTurnMs: 90000, bankMs: 0, incrementMs: 0 }` from RULES.md's Plan times |
| Entry | bots `expander`, `balanced`, `cautious` calling `decideOrders(view, seat, name, rng)`; `standInBot: 'balanced'` |

One Tide is one step with a batch of up to 8 order sets. "The Tide ends early when every human has locked in" needs no rule: bots answer at once, so the step resolves when the last human submits.

Fit points found while writing this, for the wrapper and for 008 (no rule changes; nothing here edits the game):

1. The core's `resolveTide` validates again and throws on an illegal order. It cannot throw under the host, because every order was validated against the same state.
2. `MatchState.seed` is the map seed. Under this contract it is drawn from `publicRng`, so it is public by construction, and the match seed is nowhere in the state.
3. `createMap` computes shard positions with `Math.cos` and `Math.sin`, which rule 5 of section 3 does not allow into state unrounded. Closed by 008's T087: `createMap` rounds them to four decimals, and the prototype's hash files are identical on Bun and Node.
4. The core's own bot runner seeds bots from `state.seed`. On the platform bots get the engine's `rng`; the old helper stays a simulator and demo tool.
5. Spec Story 5's check "the same seed gives the same final scores through the wrapper and through the old runner" cannot hold as written, because the bots now draw from another generator. The check that can hold, and the one that was built: the same map seed and the same recorded orders give the same state after every Tide, the same events and the same ranking.

### Refbid: the reference game, two variants

Options are `{ variant: 'sealed' | 'sequential'; teams: boolean }`. Each seat holds bid cards 1 to 13. Thirteen prize cards are shuffled with `secretRng` in `setup`; the first bidder of the sequential variant is drawn with `publicRng`.

| | Sealed | Sequential |
|---|---|---|
| `decision` | `{ seats: [all], resolveWhen: 'all', revisable: true }` | `{ seats: [next bidder], resolveWhen: 'all', revisable: false }` |
| Step | One per round: a batch of every seat's bid, revealed and scored at once | One per bid: the bid is stored face down in the state; the step of the round's last bidder reveals and scores |
| Hidden | The prize deck below the current card | The same, plus this round's face-down bids |
| Events | The reveal, `to: 'all'` | "Seat 3 has bid", `to: 'all'`; the card itself, `to: [3]`; the reveal, `to: 'all'` |
| `maxSteps` | 13 | 13 × seats |

`view` shows a seat its own hand and, in the sequential variant, its own face-down bid; of the others it shows hand sizes and whether they have bid. `defaultAction` is the lowest card in hand, read from the view. `outcome` ranks by score, or by summed team score with teammates sharing a place. `facts` gives each seat its score, the prizes it won and the rounds in which its bid was matched, so that the reference game exercises that path too (added 2026-12-17 in the review of PR #27). `hiddenVariant` swaps two prize cards that the next step will not turn over (`throughNextStep: true`), or changes another seat's face-down bid to another card that seat could hold (`throughNextStep` only while the round's reveal is more than one step away).

### A shedding card game with out-of-turn calls

A later game; it has no name yet. Players take turns putting a card on the pile or drawing. A player left with one card must announce it, and any other player who notices first that the announcement is missing may catch them.

- **A turn:** `{ seats: [current], resolveWhen: 'all', revisable: false }`. `defaultAction`, the fallback for a failing bot, draws a card. Hands and the draw pile are hidden in the state; the pile is shuffled with `secretRng` in `setup` and reshuffled with the step `rng` when it runs out.
- **The window:** when a play leaves seat 2 with one card, `resolve` marks an open window in the state, and `decision` returns `{ seats: [every seat], resolveWhen: 'any', revisable: false, turnMs: 3000 }`. In this window `validate` accepts `announce` only from seat 2 and `catch` only from the others.
- **The race:** the first valid action to reach the host resolves alone as a batch of one. Seat 2 announcing closes the window safely; another seat catching first gives seat 2 its penalty. Whoever was slower gets `STALE_STEP`. If three seconds pass, the batch is empty and the game closes the window by its own rule.
- **Then** `decision` returns the next player's turn.

Nobody is on the clock during the window, so nobody is marked as having missed a decision. Bots are asked too; the host applies a bot's answer in a window only after a short reaction delay, so a bot never beats every human by answering in the same millisecond. The stored step records which action won, so the replay is exact.

## 12. What changed from draft v0

Decisions on v0's fourteen review notes:

| Note | Decision |
|---|---|
| 1 Standard Schema copied as types | Adopted. Added: validation must be synchronous. |
| 2 Engine owns randomness | Adopted, with the generator written out (section 5). `rngFor(matchSeed, step)` became `createRng` and `deriveSeed`, so setup, steps and bots each get their own stream by one rule. |
| 3 Batch sorted by seat | Adopted. |
| 4 Passing | Adopted: a passing seat is missing from the batch. |
| 5 Windows never count as missed | Adopted, and simplified: when a window times out the batch is empty; no default actions are collected. |
| 6 `seatLeft` gets `'noShow'` | Superseded: `seatLeft` is removed. |
| 7 `adjudicate` | Not adopted. `outcome` works on every state instead, which also covers the case of no human being left. |
| 8 `maxSteps` | Adopted. |
| 9 `firstTurnMs` | Adopted. It applies to each seat's first decision on the clock. |
| 10 `resolve` accepts every validated batch | Adopted (section 3). |
| 11 Synchronous bots with an advisory budget | Adopted. A bot may also return `null` to pass. |
| 12 `perturbSecrets` test hook | Adopted as `GameTesting.hiddenVariant`, defined by what a viewer must not be able to tell apart. It also says whether the difference survives the next step, because comparing events is only sound when the step reveals none of it. |
| 13 Registry key `(id, rulesVersion)`, frozen versions | Adopted, with the freeze made checkable by golden replays (section 9). |
| 14 Public and secret seeds | Adopted. `setup` takes one input object with `publicRng` and `secretRng` as named fields, so the two cannot be swapped by position. The rule is narrowed to setup-time public content (section 5). |

Corrections to v0 beyond the notes:

1. **`seatLeft` is gone.** In v0 it changed the game state between steps, but nothing stored that change, so a replay built from config and steps would have differed from the match that was played. It also changed the state under submissions that had already been validated. No planned game needs it, since a seat that is left is always played on by a bot (constitution VIII: no player is eliminated with nothing to do).
2. **Bots moved out of `GameDefinition`.** With `bots` inside the definition, the rules package had to import the bots package, which the import rules forbid.
3. **`outcome` never returns `null`,** and `adjudicate` is not needed. v0 had two signs that a match was over (`decision` and `outcome`) that could disagree.
4. **Typed events and a type bag.** Events were `unknown`; they are now the game's `event` type.
5. **`validate` may return `detail`,** so a client without the rules can still point at the order that failed.
6. **`decision` is declared public** and is covered by the non-interference check. v0 did not say, and a decision that listed "the seats holding a playable card" would have leaked hands.
7. **Authoring rules added** for read-only arguments, key order and floating-point functions (section 3). Key order matters because snapshots are stored in a column type that does not keep it.
8. **`MatchConfig` carries no user ids** and no stored public seed. The host needs to know only whether a seat is a human or which bot it is; the public seed is derived when needed.
9. **Wording.** v0 described two turn styles by naming existing games. Those names are removed.

Changed on the day of publication (2026-12-17, lead), before anything was built against version 1: a player who runs out of time is played by the stand-in in that same decision, and `defaultAction` is only the fallback for a failing bot (sections 4 and 7). The specs disagreed on this (002 and 004: default action; 008 FR-007: stand-in), so it was owner question 6 on issue #7; Mihailo kept the stand-in on 2026-12-18.
Clarified when the first engine code was reviewed (2026-12-17, lead, additive): `deriveSeed` refuses domain 0, and arguments outside the definitions throw (section 5); `checkOutcome` has four refusal codes (section 8); `finalPlacements` is listed among the engine functions (section 2).

Settled when the match host was reviewed (2026-12-17, lead, additive): `checkConfig` never throws and refuses with one of ten codes, checked in this order: `CONFIG_SHAPE`, `CONFIG_VERSION`, `CONFIG_GAME`, `CONFIG_SEATS`, `CONFIG_TEAMS`, `CONFIG_BOTS`, `CONFIG_OPTIONS`, `CONFIG_CLOCK`, `CONFIG_SEED`, `CONFIG_SETTINGS`. It accepts any clock whose values are in range (a preset is what a lobby offers, not a limit of the engine) and any key of the entry's `bots` as `standInBot` (a shell normally copies the entry's). A leave record now also says whether the player had acted (`Leave.acted`, host contract section 2); `finalPlacements` still needs only `seat` and `step`.

Added from the review of the property kit (PR #32, 2026-12-17, lead, additive):

- **`GameTesting.hiddenBatch`** and its half of rule 2 in section 6. Without it the kit could not see an event that shows a viewer an action of the step being resolved (the reference game's `card` event sent to everyone); only a game's own test could.
- **`GameTesting.tables`** and `TestTable`, so the kit and the simulator need not be told a game's tables one by one.
- **Rule 3 of section 3 names `undefined` as a value of a key.** The list of what a value may be never had it; the sentence after it named only arrays. A key that holds `undefined` is gone after a store and present before it.
- **The host enforces rule 7 of section 3** (host contract, sections 9 and 14): a match that has resolved `maxSteps(setup)` steps and still has a decision is ended as a game fault.
- **`hostGameState`** and **`DEFAULT_HOST_SETTINGS`** are exported for tools (host contract, sections 12 and 14).

Added when the first real game was fitted to the contract (PR #39, 2026-12-17, lead, additive; the gaps are numbered as in [contract-fit-lanternreach.md](../contract-fit-lanternreach.md)):

- **`GameEntry.audience`** (gap 1). Nothing in an entry said that it must not be offered to players, and the registry holds a reference game and a prototype beside the games to come. Absent means `'players'`, so an entry written before this behaves as before. Both entries registered today say `'tools'`; the registry's `offeredGames()` gives a shell the entries for players.
- **`GameTesting.hiddenVariant` is optional** (gap 3). A game whose state hides nothing had to write a function that returns `null`. A hook that is given is used as before.
- **What `Outcome.reason` is for a state that is not final** (gap 4, section 8). Wording only.

## 13. Left for later, additively

- A decision with one seat on the clock and others able to interrupt at the same moment.
- A hook for games in which a seat really stops existing.
- Schemas for views and events, for clients that generate types in another language.
- Per-game checks on seat and team layout beyond the seat range and the team mode. A game cannot say which tables it accepts for its options, so 004's lobby (PR #41) lays out one of two (no teams, or two teams alternating by seat) and learns which by asking the game's `setup` through `initialState`. A room can therefore not be made with three or four teams; a later team variant of a game needs a member on the definition that names its tables.
- `decisionAgreement` for 007. It runs a bot, so it belongs on the `GameEntry`, not on the definition.
- The action schema's issues in a refusal. Today a submission that the schema refuses is answered `INVALID_ACTION` with nothing else; the host could put the issues (message and path, plain JSON) into the reply's existing optional `detail`. They are computed from the client's own submission, so nothing can leak. For 004's clients that do not run the rules (gap 2 of the fit note).
- A part of a view that never changes, sent once. Lanternreach sends its 4.8 kB map in every view after every Tide. Whether a separate static view is worth it is for 004 to measure (gap 5).
