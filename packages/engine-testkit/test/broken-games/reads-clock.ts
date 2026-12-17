import { refbid } from '@chosen8/refbid-rules';
import type { RefbidState } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** Every step stamps the state with the time of the machine it ran on. */
export const readsClock = broken('reads-clock', 'determinism', 'resolve reads Date.now', { step: 1, says: /the state after step 1 differs at \$\.resolvedAt/ }, {
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    const stamped: RefbidState & { resolvedAt: number } = { ...out.state, resolvedAt: Date.now() };
    return { state: stamped, events: out.events };
  },
});
