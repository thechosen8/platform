// Heuristic bots for Lanternreach, plus a headless bot-match runner.
import {
  SEATS,
  createMatch,
  createRng,
  hashSeed,
  isOver,
  resolveTide,
} from '@chosen8/conquest-rules';
import type { MatchState, Orders, Rng, Seat, TideEvent } from '@chosen8/conquest-rules';
import { strongOrders, weakOrders } from './ladder.ts';
import { decideOrders } from './personality.ts';
import type { Personality, PersonalityName } from './personality.ts';

export { evaluateState, strongOrders, weakOrders } from './ladder.ts';
export type { StrongOptions } from './ladder.ts';
export { PERSONALITIES, hunterOf, MIXED_PERSONALITIES, threatMap, shardValue, planOrders, decideOrders } from './personality.ts';
export type { PersonalityName, Personality } from './personality.ts';

/** Deterministic bot RNG for one decision (so a match can be replayed or resumed from any Tide). */
export function botRng(seed: number, tide: number, seat: Seat): Rng {
  return createRng(hashSeed(seed, tide, seat, 0xb07));
}

/** Any bot: a standard personality (name or weight set) or a ladder bot ('strong' look-ahead, 'weak' naive). */
export type BotKind = Personality | PersonalityName | 'strong' | 'weak';

/** Decide one seat's orders for any bot kind. Always valid orders. */
export function decideBotOrders(state: MatchState, seat: Seat, kind: BotKind, rng: Rng): Orders {
  if (kind === 'strong') return strongOrders(state, seat, rng);
  if (kind === 'weak') return weakOrders(state, seat, rng);
  return decideOrders(state, seat, kind, rng);
}

/** Orders for every seat from bot kinds, using botRng. */
export function botOrders(state: MatchState, personalities: ReadonlyArray<BotKind>): Orders[] {
  const out: Orders[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    const p = personalities[seat] ?? 'balanced';
    out.push(decideBotOrders(state, seat, p, botRng(state.seed, state.tide, seat)));
  }
  return out;
}

/** Callback invoked after each resolved Tide of runBotMatch. */
export type TideObserver = (before: MatchState, orders: Orders[], after: MatchState, events: TideEvent[]) => void;

/** Play a full bot-only match from a seed (or from a given state) and return the final state. */
export function runBotMatch(
  seedOrState: number | MatchState,
  personalities: ReadonlyArray<BotKind>,
  observe?: TideObserver,
): MatchState {
  let state = typeof seedOrState === 'number' ? createMatch(seedOrState) : seedOrState;
  while (!isOver(state)) {
    const orders = botOrders(state, personalities);
    const { state: next, events } = resolveTide(state, orders);
    if (observe) observe(state, orders, next, events);
    state = next;
  }
  return state;
}
// The seat-filling bots as engine `BotDefinition`s (spec 002, Story 5).
export { STAND_IN_BOT, seatBots } from './seats.ts';
