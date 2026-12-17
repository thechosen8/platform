// The deliberately broken copies of refbid (spec SC-003): each must fail exactly the property it
// names and no other. The first eleven are the ones tasks.md T026 lists. The twelfth gives the
// resume property a copy of its own, and the thirteenth is one that only generated actions find.
import type { BrokenGame } from './base.ts';
import { changesArgument } from './changes-argument.ts';
import { duplicatePlaces } from './duplicate-places.ts';
import { illegalBot } from './illegal-bot.ts';
import { keyOrder } from './key-order.ts';
import { leaksNextPrize } from './leaks-next-prize.ts';
import { mapInState } from './map-in-state.ts';
import { neverEnds } from './never-ends.ts';
import { readsClock } from './reads-clock.ts';
import { remembersTable } from './remembers-table.ts';
import { secretFirstBidder } from './secret-first-bidder.ts';
import { unseededRandom } from './unseeded-random.ts';
import { validateThrowsOnText } from './validate-throws-on-text.ts';
import { validateThrows } from './validate-throws.ts';

export type { BrokenGame } from './base.ts';

export const brokenGames: readonly BrokenGame[] = [
  leaksNextPrize, readsClock, unseededRandom, mapInState, neverEnds, duplicatePlaces, validateThrows,
  illegalBot, secretFirstBidder, changesArgument, keyOrder, remembersTable, validateThrowsOnText,
];
