import { refbid } from '@chosen8/refbid-rules';
import type { RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** Every view also shows the prize on top of the face-down deck. */
export const leaksNextPrize = broken('leaks-next-prize', 'nonInterference', 'the view shows the next prize of the face-down deck', { step: 1, says: /its view after that step differs at \$\.nextPrize/ }, {
  view(state, viewer) {
    const leaking: RefbidView & { nextPrize: number | null } = { ...refbid.view(state, viewer), nextPrize: state.deck[0] ?? null };
    return leaking;
  },
});
