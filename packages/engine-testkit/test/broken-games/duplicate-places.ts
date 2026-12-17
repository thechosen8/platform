import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** Everyone is placed first, whatever the scores. */
export const duplicatePlaces = broken('duplicate-places', 'placements', 'outcome places every seat first', {
  outcome(state) {
    const real = refbid.outcome(state);
    return { placements: real.placements.map(({ seat }) => ({ seat, place: 1 })), reason: real.reason };
  },
});
