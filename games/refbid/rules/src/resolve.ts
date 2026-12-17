// Resolving a step (RULES.md R4 to R11). Pure: it builds a new state and never changes the one it is
// given. Refbid draws nothing during a step, so the step's random source is not used.

import type { GameEvent, Move, Rng, Seat } from '@chosen8/engine';
import { isOver, nextBidder } from './decision.ts';
import type { RefbidAction, RefbidEvent, RefbidState, RoundResult } from './state.ts';

type Events = GameEvent<RefbidEvent>[];

/**
 * The card a seat bids: the one it chose, or its lowest card when it gave no bid (R5). The host only
 * passes validated bids; a card the seat does not hold counts as no bid rather than as an error.
 */
function cardFor(state: RefbidState, seat: Seat, batch: readonly Move<RefbidAction>[]): number {
  const hand = state.hands[seat]!;
  const move = batch.find((entry) => entry.seat === seat);
  return move !== undefined && hand.includes(move.action.bid) ? move.action.bid : hand[0]!;
}

/** R7, R8: the seat with the highest bid no other seat matched, or null when every bid is matched. */
export function winnerOf(bids: readonly number[]): Seat | null {
  let winner: Seat | null = null;
  bids.forEach((bid, seat) => {
    const matched = bids.some((other, otherSeat) => otherSeat !== seat && other === bid);
    if (!matched && (winner === null || bid > bids[winner]!)) winner = seat;
  });
  return winner;
}

/**
 * R6 to R8, then R4 and R11 for the next round: reveals the round's bids, scores the prize, turns up
 * the next prize and moves the first bidder on. `hands` are the hands after this round's bids left them.
 */
function reveal(state: RefbidState, hands: number[][], bids: number[], events: Events): RefbidState {
  const prize = state.prize!;
  const winner = winnerOf(bids);
  const scores = state.scores.map((score, seat) => (seat === winner ? score + prize : score));
  const result: RoundResult = { prize, bids, winner };
  const rounds = [...state.rounds, result];
  events.push({ to: 'all', data: { type: 'reveal', round: rounds.length, prize, bids: [...bids], winner, scores: [...scores] } });

  const nextPrize = state.deck[0] ?? null;
  if (nextPrize !== null) events.push({ to: 'all', data: { type: 'prize', round: rounds.length + 1, prize: nextPrize } });

  return {
    options: state.options,
    teams: state.teams,
    deck: state.deck.slice(1),
    prize: nextPrize,
    hands,
    scores,
    firstBidder: state.firstBidder === null ? null : (state.firstBidder + 1) % hands.length,
    bids: hands.map(() => null),
    rounds,
  };
}

export function resolve(
  state: RefbidState,
  batch: readonly Move<RefbidAction>[],
  _rng: Rng,
): { state: RefbidState; events: Events } {
  if (isOver(state)) return { state, events: [] };
  const events: Events = [];

  // R9: a sealed round is one step. Every seat's bid arrives in the batch and is revealed at once.
  const bidder = nextBidder(state);
  if (bidder === null) {
    const bids = state.hands.map((_, seat) => cardFor(state, seat, batch));
    const hands = state.hands.map((hand, seat) => hand.filter((card) => card !== bids[seat]));
    return { state: reveal(state, hands, bids, events), events };
  }

  // R10: a sequential step is one bid, placed face down. Only the bidder learns which card it was.
  const card = cardFor(state, bidder, batch);
  const hands = state.hands.map((hand, seat) => (seat === bidder ? hand.filter((held) => held !== card) : hand));
  const bids = state.bids.map((bid, seat) => (seat === bidder ? card : bid));
  events.push({ to: 'all', data: { type: 'bid', seat: bidder } });
  events.push({ to: [bidder], data: { type: 'card', seat: bidder, card } });

  if (bids.some((bid) => bid === null)) return { state: { ...state, hands, bids }, events };
  return { state: reveal(state, hands, bids as number[], events), events };
}
