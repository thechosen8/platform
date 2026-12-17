// Shared by the refbid tests: a table, a setup with the random sources built exactly as the host
// builds them (engine contract, section 5), single steps resolved by calling the definition, and
// whole matches played through the real match host with the property kit's driver.
import { createRng, deriveSeed, publicSeedOf } from '@chosen8/engine';
import type { BotDefinition, GameEntry, GameEvent, Move, Outcome, Rng, Seat, SeatSetup, Viewer } from '@chosen8/engine';
import { playMatch as drive } from '@chosen8/engine-testkit';
import { refbid, refbidTable } from '../src/index.ts';
import type { RefbidAction, RefbidEvent, RefbidOptions, RefbidState, RefbidTypes, RefbidView } from '../src/index.ts';

export { deepFreeze } from '@chosen8/engine-testkit';

/** Made-up match seeds. */
export const SEED_A = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
export const SEED_B = 'c8a1f05b3e7d92460b1c5fa8e3d47960a2b6c9e1f8073d5a4c6e9b2018f7d3a5';

export const SEALED: RefbidOptions = { variant: 'sealed', teams: false };
export const SEQUENTIAL: RefbidOptions = { variant: 'sequential', teams: false };

export type Events = GameEvent<RefbidEvent>[];

/** Seats 0..n-1. `teams` lists each seat's team; without it the table is free-for-all. */
export function table(n: number, teams?: readonly number[]): SeatSetup[] {
  return Array.from({ length: n }, (_, seat) => ({ seat, team: teams === undefined ? null : teams[seat]! }));
}

/** `setup` as the host calls it for a match seed. */
export function start(seed: string, seats: readonly SeatSetup[], options: RefbidOptions): RefbidState {
  const publicSeed = publicSeedOf(seed);
  return refbid.setup({
    seats,
    options,
    publicSeed,
    publicRng: createRng(publicSeed),
    secretRng: createRng(deriveSeed(seed, 2)),
  });
}

/** The state with its prizes replaced: the first is face up, the rest is the deck from the top. */
export function withPrizes(state: RefbidState, prizes: readonly number[]): RefbidState {
  return { ...state, prize: prizes[0] ?? null, deck: prizes.slice(1) };
}

/** How many steps have resolved to reach this state. */
export function stepsDone(state: RefbidState): number {
  if (state.options.variant === 'sealed') return state.rounds.length;
  return state.rounds.length * state.hands.length + state.bids.filter((bid) => bid !== null).length;
}

/** Resolves the next step with the given batch, with that step's own random source. */
export function step(state: RefbidState, batch: readonly Move<RefbidAction>[], seed = SEED_A): { state: RefbidState; events: Events } {
  return refbid.resolve(state, batch, createRng(deriveSeed(seed, 3, stepsDone(state) + 1)));
}

/** A batch from bids listed by seat; `null` leaves the seat out. */
export function batchOf(bids: readonly (number | null)[]): Move<RefbidAction>[] {
  const batch: Move<RefbidAction>[] = [];
  bids.forEach((bid, seat) => {
    if (bid !== null) batch.push({ seat, action: { bid } });
  });
  return batch;
}

/** One sealed round: every seat's bid at once. */
export function sealedRound(state: RefbidState, bids: readonly (number | null)[]): { state: RefbidState; events: Events } {
  return step(state, batchOf(bids));
}

/** One sequential bid by the seat whose turn it is; `null` is an empty batch. */
export function bidNext(state: RefbidState, bid: number | null): { state: RefbidState; events: Events; seat: Seat } {
  const seat = refbid.decision(state)!.seats[0]!;
  return { ...step(state, bid === null ? [] : [{ seat, action: { bid } }]), seat };
}

/** The events a viewer receives: those to all, and for a seat those addressed to it. */
export function eventsFor(events: Events, viewer: Viewer): RefbidEvent[] {
  return events
    .filter((event) => viewer === 'omniscient' || event.to === 'all' || (typeof viewer === 'number' && event.to.includes(viewer)))
    .map((event) => event.data);
}

/** Decides for a seat from its view: the shape of a bot's `decide`. */
export type Chooser = (view: RefbidView, seat: Seat, rng: Rng, budgetMs: number) => RefbidAction | null;

/** Bids the lowest card in hand. */
export const lowest: Chooser = (view) => (view.hand === null || view.hand.length === 0 ? null : { bid: view.hand[0]! });

/** Bids any card in hand. */
export const anyCard: Chooser = (view, _seat, rng) =>
  view.hand === null || view.hand.length === 0 ? null : { bid: view.hand[rng.int(view.hand.length)]! };

export interface PlayedMatch {
  states: RefbidState[];   // states[n] is the state after n steps
  events: Events[];        // events[n] are the events of step n + 1, whoever they were for
  outcome: Outcome;        // the game's ranking of the last state
  // Answers the host refused and replaced by the default action, each with why: 'SCHEMA' when the
  // action schema refused it, otherwise the code `validate` gave.
  rejected: { step: number; seat: Seat; code: string }[];
}

/**
 * Plays a whole match through the real match host with the kit's driver: every seat is a bot that
 * decides with its chooser, from the seat's own view and its own random source. The table is made
 * from the seats alone (`refbidTable`), so the option `teams` cannot disagree with them; `options`
 * must say the same. That no rules function changes an argument is the kit's property, checked in
 * the bots package's properties.test.ts; nothing is frozen here.
 */
export function playMatch(
  seed: string,
  seats: readonly SeatSetup[],
  options: RefbidOptions,
  chooserOf: (seat: Seat) => Chooser,
): PlayedMatch {
  const teams = seats.map((seat) => seat.team);
  const table = teams.every((team) => team === null)
    ? refbidTable(options.variant, seats.length)
    : refbidTable(options.variant, teams.map((team) => team ?? -1));
  if (table.options.teams !== options.teams) throw new Error('The option teams and the seats disagree.');
  const bots: Record<string, BotDefinition<RefbidTypes>> = {};
  for (const { seat } of seats) bots[`seat${seat}`] = { label: `Seat ${seat}`, strength: 0, decide: chooserOf(seat) };
  const entry: GameEntry<RefbidTypes> = { definition: refbid, bots, standInBot: 'seat0' };
  const run = drive(entry, { table, seed, bots: seats.map(({ seat }) => `seat${seat}`) });
  if (run.end.how !== 'finished') throw new Error(`The match did not finish: ${JSON.stringify(run.end)}`);

  const rejected: PlayedMatch['rejected'] = [];
  let before = seats.map(() => 0);
  for (const record of run.steps) {
    for (const ledger of record.seats) {
      if (ledger.incidents === before[ledger.seat]!) continue;
      // The host counted an incident for this seat's answer to the decision this step resolved.
      const call = run.botCalls.find((made) => made.step === record.step - 1 && made.seat === ledger.seat);
      const parsed = refbid.actionSchema['~standard'].validate(call?.action);
      let code = 'SCHEMA';
      if (!(parsed instanceof Promise) && parsed.issues === undefined) {
        const verdict = refbid.validate(refbid.view(run.states[record.step - 1]!, ledger.seat), ledger.seat, parsed.value);
        code = verdict.ok ? 'REFUSED_BY_HOST' : verdict.code;
      }
      rejected.push({ step: record.step, seat: ledger.seat, code });
    }
    before = record.seats.map((ledger) => ledger.incidents);
  }
  return { states: run.states, events: run.events, outcome: refbid.outcome(run.states[run.states.length - 1]!), rejected };
}
