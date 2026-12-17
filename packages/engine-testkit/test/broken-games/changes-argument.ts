import type { Move } from '@chosen8/engine';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidAction } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** `resolve` sorts the batch it was given in place, highest bid first. */
export const changesArgument = broken('changes-argument', 'frozenArguments', 'resolve sorts its batch in place', { step: 0, says: /with every argument frozen, resolve failed with 0 steps resolved: .*read.?only/i }, {
  resolve(state, batch, rng) {
    (batch as Move<RefbidAction>[]).sort((a, b) => b.action.bid - a.action.bid);
    return refbid.resolve(state, batch, rng);
  },
});
