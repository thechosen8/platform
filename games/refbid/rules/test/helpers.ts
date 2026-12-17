// Shared by the refbid tests: a table, a setup, and a small loop that plays a match by calling the
// definition directly, with the random sources built exactly as the host builds them (engine
// contract, section 5). The match host itself is not used here.
import { checkOutcome, createRng, deriveSeed, publicSeedOf } from '@chosen8/engine';
import type { GameEvent, Move, Outcome, Rng, Seat, SeatSetup, Viewer } from '@chosen8/engine';
import { refbid } from '../src/index.ts';
import type { RefbidAction, RefbidEvent, RefbidOptions, RefbidState, RefbidView } from '../src/index.ts';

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

/** Freezes a value and everything in it, so that a write throws. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** A plain-JSON copy with every object's keys in reverse order (engine contract, section 3, rule 4). */
export function reorderKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((inner: unknown) => reorderKeys(inner)) as T;
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).reverse()) out[key] = reorderKeys((value as Record<string, unknown>)[key]);
    return out as T;
  }
  return value;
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
  events: Events[];        // events[n] are the events of step n + 1
  outcome: Outcome;
  rejected: { step: number; seat: Seat; code: string }[];   // answers the schema or `validate` refused
}

/**
 * Plays a whole match by calling the definition the way the host does: `setup` once, then for every
 * decision each listed seat's chooser gets that seat's view and its own random source, its answer goes
 * through the action schema and `validate`, and the batch, sorted by seat, is resolved with the step's
 * random source. A refused answer is recorded and the seat falls back to the default action.
 * Every argument handed to the rules is frozen. Throws if the match runs past `maxSteps`.
 */
export function playMatch(
  seed: string,
  seats: readonly SeatSetup[],
  options: RefbidOptions,
  chooserOf: (seat: Seat) => Chooser,
  between: (state: RefbidState) => RefbidState = (state) => state,
): PlayedMatch {
  deepFreeze(seats);
  deepFreeze(options);
  const limit = refbid.maxSteps({ seats, options });
  let state = deepFreeze(start(seed, seats, options));
  const played: PlayedMatch = { states: [state], events: [], outcome: refbid.outcome(state), rejected: [] };

  for (let done = 0; ; done++) {
    const decision = refbid.decision(state);
    if (decision === null) break;
    if (done >= limit) throw new Error(`The match is still running after maxSteps (${limit}).`);

    const batch: Move<RefbidAction>[] = [];
    for (const seat of decision.seats) {
      const view = deepFreeze(refbid.view(state, seat));
      let action = chooserOf(seat)(view, seat, createRng(deriveSeed(seed, 4, done, seat)), 2000);
      if (action !== null) {
        const parsed = refbid.actionSchema['~standard'].validate(action);
        if (parsed instanceof Promise || parsed.issues !== undefined) {
          played.rejected.push({ step: done + 1, seat, code: 'SCHEMA' });
          action = refbid.defaultAction(view, seat);
        } else {
          action = parsed.value;
          const verdict = refbid.validate(view, seat, action);
          if (!verdict.ok) {
            played.rejected.push({ step: done + 1, seat, code: verdict.code });
            action = refbid.defaultAction(view, seat);
          }
        }
      }
      if (action !== null) batch.push({ seat, action });
    }

    const result = refbid.resolve(state, deepFreeze(batch), createRng(deriveSeed(seed, 3, done + 1)));
    state = deepFreeze(between(result.state));
    played.states.push(state);
    played.events.push(result.events);

    const verdict = checkOutcome(refbid.outcome(state), seats);
    if (!verdict.ok) throw new Error(`Invalid outcome after step ${done + 1}: ${verdict.code}`);
  }

  played.outcome = refbid.outcome(state);
  return played;
}
