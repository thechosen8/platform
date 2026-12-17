// Whether a bid is allowed, judged on the bidding seat's own view, and the default action
// (RULES.md R4, R5, R10). Both are total: they answer whatever they are given and never throw
// (engine contract, section 3, rule 6).

import type { Seat, Verdict } from '@chosen8/engine';
import { CARDS, bidOf } from './state.ts';
import type { RefbidAction, RefbidRefusal, RefbidView } from './state.ts';

function refuse(code: RefbidRefusal, detail?: { bid: number; hand?: number[] }): Verdict {
  return detail === undefined ? { ok: false, code } : { ok: false, code, detail };
}

/** The hand a view shows to `seat`, or null when the view is not that seat's or shows no hand. */
function handOf(view: RefbidView, seat: Seat): number[] | null {
  if (typeof view !== 'object' || view === null || typeof seat !== 'number' || view.seat !== seat) return null;
  return Array.isArray(view.hand) ? view.hand : null;
}

export function validate(view: RefbidView, seat: Seat, action: RefbidAction): Verdict {
  try {
    const hand = handOf(view, seat);
    if (hand === null) return refuse('NOT_SEATED');
    if (view.over === true) return refuse('MATCH_OVER');
    if (view.options.variant === 'sequential' && view.nextBidder !== seat) return refuse('NOT_YOUR_TURN');

    const bid = bidOf(action);
    if (bid === null) return refuse('BAD_ACTION');
    if (bid < 1 || bid > CARDS) return refuse('NO_SUCH_CARD', { bid });
    if (!hand.includes(bid)) return refuse('CARD_PLAYED', { bid, hand: [...hand] });
    return { ok: true };
  } catch {
    // Only a value that cannot be read at all gets here; no well-formed view or action does.
    return refuse('BAD_ACTION');
  }
}

/** The lowest card in the seat's hand (R5), or null when the seat has nothing to bid now. */
export function defaultAction(view: RefbidView, seat: Seat): RefbidAction | null {
  try {
    const hand = handOf(view, seat);
    if (hand === null || hand.length === 0 || view.over === true) return null;
    if (view.options.variant === 'sequential' && view.nextBidder !== seat) return null;
    const lowest = Math.min(...hand);
    return Number.isSafeInteger(lowest) ? { bid: lowest } : null;
  } catch {
    return null;
  }
}
