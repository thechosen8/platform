import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** Places are not skipped after seats that share one: 1, 1, 2 where the ranking is 1, 1, 3. */
export const duplicatePlaces = broken('duplicate-places', 'placements', 'outcome does not skip the places after a shared one', { step: 36, says: /the outcome after step 36 is not a valid ranking \(OUTCOME_PLACES\)/ }, {
  outcome(state) {
    const real = refbid.outcome(state);
    const taken = [...new Set(real.placements.map(({ place }) => place))].sort((a, b) => a - b);
    return { placements: real.placements.map(({ seat, place }) => ({ seat, place: taken.indexOf(place) + 1 })), reason: real.reason };
  },
});
