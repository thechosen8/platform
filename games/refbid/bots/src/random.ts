// The random-legal bot: any card it may bid, each equally likely.

import type { BotDefinition } from '@chosen8/engine';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import { biddable } from './hand.ts';

export const randomBot: BotDefinition<RefbidTypes> = Object.freeze<BotDefinition<RefbidTypes>>({
  label: 'Random',
  strength: 1,
  decide(view, seat, rng) {
    const hand = biddable(view, seat);
    return hand === null ? null : { bid: hand[rng.int(hand.length)]! };
  },
});
