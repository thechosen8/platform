// Public API of @chosen8/conquest-rules (Lanternreach).
//
// Engine-contract mapping for later wrapping:
//   setup    -> createMatch(seed)
//   validate -> validateOrders(state, seat, orders)
//   resolve  -> resolveTide(state, ordersBySeat)
//   view     -> LanternreachView, the full state: the map seed in it is public and pending orders
//               are never in state (specs/008-lanternreach research R1)
//   outcome  -> isOver(state) / ranking(state)
import { createMap, havenOf } from './map.ts';
import { emptyTally } from './resolve.ts';
import { normaliseSeed } from './rng.ts';
import { DEFAULT_PARAMS, SEATS } from './types.ts';
import type { MatchState, RuleParams, ShardState } from './types.ts';

export * from './types.ts';
export type { LanternreachView } from './view.ts';
export { createRng, hashSeed, normaliseSeed } from './rng.ts';
export type { Rng } from './rng.ts';
export type { IncomeBreakdown } from './income.ts';
export {
  HAVEN,
  LEFT_WING,
  RIGHT_WING,
  HEARTH,
  GATE,
  areLinked,
  createMap,
  havenOf,
  heartringId,
  heartringIds,
  homeReachOf,
  isHeartring,
  reachOf,
  reachShardId,
  reachShardIds,
  rotateSeat,
  rotateShard,
} from './map.ts';
export {
  completeReaches,
  heartringCount,
  incomeBreakdown,
  incomeBreakdownOf,
  isBehind,
  incomeFromShards,
  paramsOf,
  incomeOf,
  isAdrift,
  ownedShards,
  rekindleTargets,
  shardCount,
  sparkCount,
} from './income.ts';
export { emptyOrders, normaliseOrders, validateOrders } from './validate.ts';
export { InvalidOrdersError, MatchOverError, braceBonus, defenderStrength, emptyTally, resolveTide } from './resolve.ts';
export { bellAfterTide, bellMultiplier, bellScore, finalBellGlow, isOver, matchTides, ranking, tidesPerBell } from './score.ts';

/**
 * Build a new match: the seeded map and the starting position (Tide 0, no Glow).
 * `params` overrides any tuning numbers (defaults: DEFAULT_PARAMS); they are stored in the state.
 */
export function createMatch(seed: number, params: Partial<RuleParams> = {}): MatchState {
  const p: RuleParams = { ...DEFAULT_PARAMS, ...params };
  const map = createMap(seed);
  const shards: ShardState[] = map.shards.map((def) => ({
    owner: null,
    sparks: def.kind === 'heart' ? p.neutralHeartringSparks : p.neutralReachSparks,
  }));
  for (let seat = 0; seat < SEATS; seat++) {
    shards[havenOf(seat)] = { owner: seat, sparks: p.havenStartSparks };
  }
  return {
    seed: normaliseSeed(seed),
    tide: 0,
    map,
    shards,
    glow: new Array<number>(SEATS).fill(0),
    bells: [],
    params: p,
    tally: emptyTally(),
  };
}

// The prototype definition under engine contract version 1 and its testing hooks (spec 002, Story 5).
export { conquestPrototype } from './game.ts';
export type { LanternreachOptions, LanternreachTypes } from './game.ts';
export { conquestPrototypeTesting } from './testing.ts';
