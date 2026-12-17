// Public API of @chosen8/conquest-rules (Lanternreach).
//
// Engine-contract mapping for later wrapping:
//   setup    -> createMatch(seed)
//   validate -> validateOrders(state, seat, orders)
//   resolve  -> resolveTide(state, ordersBySeat)
//   view     -> LanternreachView, the full state: the map seed in it is public and pending orders
//               are never in state (specs/008-lanternreach research R1)
//   outcome  -> isOver(state) / ranking(state)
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

export { createMatch } from './create.ts';

// The prototype definition under engine contract version 1 and its testing hooks (spec 002, Story 5).
export { conquestPrototype } from './game.ts';
export type { LanternreachOptions, LanternreachTypes } from './game.ts';
export { conquestPrototypeTesting } from './testing.ts';
