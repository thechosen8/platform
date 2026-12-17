import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** The first bidder, which everyone sees from the first view on, is drawn from the secret source. */
export const secretFirstBidder = broken('secret-first-bidder', 'publicSeed', 'the first bidder is drawn from secretRng', {
  setup: (input) => refbid.setup({ ...input, publicRng: input.secretRng }),
});
