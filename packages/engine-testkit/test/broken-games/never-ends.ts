import { CARDS, refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** After the thirteenth round the cards are dealt again, so `decision` never returns null. */
export const neverEnds = broken('never-ends', 'termination', 'the match never ends', { step: 13, says: /still running after maxSteps \(13\) steps/ }, {
  resolve(state, batch, rng) {
    const out = refbid.resolve(state, batch, rng);
    if (out.state.prize !== null) return out;
    const cards = Array.from({ length: CARDS }, (_, index) => index + 1);
    const prizes = rng.shuffle(cards);
    return {
      state: { ...out.state, prize: prizes[0]!, deck: prizes.slice(1), hands: out.state.hands.map(() => [...cards]) },
      events: out.events,
    };
  },
});

/** The game is right but says it is one step shorter than it is, so its last step is one too many. */
export const maxStepsShort = broken('max-steps-short', 'termination', 'maxSteps is one below what a match needs', { step: 12, says: /still running after maxSteps \(12\) steps/ }, {
  maxSteps: (setup) => refbid.maxSteps(setup) - 1,
});
