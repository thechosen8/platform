// What both bots start from: the cards the seat may bid now, read from its own view.

import type { Seat } from '@chosen8/engine';
import type { RefbidView } from '@chosen8/refbid-rules';

/** The seat's hand when it has a bid to make now, otherwise null (the bot passes). */
export function biddable(view: RefbidView, seat: Seat): number[] | null {
  if (view.over || view.seat !== seat || view.hand === null || view.hand.length === 0) return null;
  if (view.options.variant === 'sequential' && view.nextBidder !== seat) return null;
  return view.hand;
}
