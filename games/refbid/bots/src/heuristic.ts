// The heuristic bot: it bids in proportion to the prize. Bid cards and prizes both run from 1 to 13,
// so the proportional bid for a prize is the card of the same value; when that card is gone it bids the
// nearest card it still holds, the higher of two equally near. It uses no randomness, so a table of
// these bots alone bids the same card in every seat and nobody scores (RULES.md R8); it is meant to
// be simple, not strong.

import type { BotDefinition } from '@chosen8/engine';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import { biddable } from './hand.ts';

export const heuristicBot: BotDefinition<RefbidTypes> = {
  label: 'Steady',
  strength: 2,
  decide(view, seat) {
    const hand = biddable(view, seat);
    const prize = view.prize;
    if (hand === null || prize === null) return null;
    let best = hand[0]!;
    for (const card of hand) {
      // The hand is ascending, so `<=` lets the higher of two equally near cards win.
      if (Math.abs(card - prize) <= Math.abs(best - prize)) best = card;
    }
    return { bid: best };
  },
};
