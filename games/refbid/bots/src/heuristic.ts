// The heuristic bot: it bids in proportion to the prize. Bid cards and prizes both run from 1 to 13,
// so the proportional bid for a prize is the card of the same value. The bot picks at random among
// the cards it holds within REACH of that value; when it holds none, it bids the nearest card, the
// higher of two equally near.
//
// The random pick is what makes it usable as the stand-in: bots that all bid the same card for the
// same prize would match each other every round and score nothing (RULES.md R7, R8). The reach is
// wide for the same reason. Measured over 4,000 seeded matches per table (research R8): with a
// reach of 2, two or more of these bots at a table crowd each other and score less than the random
// bot; from a reach of 5 on they outscore it at every mixed table tried, which is what `strength` says.

import type { BotDefinition } from '@chosen8/engine';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import { biddable } from './hand.ts';

/** How far from the prize's value a card may be and still count as a proportional bid. */
const REACH = 5;

export const heuristicBot: BotDefinition<RefbidTypes> = Object.freeze<BotDefinition<RefbidTypes>>({
  label: 'Steady',
  strength: 2,
  decide(view, seat, rng) {
    const hand = biddable(view, seat);
    const prize = view.prize;
    if (hand === null || prize === null) return null;

    const near = hand.filter((card) => Math.abs(card - prize) <= REACH);
    if (near.length > 0) return { bid: near[rng.int(near.length)]! };

    let best = hand[0]!;
    for (const card of hand) {
      // The hand is ascending, so `<=` lets the higher of two equally near cards win.
      if (Math.abs(card - prize) <= Math.abs(best - prize)) best = card;
    }
    return { bid: best };
  },
});
