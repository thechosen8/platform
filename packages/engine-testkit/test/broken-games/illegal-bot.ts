import { broken } from './base.ts';

/** A bot that bids its highest card every round, also after that card has left its hand. */
export const illegalBot = broken('illegal-bot', 'bots', 'a bot answers with a card it no longer holds', { step: 1, says: /bot "stubborn" in seat 2 answered \{"bid":13\} to the decision after step 1; the game refuses it \(CARD_PLAYED\)/ }, {}, {
  stubborn: { label: 'Stubborn', strength: 0, decide: () => ({ bid: 13 }) },
});
