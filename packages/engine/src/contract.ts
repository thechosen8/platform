// Engine contract, version 1.
// Published in specs/002-engine-core/contracts/engine-contract.md, section 2. The types below are that
// section, unchanged; a change here is a change to the contract and goes through the lead.
//
// The engine functions the section lists live beside this file: `createRng`, `deriveSeed` and
// `publicSeedOf` in rng.ts, `checkOutcome` in placements.ts, and `checkConfig`, `initialState` and
// `applyStep` in replay.ts.

import type { HostSettings } from './match-core.ts';
import type { StandardSchemaV1 } from './standard-schema.ts';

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
