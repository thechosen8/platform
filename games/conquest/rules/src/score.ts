// Bell scoring, end of match and ranking.
import { completeReaches, heartringCount, paramsOf, shardCount, sparkCount } from './income.ts';
import { BELLS, DEFAULT_PARAMS, SEATS, TIDES } from './types.ts';
import type { BellScore, MatchState, Placement, RuleParams, Seat, ShardState } from './types.ts';

/**
 * Score one seat at Bell `bell` (1..8): Glow per shard, bonus per Heartring shard, bonus per complete
 * Reach; the final Bell is multiplied. Under unlit scoring Dim shards score nothing and break the Reach bonus.
 */
export function bellScore(
  shards: readonly ShardState[],
  seat: Seat,
  bell: number,
  previousTotal: number,
  params: RuleParams = DEFAULT_PARAMS,
): BellScore {
  const litOnly = params.unlit !== 'off';
  const owned = shardCount(shards, seat);
  const heart = heartringCount(shards, seat);
  const scoringShards = shardCount(shards, seat, litOnly);
  const scoringHeartring = heartringCount(shards, seat, litOnly);
  const reaches = completeReaches(shards, seat, litOnly);
  const unlitReaches = litOnly ? completeReaches(shards, seat).filter((r) => !reaches.includes(r)) : [];
  const dimShards = owned - shardCount(shards, seat, true);
  const shardGlow = scoringShards * params.shardGlow;
  const heartringGlow = scoringHeartring * params.heartringGlowBonus;
  const reachGlow = reaches.length * params.reachGlowBonus;
  const subtotal = shardGlow + heartringGlow + reachGlow;
  const multiplier = bellMultiplier(params, bell);
  const glow = subtotal * multiplier;
  return {
    seat,
    shards: owned,
    heartring: heart,
    completeReaches: reaches,
    scoringShards,
    scoringHeartring,
    dimShards,
    unlitReaches,
    shardGlow,
    heartringGlow,
    reachGlow,
    subtotal,
    multiplier,
    glow,
    total: previousTotal + glow,
  };
}

/** Tides per Bell of a match (default 2). */
export function tidesPerBell(params: RuleParams): number {
  return params.tidesPerBell ?? TIDES / BELLS;
}

/** Length of a match in Tides: 8 Bells x tidesPerBell (16 by default). */
export function matchTides(params: RuleParams): number {
  return BELLS * tidesPerBell(params);
}

/** Bell number (1..8) that rings after Tide `tide`, or null if none does. */
export function bellAfterTide(params: RuleParams, tide: number): number | null {
  const per = tidesPerBell(params);
  return tide > 0 && tide % per === 0 && tide / per <= BELLS ? tide / per : null;
}

/** Glow multiplier of Bell `bell` (1..8). */
export function bellMultiplier(params: RuleParams, bell: number): number {
  const w = params.bellWeights?.[bell - 1];
  if (w !== undefined) return w;
  return bell === BELLS ? params.finalBellMultiplier : 1;
}

/** True after the last Tide (16 by default) has been resolved. */
export function isOver(state: MatchState): boolean {
  return state.tide >= matchTides(paramsOf(state));
}

/** Glow a seat scored at Bell 8, or 0 if Bell 8 has not rung. */
export function finalBellGlow(state: MatchState, seat: Seat): number {
  const last = state.bells.find((b) => b.bell === BELLS);
  return last?.scores[seat]?.glow ?? 0;
}

/**
 * Placements for all 8 seats, best first. Ordered by total Glow, then Glow at Bell 8,
 * then shards owned, then sparks on the map. Seats tied on all four share the place
 * (competition ranking: 1, 1, 3, ...). Works mid-match too (current standings).
 */
export function ranking(state: MatchState): Placement[] {
  const rows: Placement[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    rows.push({
      seat,
      place: 0,
      glow: state.glow[seat] ?? 0,
      finalBellGlow: finalBellGlow(state, seat),
      shards: shardCount(state.shards, seat),
      sparks: sparkCount(state.shards, seat),
    });
  }
  const cmp = (a: Placement, b: Placement): number =>
    b.glow - a.glow || b.finalBellGlow - a.finalBellGlow || b.shards - a.shards || b.sparks - a.sparks;
  rows.sort((a, b) => cmp(a, b) || a.seat - b.seat);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const prev = rows[i - 1];
    if (!row) continue;
    row.place = prev && cmp(prev, row) === 0 ? prev.place : i + 1;
  }
  return rows;
}
