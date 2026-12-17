// The seat-filling bots as the engine's `BotDefinition`s, for the registry entry of the prototype
// definition (spec 002, Story 5; engine contract, section 11). Each is one of the personalities,
// decided by `decideOrders` from the seat's view with the random source the host hands it; the
// core's own bot generator (`botRng`) plays no part on the platform.

import type { BotDefinition } from '@chosen8/engine';
import type { LanternreachTypes } from '@chosen8/conquest-rules';
import { decideOrders } from './personality.ts';
import type { PersonalityName } from './personality.ts';

function seatBot(personality: PersonalityName, label: string, strength: number): BotDefinition<LanternreachTypes> {
  return Object.freeze<BotDefinition<LanternreachTypes>>({
    label,
    strength,
    decide(view, seat, rng) {
      return decideOrders(view, seat, personality, rng);
    },
  });
}

/**
 * The three bots that fill seats. `strength` only orders them in a lobby: they are tuned to be
 * about even, and the order is that of their win rates in the tuning record of RULES.md (draft 3,
 * after the retune: expander 13.4%, cautious 12.7%, balanced 11.4% of the seats played).
 */
export const seatBots: Readonly<Record<'expander' | 'balanced' | 'cautious', BotDefinition<LanternreachTypes>>> = Object.freeze({
  expander: seatBot('expander', 'Expander', 3),
  balanced: seatBot('balanced', 'Balanced', 1),
  cautious: seatBot('cautious', 'Cautious', 2),
});

/** The bot that plays for an absent player and takes over a seat that was left (specs/008-lanternreach FR-007). */
export const STAND_IN_BOT = 'balanced';
