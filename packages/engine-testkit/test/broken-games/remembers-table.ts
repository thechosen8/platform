import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

// The number of seats, remembered from the last `setup` this module ran. A server that restarts
// never runs `setup` for a match again, and one that hosts two tables has run it for another.
let seatCount = 0;

/** The first bidder moves on by the remembered number of seats, not by what the state says. */
export const remembersTable = broken('remembers-table', 'resume', 'resolve reads a module variable that setup wrote', { step: 8, says: /the state after step 8 differs at \$\.firstBidder: 3 against 0/ }, {
  setup(input) {
    seatCount = input.seats.length;
    return refbid.setup(input);
  },
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    if (out.state.firstBidder === null || out.state.rounds.length === state.rounds.length) return out;
    return { state: { ...out.state, firstBidder: (state.firstBidder! + 1) % seatCount }, events: out.events };
  },
});
