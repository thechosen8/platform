// Building a new match.
import { createMap, havenOf } from './map.ts';
import { emptyTally } from './resolve.ts';
import { normaliseSeed } from './rng.ts';
import { DEFAULT_PARAMS, SEATS } from './types.ts';
import type { MatchState, RuleParams, ShardState } from './types.ts';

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
