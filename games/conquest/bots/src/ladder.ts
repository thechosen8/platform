// Skill ladder: a naive `weak` bot and a look-ahead `strong` bot, for measuring skill expression.
import {
  BELLS,
  SEATS,
  SHARD_COUNT,
  SPARK_CAP,
  bellAfterTide,
  bellMultiplier,
  completeReaches,
  createRng,
  defenderStrength,
  emptyOrders,
  hashSeed,
  heartringCount,
  incomeOf,
  isAdrift,
  isOver,
  paramsOf,
  rekindleTargets,
  resolveTide,
  shardCount,
  validateOrders,
} from '@chosen8/conquest-rules';
import type { MatchState, Orders, Rng, Seat, ShardId } from '@chosen8/conquest-rules';
import { PERSONALITIES, decideOrders } from './index.ts';
import type { Personality } from './index.ts';

/**
 * Weak bot: legal but naive. Spends income on random owned shards and makes up to two random
 * drifts of random size, with a slight preference for neutral destinations. Rekindles at random.
 */
export function weakOrders(state: MatchState, seat: Seat, rng: Rng): Orders {
  const orders = emptyOrders();
  if (isOver(state)) return orders;
  if (isAdrift(state, seat)) {
    const t = rekindleTargets(state, seat);
    const pick = t[rng.int(t.length)];
    if (pick !== undefined) orders.rekindle = { shard: pick };
    return orders;
  }
  const owned: ShardId[] = [];
  for (let i = 0; i < SHARD_COUNT; i++) if (state.shards[i]?.owner === seat) owned.push(i);
  const kindle = new Array<number>(SHARD_COUNT).fill(0);
  let budget = incomeOf(state, seat);
  for (let tries = 0; budget > 0 && tries < 40; tries++) {
    const id = owned[rng.int(owned.length)];
    if (id === undefined) break;
    if ((state.shards[id]?.sparks ?? 0) + (kindle[id] ?? 0) < SPARK_CAP) {
      kindle[id] = (kindle[id] ?? 0) + 1;
      budget--;
    }
  }
  for (let i = 0; i < SHARD_COUNT; i++) if ((kindle[i] ?? 0) > 0) orders.kindles.push({ shard: i, count: kindle[i] ?? 0 });
  const used = new Set<ShardId>();
  const drifts = rng.int(3);
  for (let d = 0; d < drifts; d++) {
    const from = owned[rng.int(owned.length)];
    if (from === undefined || used.has(from)) continue;
    const have = (state.shards[from]?.sparks ?? 0) + (kindle[from] ?? 0);
    if (have < 2) continue;
    const links = state.map.shards[from]?.links ?? [];
    const neutral = links.filter((j) => state.shards[j]?.owner === null);
    const pool = neutral.length > 0 && rng.next() < 0.6 ? neutral : links;
    const to = pool[rng.int(pool.length)];
    if (to === undefined) continue;
    used.add(from);
    orders.drifts.push({ from, to, count: 1 + rng.int(have) });
  }
  return validateOrders(state, seat, orders).ok ? orders : { ...orders, drifts: [] };
}

/** Options of the strong bot. */
export interface StrongOptions {
  /** Look-ahead depth in Tides: 1 or 2 (default 2). */
  depth?: number;
}

/** Candidate weight sets the strong bot tries: the three standard personalities plus variations. */
function candidatePersonalities(): Personality[] {
  const { expander, balanced, cautious } = PERSONALITIES;
  return [
    expander,
    balanced,
    cautious,
    { ...expander, name: 'raider', playerMargin: 0, guard: 0.3, defenseShare: 0, wAggression: 1.6 },
    { ...balanced, name: 'lean', defenseShare: 0, maxBraces: 0 },
    { ...cautious, name: 'fortress', maxBraces: 3, braceRatio: 0.6, guard: 1.6 },
    { ...balanced, name: 'heart', wHeart: 2.5, wIncome: 1.2 },
    { ...expander, name: 'reacher', wReach: 2.5, neutralMargin: 0, playerMargin: 2 },
  ];
}

/** Heuristic evaluation of a state for `seat`: banked Glow plus the expected Glow of the coming Bells, income and exposure. */
export function evaluateState(state: MatchState, seat: Seat): number {
  const p = paramsOf(state);
  const litOnly = p.unlit !== 'off';
  const lit = shardCount(state.shards, seat, litOnly);
  const heart = heartringCount(state.shards, seat, litOnly);
  const reaches = completeReaches(state.shards, seat, litOnly).length;
  const bellValue = lit * p.shardGlow + heart * p.heartringGlowBonus + reaches * p.reachGlowBonus;
  // Weight of the remaining Bells (each counts its multiplier).
  let nextBell = BELLS + 1;
  for (let t = state.tide + 1; nextBell > BELLS && t <= state.tide + 8; t++) {
    const b = bellAfterTide(p, t);
    if (b !== null) nextBell = b;
  }
  let remaining = 0;
  for (let b = nextBell; b <= BELLS; b++) remaining += bellMultiplier(p, b);
  const horizon = Math.min(remaining, 3);
  // Exposure: owned shards an adjacent enemy garrison could take next Tide.
  let exposure = 0;
  let sparks = 0;
  for (let i = 0; i < SHARD_COUNT; i++) {
    const s = state.shards[i];
    if (!s || s.owner !== seat) continue;
    sparks += s.sparks;
    let threat = 0;
    for (const j of state.map.shards[i]?.links ?? []) {
      const n = state.shards[j];
      if (n && n.owner !== null && n.owner !== seat) threat = Math.max(threat, n.sparks);
    }
    if (threat > 0 && threat + 2 >= defenderStrength(s.sparks, false)) exposure += 1 + (i >= 40 ? 1 : 0);
  }
  const income = incomeOf(state, seat);
  const mine = (state.glow[seat] ?? 0) + bellValue * horizon + income * 0.8 + sparks * 0.15 - exposure * 0.9;
  // Relative term: the best opponent's banked Glow and holding.
  let best = 0;
  for (let o = 0; o < SEATS; o++) {
    if (o === seat) continue;
    const v = (state.glow[o] ?? 0) + shardCount(state.shards, o, litOnly) * horizon;
    best = Math.max(best, v);
  }
  return mine - 0.25 * best;
}

function predictAll(state: MatchState, seed: number): Orders[] {
  const out: Orders[] = [];
  for (let s = 0; s < SEATS; s++) out.push(decideOrders(state, s, 'balanced', createRng(hashSeed(seed, state.tide, s, 0x9e))));
  return out;
}

/**
 * Strong bot: predicts every opponent with the standard heuristic, generates candidate orders
 * from several weight sets, resolves each through the real reducer one Tide ahead (and a second
 * Tide with everyone playing the standard heuristic when depth is 2), and keeps the candidate
 * with the best evaluation. Always returns valid orders.
 */
export function strongOrders(state: MatchState, seat: Seat, rng: Rng, options: StrongOptions = {}): Orders {
  if (isOver(state)) return emptyOrders();
  const depth = options.depth ?? 2;
  const seed = hashSeed(state.seed, state.tide, seat, 0x5707);
  const predicted = predictAll(state, seed);
  const seen = new Set<string>();
  let best: Orders | null = null;
  let bestScore = -Infinity;
  for (const p of candidatePersonalities()) {
    const cand = decideOrders(state, seat, p, rng);
    const key = JSON.stringify(cand);
    if (seen.has(key)) continue;
    seen.add(key);
    const all = predicted.slice();
    all[seat] = cand;
    let next = resolveTide(state, all).state;
    if (depth >= 2 && !isOver(next)) next = resolveTide(next, predictAll(next, seed + 1)).state;
    const score = evaluateState(next, seat) + rng.next() * 1e-6;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best ?? emptyOrders();
}
