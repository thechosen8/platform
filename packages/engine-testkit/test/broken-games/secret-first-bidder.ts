import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** The first bidder, which everyone sees from the first view on, is drawn from the secret source. */
export const secretFirstBidder = broken('secret-first-bidder', 'publicSeed', 'the first bidder is drawn from secretRng', { step: 0, says: /the public parts of the first view of seat 0 differ at \$\.firstBidder/ }, {
  setup: (input) => refbid.setup({ ...input, publicRng: input.secretRng }),
});
