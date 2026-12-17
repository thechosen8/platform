// What each viewer sees (RULES.md R16). This is the only way game state leaves a running match.

import type { Viewer } from '@chosen8/engine';
import { isOver, nextBidder } from './decision.ts';
import type { RefbidState, RefbidView } from './state.ts';

export function view(state: RefbidState, viewer: Viewer): RefbidView {
  const seat = typeof viewer === 'number' && Number.isInteger(viewer) && viewer >= 0 && viewer < state.hands.length ? viewer : null;
  return {
    seat,
    options: { variant: state.options.variant, teams: state.options.teams },
    teams: [...state.teams],
    scores: [...state.scores],
    round: state.rounds.length + 1,
    over: isOver(state),
    prize: state.prize,
    deckSize: state.deck.length,
    firstBidder: state.firstBidder,
    nextBidder: nextBidder(state),
    handSizes: state.hands.map((hand) => hand.length),
    hasBid: state.bids.map((bid) => bid !== null),
    rounds: state.rounds.map((round) => ({ prize: round.prize, bids: [...round.bids], winner: round.winner })),
    hand: seat === null ? null : [...state.hands[seat]!],
    ownBid: seat === null ? null : state.bids[seat]!,
    secrets:
      viewer === 'omniscient'
        ? { hands: state.hands.map((hand) => [...hand]), bids: [...state.bids], deck: [...state.deck] }
        : null,
  };
}
