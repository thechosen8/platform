import { refbid } from '@chosen8/refbid-rules';
import type { RefbidState, RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

export type WithBoard = RefbidState & { board: Record<string, number> };

/** The scores a second time, as an object written from the highest score down. */
export function withBoard(state: RefbidState): WithBoard {
  const board: Record<string, number> = {};
  const seats = state.scores.map((_, seat) => seat).sort((a, b) => state.scores[b]! - state.scores[a]! || a - b);
  for (const seat of seats) board[`seat${seat}`] = state.scores[seat]!;
  return { ...state, board };
}

/** The view names the leader by reading the first key of that object. */
export const keyOrder = broken('key-order', 'roundTrip', 'the view depends on the order of an object\'s keys', { step: 0, says: /the view of seat 0 differs at \$\.leader: "seat0" against "seat2"/ }, {
  setup: (input) => withBoard(refbid.setup(input)),
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    return { state: withBoard(out.state), events: out.events };
  },
  view(state, viewer) {
    const leading: RefbidView & { leader: string | null } = {
      ...refbid.view(state, viewer), leader: Object.keys((state as WithBoard).board)[0] ?? null,
    };
    return leading;
  },
});
