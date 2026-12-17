import { refbid } from '@chosen8/refbid-rules';
import type { RefbidState, RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';
import type { Testing } from './base.ts';

/** The state with two cards of the face-down deck in each other's place. */
function swapped(state: RefbidState, one: number, other: number): RefbidState {
  const deck = [...state.deck];
  deck[one] = state.deck[other]!;
  deck[other] = state.deck[one]!;
  return { ...state, deck };
}

/** Only the spectator is shown the next prize. */
export const leaksToSpectator = broken(
  'leaks-to-spectator', 'nonInterference', 'the spectator\'s view shows the next prize of the face-down deck',
  { step: 1, says: /hidden from the spectator through step 1, but its view after that step differs at \$\.nextPrize/ },
  {
    view(state, viewer) {
      if (viewer !== 'spectator') return refbid.view(state, viewer);
      const leaking: RefbidView & { nextPrize: number | null } = { ...refbid.view(state, viewer), nextPrize: state.deck[0] ?? null };
      return leaking;
    },
  },
);

/** The last two prizes of the deck change places: nothing the next step turns up. */
const lastTwo: Testing = {
  hiddenVariant: (state) => (state.prize === null || state.deck.length < 2
    ? null : { state: swapped(state, state.deck.length - 1, state.deck.length - 2), throughNextStep: false }),
};

/** The time a decision allows depends on the last prize of the deck, so the open decision gives it away. */
export const decisionShowsDeck = broken(
  'decision-shows-deck', 'nonInterference', 'the open decision depends on a face-down prize',
  { step: 0, says: /the decision after step 0 tells the state from the hidden variant of seat 0: it differs at \$\.turnMs/ },
  {
    decision(state) {
      const open = refbid.decision(state);
      return open === null ? null : { ...open, turnMs: 30_000 + (state.deck[state.deck.length - 1] ?? 0) };
    },
  },
  {},
  lastTwo,
);

/** The second and third prize change places: the next sealed step turns up neither, and moves one to the top. */
const secondAndThird: Testing = {
  hiddenVariant: (state) => (state.prize === null || state.deck.length < 3 ? null : { state: swapped(state, 1, 2), throughNextStep: true }),
};

/** The time a decision allows depends on the top prize of the deck, which the decision after a reveal gives away. */
export const nextDecisionShowsDeck = broken(
  'next-decision-shows-deck', 'nonInterference', 'the decision after a step depends on a face-down prize',
  { step: 1, says: /hidden from seat 0 through step 1, but the decision after that step differs at \$\.turnMs/ },
  {
    decision(state) {
      const open = refbid.decision(state);
      return open === null ? null : { ...open, turnMs: 30_000 + (state.deck[0] ?? 0) };
    },
  },
  {},
  secondAndThird,
);

/** A step that turns up a prize also tells everyone the one after it. No view shows it. */
export const eventShowsNextPrize = broken(
  'event-shows-next-prize', 'nonInterference', 'an event to all names the prize on top of the face-down deck',
  { step: 1, says: /hidden from seat 0 through step 1, but the events of that step sent to seat 0 differ at/ },
  {
    resolve(state, batch, rng) {
      const out = refbid.resolve(state, batch, rng);
      const turned = out.state.rounds.length > state.rounds.length;
      return turned ? { state: out.state, events: [...out.events, { to: 'all', data: { type: 'prize', round: 99, prize: out.state.deck[0] ?? 0 } }] } : out;
    },
  },
  {},
  secondAndThird,
);

/** The game is right; its testing hook hands back the state it was given. */
export const variantIsTheState = broken(
  'variant-is-the-state', 'nonInterference', 'hiddenVariant returns a state equal to the real one',
  { step: 0, says: /hiddenVariant gave seat 0 the state itself after step 0/ },
  {},
  {},
  { hiddenVariant: (state) => (state.prize === null ? null : { state: { ...state }, throughNextStep: false }) },
);
