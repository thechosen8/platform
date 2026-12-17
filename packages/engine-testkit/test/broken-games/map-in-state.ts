import { refbid } from '@chosen8/refbid-rules';
import type { RefbidState } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

type WithMap = RefbidState & { winners: Map<number, number | null> };

function withMap(state: RefbidState): WithMap {
  return { ...state, winners: new Map(state.rounds.map((round, index) => [index + 1, round.winner])) };
}

/** The state keeps each round's winner in a Map, which no store can write as JSON. */
export const mapInState = broken('map-in-state', 'roundTrip', 'the state holds a Map', { step: 0, says: /the state after step 0 is not plain JSON: \$\.winners is a Map/ }, {
  setup: (input) => withMap(refbid.setup(input)),
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    return { state: withMap(out.state), events: out.events };
  },
});
