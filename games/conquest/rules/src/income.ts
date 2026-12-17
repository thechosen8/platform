// Income, ownership queries, Adrift and Rekindle targets.
import { heartringIds, reachShardIds } from './map.ts';
import { DEFAULT_PARAMS, REACHES, SHARD_COUNT } from './types.ts';
import type { MatchState, RuleParams, Seat, ShardId, ShardState } from './types.ts';

/** The rule parameters of a state (DEFAULT_PARAMS for states created before params existed). */
export function paramsOf(state: MatchState): RuleParams {
  return state.params ?? DEFAULT_PARAMS;
}

/** Ids of the shards a seat owns, ascending. */
export function ownedShards(shards: readonly ShardState[], seat: Seat): ShardId[] {
  const out: ShardId[] = [];
  for (let i = 0; i < shards.length; i++) if (shards[i]?.owner === seat) out.push(i);
  return out;
}

/** Number of shards a seat owns. With `litOnly`, Dim (0-spark) shards are not counted. */
export function shardCount(shards: readonly ShardState[], seat: Seat, litOnly = false): number {
  let n = 0;
  for (const s of shards) if (s.owner === seat && (!litOnly || s.sparks > 0)) n++;
  return n;
}

/** Number of Heartring shards a seat owns. With `litOnly`, Dim shards are not counted. */
export function heartringCount(shards: readonly ShardState[], seat: Seat, litOnly = false): number {
  let n = 0;
  for (const id of heartringIds()) {
    const s = shards[id];
    if (s?.owner === seat && (!litOnly || s.sparks > 0)) n++;
  }
  return n;
}

/** Reach indices (any Reach, not only home) whose 5 shards the seat all owns (and, with `litOnly`, all lit). */
export function completeReaches(shards: readonly ShardState[], seat: Seat, litOnly = false): number[] {
  const out: number[] = [];
  for (let r = 0; r < REACHES; r++) {
    if (
      reachShardIds(r).every((id) => {
        const s = shards[id];
        return s?.owner === seat && (!litOnly || s.sparks > 0);
      })
    ) {
      out.push(r);
    }
  }
  return out;
}

/** Total sparks a seat has on the map. */
export function sparkCount(shards: readonly ShardState[], seat: Seat): number {
  let n = 0;
  for (const s of shards) if (s.owner === seat) n += s.sparks;
  return n;
}

/** Income of a seat split into its parts. */
export interface IncomeBreakdown {
  /** Base income (also the Adrift allowance). */
  base: number;
  /** Shards counted toward income (all owned, or lit only under 'glow-and-income'). */
  countedShards: number;
  /** floor(countedShards / incomeDivisor). */
  fromShards: number;
  /** Complete Reaches counted toward income. */
  completeReaches: number;
  /** completeReaches x reach income bonus. */
  fromReaches: number;
  /** Heartring shards counted toward income. */
  heartring: number;
  /** heartring x Heartring income bonus. */
  fromHeartring: number;
  /** Catch-up income (catchUpIncome when the seat is in the bottom half of the Glow table, else 0). */
  catchUp: number;
  /** Total income. */
  total: number;
}

/** Income breakdown from a shard array and params; `behind` = the seat qualifies for catch-up income (see isBehind). */
export function incomeBreakdown(
  shards: readonly ShardState[],
  seat: Seat,
  params: RuleParams = DEFAULT_PARAMS,
  behind = false,
): IncomeBreakdown {
  const lit = params.unlit === 'glow-and-income';
  const countedShards = shardCount(shards, seat, lit);
  const reaches = completeReaches(shards, seat, lit).length;
  const heart = heartringCount(shards, seat, lit);
  const fromShards = Math.floor(countedShards / params.incomeDivisor);
  const fromReaches = params.reachIncomeBonus * reaches;
  const fromHeartring = params.heartringIncomeBonus * heart;
  const catchUp = behind ? params.catchUpIncome : 0;
  return {
    base: params.baseIncome,
    countedShards,
    fromShards,
    completeReaches: reaches,
    fromReaches,
    heartring: heart,
    fromHeartring,
    catchUp,
    total: params.baseIncome + fromShards + fromReaches + fromHeartring + catchUp,
  };
}

/** Income from a shard array: base + floor(shards / divisor) + bonus per complete Reach + bonus per Heartring shard. */
export function incomeFromShards(shards: readonly ShardState[], seat: Seat, params: RuleParams = DEFAULT_PARAMS, behind = false): number {
  return incomeBreakdown(shards, seat, params, behind).total;
}

/** Income breakdown of a seat for the coming Tide (catch-up included when it applies). */
export function incomeBreakdownOf(state: MatchState, seat: Seat): IncomeBreakdown {
  return incomeBreakdown(state.shards, seat, paramsOf(state), isBehind(state, seat) && !isAdrift(state, seat));
}

/** Income of a seat for the coming Tide. An Adrift guild gets exactly the base income (its Rekindle force). */
export function incomeOf(state: MatchState, seat: Seat): number {
  return incomeBreakdownOf(state, seat).total;
}

/** True when the seat owns no shard. */
export function isAdrift(state: MatchState, seat: Seat): boolean {
  return shardCount(state.shards, seat) === 0;
}

/**
 * Shards an Adrift seat may Rekindle on: any neutral shard, or any shard of its home Reach
 * holding 2 sparks or fewer. If none qualifies, the home-Reach shards with the fewest sparks.
 * Returned ascending. (Computed regardless of whether the seat is actually Adrift.)
 */
export function rekindleTargets(state: MatchState, seat: Seat): ShardId[] {
  const home = reachShardIds(seat);
  const out: ShardId[] = [];
  for (let i = 0; i < SHARD_COUNT; i++) {
    const s = state.shards[i];
    if (!s) continue;
    if (s.owner === null || (home.includes(i) && s.sparks <= 2)) out.push(i);
  }
  if (out.length > 0) return out;
  let min = Infinity;
  for (const id of home) min = Math.min(min, state.shards[id]?.sparks ?? Infinity);
  return home.filter((id) => state.shards[id]?.sparks === min);
}

/** True when the seat's total Glow is below the 4th-highest total (bottom half of the table) after at least one Bell. */
export function isBehind(state: MatchState, seat: Seat): boolean {
  if (state.bells.length === 0) return false;
  const sorted = [...state.glow].sort((a, b) => b - a);
  return (state.glow[seat] ?? 0) < (sorted[3] ?? 0);
}
