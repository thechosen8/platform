import { refbid } from '@chosen8/refbid-rules';
import type { RefbidAction, RefbidFacts, RefbidState, RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';
import { withBoard } from './key-order.ts';
import type { WithBoard } from './key-order.ts';

/** The first key of the board the state carries (key-order.ts): the leader, as long as nobody stored the state. */
const firstKey = (state: RefbidState): string | null => Object.keys((state as WithBoard).board)[0] ?? null;

const boarded = {
  setup: (input: Parameters<typeof refbid.setup>[0]) => withBoard(refbid.setup(input)),
  resolve(state: RefbidState, batch: Parameters<typeof refbid.resolve>[1], rng: Parameters<typeof refbid.resolve>[2]) {
    const out = refbid.resolve(state, batch, rng);
    return { state: withBoard(out.state), events: out.events };
  },
};

/** `resolve` reads the order of an object's keys in the state it is given. No view shows what it read. */
export const resolveKeyOrder = broken(
  'resolve-key-order', 'roundTrip', 'resolve depends on the order of an object\'s keys in the state',
  { step: 1, says: /after step 1, with the state stored as JSON and read back with its keys in another order, the state differs at \$\.led/ },
  {
    setup: boarded.setup,
    resolve(state, batch, rng) {
      const out = boarded.resolve(state, batch, rng);
      const led: WithBoard & { led: string | null } = { ...out.state, led: firstKey(state) };
      return { state: led, events: out.events };
    },
  },
);

/** The facts name the leader by the first key of that object. */
export const factsKeyOrder = broken(
  'facts-key-order', 'roundTrip', 'the facts depend on the order of an object\'s keys',
  { step: 13, says: /after step 13, with the state stored as JSON and read back with its keys in another order, the facts differ at \$\[0\]\.leader/ },
  {
    ...boarded,
    facts(state, outcome) {
      return refbid.facts!(state, outcome).map((entry) => {
        const led: RefbidFacts & { leader: string | null } = { ...entry, leader: firstKey(state) };
        return led;
      });
    },
  },
);

/** Only the omniscient view names the leader that way: what a replay shows after the match. */
export const omniscientKeyOrder = broken(
  'omniscient-key-order', 'roundTrip', 'the omniscient view depends on the order of an object\'s keys',
  { step: 0, says: /after step 0, with the state stored as JSON and read back with its keys in another order, the view of the omniscient viewer differs at \$\.leader/ },
  {
    ...boarded,
    view(state, viewer) {
      if (viewer !== 'omniscient') return refbid.view(state, viewer);
      const leading: RefbidView & { leader: string | null } = { ...refbid.view(state, viewer), leader: firstKey(state) };
      return leading;
    },
  },
);

/** Every seat's view holds a Map. The state, the events and the outcome are plain. */
export const mapInView = broken(
  'map-in-view', 'roundTrip', 'the view holds a Map',
  { step: 0, says: /the view of seat 0 after step 0 is not plain JSON: \$\.seen is a Map/ },
  {
    view(state, viewer) {
      if (typeof viewer !== 'number') return refbid.view(state, viewer);
      const seeing: RefbidView & { seen: Map<number, boolean> } = { ...refbid.view(state, viewer), seen: new Map() };
      return seeing;
    },
  },
);

/** The omniscient view holds a Map while the match runs, and is plain on the last state. */
export const omniscientMap = broken(
  'omniscient-map', 'roundTrip', 'the omniscient view of a state before the last holds a Map',
  { step: 0, says: /the view of the omniscient viewer after step 0 is not plain JSON: \$\.seen is a Map/ },
  {
    view(state, viewer) {
      if (viewer !== 'omniscient' || state.prize === null) return refbid.view(state, viewer);
      const seeing: RefbidView & { seen: Map<number, boolean> } = { ...refbid.view(state, viewer), seen: new Map() };
      return seeing;
    },
  },
);

/** `setup` reads which option was written first. A store gives the options back in any order. */
export const optionsKeyOrder = broken(
  'options-key-order', 'roundTrip', 'setup depends on the order of the options\' keys',
  { step: 0, says: /set up from options stored as JSON and read back with their keys in another order, the first state differs at \$\.scores\[0\]: 0 against 1/ },
  {
    setup(input) {
      const state = refbid.setup(input);
      return Object.keys(input.options)[0] === 'variant' ? state : { ...state, scores: state.scores.map(() => 1) };
    },
  },
);

/** The schema's output has two keys, and `resolve` takes a bid only when `bid` is the first of them. */
export const actionKeyOrder = broken(
  'action-key-order', 'roundTrip', 'resolve depends on the order of an action\'s keys',
  { step: 1, says: /resolved from a state and a batch read back from JSON with their keys in another order, the events of step 1 differ at/ },
  {
    actionSchema: {
      '~standard': {
        version: 1,
        vendor: 'refbid',
        validate(value) {
          const result = refbid.actionSchema['~standard'].validate(value);
          if (result instanceof Promise || result.issues !== undefined) return result;
          const marked: RefbidAction & { mark: number } = { bid: result.value.bid, mark: 0 };
          return { value: marked };
        },
      },
    },
    resolve: (state, batch, rng) => refbid.resolve(state, batch.filter((move) => Object.keys(move.action)[0] === 'bid'), rng),
  },
);
