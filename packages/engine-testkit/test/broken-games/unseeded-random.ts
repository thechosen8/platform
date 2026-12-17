import { refbid } from '@chosen8/refbid-rules';
import type { RefbidState } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** Every step rolls a die with the runtime's own random numbers and keeps it in the state. */
export const unseededRandom = broken('unseeded-random', 'determinism', 'resolve uses Math.random', { step: 1, says: /the state after step 1 differs at \$\.die/ }, {
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    const rolled: RefbidState & { die: number } = { ...out.state, die: 1 + Math.floor(Math.random() * 6) };
    return { state: rolled, events: out.events };
  },
});
