import { broken } from './base.ts';

/** A bot that bids its highest card every round, also after that card has left its hand. */
export const illegalBot = broken('illegal-bot', 'bots', 'a bot answers with a card it no longer holds', {}, {
  stubborn: { label: 'Stubborn', strength: 0, decide: () => ({ bid: 13 }) },
});
