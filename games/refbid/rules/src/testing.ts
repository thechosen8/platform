// Refbid's hooks for the property kit and the simulator (engine contract, sections 10 and 11), the
// tables they play, and the one function that makes a refbid table. Exported next to the definition
// and never part of its registry entry. Like all of this package it imports only the engine: the
// kit takes these by their shape.

import type { GameTesting, Rng, Seat, TestTable } from '@chosen8/engine';
import { isOver, nextBidder } from './decision.ts';
import type { RefbidOptions, RefbidState, RefbidTypes, RefbidVariant } from './state.ts';

type Hidden = { state: RefbidState; throughNextStep: boolean };

/**
 * Two prize cards of the face-down deck change places (RULES.md R3, R16: nobody sees the deck's
 * order). Only cards the next step will not turn up are moved, so the difference stays hidden
 * through that step: the top card stays where it is when the next step ends the round.
 */
function swappedPrizes(state: RefbidState, revealsNext: boolean, rng: Rng): Hidden | null {
  const from = revealsNext ? 1 : 0;
  const free = state.deck.length - from;
  if (free < 2) return null;
  const one = from + rng.int(free);
  let other = from + rng.int(free - 1);
  if (other >= one) other++;
  const deck = [...state.deck];
  deck[one] = state.deck[other]!;
  deck[other] = state.deck[one]!;
  return { state: { ...state, deck }, throughNextStep: true };
}

/**
 * A seat's face-down bid becomes another card that seat could have bid: one from its hand, which
 * takes the bid card back, so every hand keeps its size (R10, R16). The reveal shows the bids, so
 * this stays hidden through the next step only while that step does not end the round.
 */
function otherBid(state: RefbidState, seat: Seat, revealsNext: boolean, rng: Rng): Hidden {
  const hand = state.hands[seat]!;
  const placed = state.bids[seat]!;
  const instead = hand[rng.int(hand.length)]!;
  return {
    state: {
      ...state,
      hands: state.hands.map((cards, at) => (at === seat ? [...cards.filter((card) => card !== instead), placed].sort((a, b) => a - b) : cards)),
      bids: state.bids.map((bid, at) => (at === seat ? instead : bid)),
    },
    throughNextStep: !revealsNext,
  };
}

/**
 * A refbid table from one value, so that the option `teams` and the seats' teams cannot disagree
 * (R1): a number of seats is a free-for-all table, a list of teams by seat is a team table.
 */
export function refbidTable(variant: RefbidVariant, seats: number | readonly number[]): TestTable<RefbidOptions> & { teams: (number | null)[] } {
  if (typeof seats === 'number') {
    return { label: `${variant}, ${seats} seats`, options: { variant, teams: false }, teams: Array.from({ length: seats }, () => null) };
  }
  return { label: `${variant}, ${seats.length} seats in teams ${seats.join(' ')}`, options: { variant, teams: true }, teams: [...seats] };
}

/** Team layouts by seat: even and uneven sides, two to four of them. */
const TEAM_LAYOUTS: readonly (readonly number[])[] = [[0, 1], [0, 1, 0, 1], [0, 0, 0, 1, 1], [0, 1, 2, 0, 1, 2], [0, 0, 0, 0, 1, 1, 1, 1], [0, 1, 2, 3, 0, 1, 2, 3]];

const REFBID_TABLES: readonly TestTable<RefbidOptions>[] = Object.freeze([
  ...[2, 3, 4, 5, 6, 7, 8].flatMap((seats) => [refbidTable('sealed', seats), refbidTable('sequential', seats)]),
  ...TEAM_LAYOUTS.flatMap((teams) => [refbidTable('sealed', teams), refbidTable('sequential', teams)]),
  refbidTable('sequential', [0, 0, 0, 0, 0, 0, 0, 0]),
].map((table) => Object.freeze({ label: table.label, options: Object.freeze(table.options), teams: Object.freeze(table.teams) })));

/** Refbid's hooks. The contract makes `hiddenVariant` optional; refbid hides things and always gives it, and the type says so. */
type RefbidTesting = GameTesting<RefbidTypes> & Required<Pick<GameTesting<RefbidTypes>, 'hiddenVariant'>>;

export const refbidTesting: RefbidTesting = Object.freeze<RefbidTesting>({
  /**
   * What a viewer must not be able to tell apart: the order of the face-down prizes, and another
   * seat's face-down bid of the round being played. One of the possible changes is drawn with `rng`;
   * null when there is none (the match is over, or too little is left hidden).
   */
  hiddenVariant(state, viewer, rng) {
    if (isOver(state)) return null;
    const placed = state.bids.filter((bid) => bid !== null).length;
    // A sealed round is one step; a sequential round ends with the bid of its last seat.
    const revealsNext = state.firstBidder === null || placed === state.hands.length - 1;

    const makers: (() => Hidden | null)[] = [];
    if (state.deck.length - (revealsNext ? 1 : 0) >= 2) makers.push(() => swappedPrizes(state, revealsNext, rng));
    state.bids.forEach((bid, seat) => {
      if (bid !== null && seat !== viewer && state.hands[seat]!.length > 0) makers.push(() => otherBid(state, seat, revealsNext, rng));
    });
    return makers.length === 0 ? null : makers[rng.int(makers.length)]!();
  },

  /** What `setup` draws from the public source: the first bidder (R11). */
  publicParts(view) {
    return { firstBidder: view.firstBidder };
  },

  /**
   * A bid of the sequential variant is laid face down (R10): until the round is revealed, nobody
   * but the bidder may learn which card it was. So for every other viewer the bidder could as well
   * have laid any other card of its hand, drawn here with `rng`. null when the viewer may tell: it
   * is the bidder itself, the step reveals the round (its last bid, and every sealed step, R9), the
   * bidder holds one card only, or the batch is empty.
   */
  hiddenBatch(state, viewer, batch, rng) {
    const bidder = nextBidder(state);
    const move = batch[0];
    if (bidder === null || viewer === bidder || batch.length !== 1 || move === undefined || move.seat !== bidder) return null;
    const placed = state.bids.filter((bid) => bid !== null).length;
    if (placed === state.hands.length - 1) return null;
    const others = state.hands[bidder]!.filter((card) => card !== move.action.bid);
    if (others.length === 0) return null;
    return [{ seat: bidder, action: { bid: others[rng.int(others.length)]! } }];
  },

  /**
   * The tables the kit and the simulator play: both variants at every seat count from 2 to 8, then
   * teams even and uneven, two to four of them, each layout in both variants, and one table with
   * everyone on one side.
   */
  tables: REFBID_TABLES,
});

