// Who is asked next (RULES.md R9, R10, R12). A decision is public: it reads nothing hidden.

import type { Decision, Seat } from '@chosen8/engine';
import type { RefbidState } from './state.ts';

/** True once the thirteenth round has been revealed (R12). */
export function isOver(state: RefbidState): boolean {
  return state.prize === null;
}

/** Sequential: the seat whose turn it is, going up from the round's first bidder and wrapping (R10). */
export function nextBidder(state: RefbidState): Seat | null {
  if (isOver(state) || state.firstBidder === null) return null;
  const placed = state.bids.filter((bid) => bid !== null).length;
  return (state.firstBidder + placed) % state.hands.length;
}

export function decision(state: RefbidState): Decision | null {
  if (isOver(state)) return null;
  const next = nextBidder(state);
  if (next !== null) return { seats: [next], resolveWhen: 'all', revisable: false };
  return { seats: state.hands.map((_, seat) => seat), resolveWhen: 'all', revisable: true };
}
