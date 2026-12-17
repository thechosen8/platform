// The deliberately broken copies of refbid (spec SC-003): each must fail exactly the property it
// names and no other. The first eleven are the ones tasks.md T026 lists. The twelfth gives the
// resume property a copy of its own, and the thirteenth is one that only generated actions find.
// The rest each stand for one check of the kit that no other copy reaches: with that check taken
// out of the kit, the copy passes and its test fails. The last eight are for the hidden batches
// (tasks T052): a `card` event sent to all, which only a varied batch shows, and seven more checks.
import type { BrokenGame } from './base.ts';
import { changesArgument } from './changes-argument.ts';
import { clockInEvent, clockInView } from './clock-outside-state.ts';
import { defaultActionIllegal, defaultActionThrows } from './default-action.ts';
import { duplicatePlaces } from './duplicate-places.ts';
import {
  batchIsIllegal, batchIsTheBatch, batchOffSchema, batchOfOtherSeats, cardToAll, decisionShowsBids, spectatorViewShowsBids, viewShowsBids,
} from './hidden-batch.ts';
import { illegalBot } from './illegal-bot.ts';
import { keyOrder } from './key-order.ts';
import { decisionShowsDeck, eventShowsNextPrize, leaksToSpectator, nextDecisionShowsDeck, variantIsTheState } from './leaks-in-other-ways.ts';
import { leaksNextPrize } from './leaks-next-prize.ts';
import { mapInState } from './map-in-state.ts';
import { maxStepsShort, neverEnds } from './never-ends.ts';
import { readsClock } from './reads-clock.ts';
import { remembersTable } from './remembers-table.ts';
import { secretFirstBidder } from './secret-first-bidder.ts';
import { silentBot } from './silent-bot.ts';
import { actionKeyOrder, factsKeyOrder, mapInView, omniscientKeyOrder, omniscientMap, optionsKeyOrder, resolveKeyOrder } from './stored-and-read-back.ts';
import { unseededRandom } from './unseeded-random.ts';
import { validateThrowsOnText } from './validate-throws-on-text.ts';
import { validateThrows } from './validate-throws.ts';

export type { BrokenGame } from './base.ts';

export const brokenGames: readonly BrokenGame[] = [
  leaksNextPrize, readsClock, unseededRandom, mapInState, neverEnds, duplicatePlaces, validateThrows,
  illegalBot, secretFirstBidder, changesArgument, keyOrder, remembersTable, validateThrowsOnText,
  defaultActionIllegal, defaultActionThrows, clockInEvent, clockInView, leaksToSpectator, decisionShowsDeck, nextDecisionShowsDeck,
  eventShowsNextPrize, variantIsTheState, resolveKeyOrder, factsKeyOrder, omniscientKeyOrder, mapInView, omniscientMap, optionsKeyOrder,
  actionKeyOrder, silentBot, maxStepsShort,
  cardToAll, viewShowsBids, spectatorViewShowsBids, decisionShowsBids, batchIsTheBatch, batchIsIllegal, batchOffSchema, batchOfOtherSeats,
];
