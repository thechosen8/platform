// Heuristic bots for Lanternreach, plus a headless bot-match runner.
import {
  MAX_DRIFT_AND_BRACE,
  SEATS,
  SHARD_COUNT,
  SPARK_CAP,
  createMatch,
  createRng,
  defenderStrength,
  emptyOrders,
  hashSeed,
  incomeOf,
  isAdrift,
  isHeartring,
  isOver,
  paramsOf,
  bellAfterTide,
  reachOf,
  reachShardIds,
  rekindleTargets,
  resolveTide,
  validateOrders,
} from '@chosen8/conquest-rules';
import type { LanternreachView, MatchState, Orders, Rng, Seat, ShardId, TideEvent } from '@chosen8/conquest-rules';
import { strongOrders, weakOrders } from './ladder.ts';

export { evaluateState, strongOrders, weakOrders } from './ladder.ts';
export type { StrongOptions } from './ladder.ts';

/** Names of the built-in personalities. `turtle` is a deliberate weak strategy for the simulator only. */
export type PersonalityName = 'expander' | 'balanced' | 'cautious' | 'turtle';

/** The weight set that defines a bot personality. */
export interface Personality {
  name: string;
  /** Extra sparks sent over the minimum needed to beat a neutral defender. */
  neutralMargin: number;
  /** Extra sparks sent over the minimum needed to beat a player's defender (they may kindle or brace). */
  playerMargin: number;
  /** Whether the bot attacks shards owned by other guilds. */
  attackPlayers: boolean;
  /** Share of the adjacent enemy threat a shard keeps at home when sending sparks away (1 = enough to hold). */
  guard: number;
  /** Share of income reserved for defensive kindling before attacking (0..1). */
  defenseShare: number;
  /** Maximum Brace orders per Tide. */
  maxBraces: number;
  /** Brace a shard when threat >= its sparks x this ratio (lower braces more eagerly). */
  braceRatio: number;
  /** Value weights. */
  wGlow: number;
  wIncome: number;
  wReach: number;
  wHeart: number;
  /** Multiplier on a target's value when it belongs to another guild. */
  wAggression: number;
  /**
   * Weight for keeping shards lit (0..1) when the match uses unlit scoring: share of Dim shards
   * relit each Tide (all of them before a Bell when above 0), and above 0 the bot keeps 1 spark
   * on a shard instead of stripping it bare. Ignored when unlit scoring is off.
   */
  wLit: number;
  /**
   * Simulator only (the forced-Adrift scenario): a guild this bot hunts. The value of every shard
   * that guild owns, and of every shard of its home Reach, is multiplied by `weight`.
   */
  prey?: { seat: Seat; weight: number };
}

/**
 * Built-in personalities.
 *
 * The three seat-filling ones are tuned toward even strength (specs/008-lanternreach T077). Under
 * RULES.md draft 3 the cautious bot first won about 6% of its seats against 17% for the expander;
 * its guard (1.3) and its habit of bracing whenever a neighbour matched its sparks (braceRatio 1)
 * tied up income. With guard 1 and braceRatio 1.1 (brace only when outnumbered) the three win
 * between 11% and 14%. Numbers: tools/sim/conquest/reports/.
 */
export const PERSONALITIES: Readonly<Record<PersonalityName, Personality>> = {
  expander: {
    name: 'expander',
    neutralMargin: 0,
    playerMargin: 1,
    attackPlayers: true,
    guard: 0.6,
    defenseShare: 0.2,
    maxBraces: 0,
    braceRatio: 2,
    wGlow: 1,
    wIncome: 1,
    wReach: 1.2,
    wHeart: 1,
    wAggression: 1.1,
    wLit: 0.5,
  },
  balanced: {
    name: 'balanced',
    neutralMargin: 1,
    playerMargin: 2,
    attackPlayers: true,
    guard: 1,
    defenseShare: 0.4,
    maxBraces: 1,
    braceRatio: 1.2,
    wGlow: 1,
    wIncome: 0.8,
    wReach: 1,
    wHeart: 1.2,
    wAggression: 1,
    wLit: 1,
  },
  cautious: {
    name: 'cautious',
    neutralMargin: 1,
    playerMargin: 3,
    attackPlayers: true,
    guard: 1,
    defenseShare: 0.7,
    maxBraces: 2,
    braceRatio: 1.1,
    wGlow: 1,
    wIncome: 0.6,
    wReach: 1.3,
    wHeart: 0.8,
    wAggression: 0.8,
    wLit: 1,
  },
  turtle: {
    name: 'turtle',
    neutralMargin: 1,
    playerMargin: 99,
    attackPlayers: false,
    guard: 2,
    defenseShare: 1,
    maxBraces: 3,
    braceRatio: 0,
    wGlow: 1,
    wIncome: 0.5,
    wReach: 1,
    wHeart: 0.5,
    wAggression: 0,
    wLit: 1,
  },
};

/**
 * Simulator only: an expander that hunts one guild, used to force guilds Adrift so that Rekindle
 * and re-entry get exercised (standard bots almost never lose their last shard). It does not
 * spend income on relighting Dim shards, which leaves more for the hunt.
 */
export function hunterOf(prey: Seat): Personality {
  return { ...PERSONALITIES.expander, name: 'hunter', wLit: 0, prey: { seat: prey, weight: 50 } };
}

/** Personalities used for normal bot seats (turtle excluded). */
export const MIXED_PERSONALITIES: readonly PersonalityName[] = ['expander', 'balanced', 'cautious'];

function resolvePersonality(p: Personality | PersonalityName): Personality {
  return typeof p === 'string' ? PERSONALITIES[p] : p;
}

/** Largest enemy (other guild) garrison one link away from each shard. Neutral shards never move. */
export function threatMap(state: MatchState, seat: Seat): number[] {
  const out = new Array<number>(SHARD_COUNT).fill(0);
  for (let i = 0; i < SHARD_COUNT; i++) {
    let t = 0;
    for (const j of state.map.shards[i]?.links ?? []) {
      const s = state.shards[j];
      if (s && s.owner !== null && s.owner !== seat) t = Math.max(t, s.sparks);
    }
    out[i] = t;
  }
  return out;
}

/** Heuristic value of owning shard `id` for `seat`: Glow, income and progress toward completing its Reach. */
export function shardValue(state: MatchState, seat: Seat, id: ShardId, p: Personality): number {
  const rp = paramsOf(state);
  let v = p.wGlow * rp.shardGlow + p.wIncome / rp.incomeDivisor;
  if (isHeartring(id)) v += p.wHeart * rp.heartringGlowBonus + p.wIncome * rp.heartringIncomeBonus;
  const reach = reachOf(id);
  if (reach !== null) {
    const ids = reachShardIds(reach);
    let mine = 0;
    for (const r of ids) if (r !== id && state.shards[r]?.owner === seat) mine++;
    v += p.wReach * (mine / 4) * 1.5;
    if (mine === 4) v += p.wReach * (rp.reachGlowBonus + rp.reachIncomeBonus);
  }
  return v;
}

/**
 * Plan orders without the safety net. Exported for tests (they assert the raw plan is always valid).
 * Reads only the view; deterministic given the view, seat, personality and the rng sequence.
 */
export function planOrders(state: LanternreachView, seat: Seat, personality: Personality | PersonalityName, rng: Rng): Orders {
  const p = resolvePersonality(personality);
  const orders = emptyOrders();
  if (isOver(state)) return orders;
  const jitter = (): number => rng.next() * 1e-3;

  if (isAdrift(state, seat)) {
    // Rekindle on the weakest qualifying shard; value and rng break ties.
    let best: ShardId | null = null;
    let bestScore = -Infinity;
    for (const id of rekindleTargets(state, seat)) {
      const s = state.shards[id];
      if (!s) continue;
      const score = -defenderStrength(s.sparks, false) * 10 + shardValue(state, seat, id, p) + jitter();
      if (score > bestScore) {
        bestScore = score;
        best = id;
      }
    }
    if (best !== null) orders.rekindle = { shard: best };
    return orders;
  }

  const map = state.map;
  const owner = (id: ShardId): Seat | null => state.shards[id]?.owner ?? null;
  const rp = paramsOf(state);
  const unlitOn = rp.unlit !== 'off' && p.wLit > 0;
  const litFloor = unlitOn ? 1 : 0;
  const income = incomeOf(state, seat);
  let budget = income;
  let actions = 0;
  const sparks = state.shards.map((s) => s.sparks);
  const kindle = new Array<number>(SHARD_COUNT).fill(0);
  const braced = new Array<boolean>(SHARD_COUNT).fill(false);
  const threat = threatMap(state, seat);
  const owned: ShardId[] = [];
  for (let i = 0; i < SHARD_COUNT; i++) if (owner(i) === seat) owned.push(i);
  const value = new Array<number>(SHARD_COUNT).fill(0);
  for (let i = 0; i < SHARD_COUNT; i++) value[i] = shardValue(state, seat, i, p);

  const addKindle = (id: ShardId, n: number): number => {
    // The cap applies to the shard's sparks before drifts plus everything kindled on it.
    const room = SPARK_CAP - (state.shards[id]?.sparks ?? 0) - (kindle[id] ?? 0);
    const k = Math.max(0, Math.min(n, room, budget));
    if (k > 0) {
      sparks[id] = (sparks[id] ?? 0) + k;
      kindle[id] = (kindle[id] ?? 0) + k;
      budget -= k;
    }
    return k;
  };

  // Phase 1: defend threatened shards (kindle up to a guarded level, brace the hottest).
  const threatened = owned
    .filter((id) => (threat[id] ?? 0) > 0)
    .map((id) => ({ id, prio: (value[id] ?? 0) * (threat[id] ?? 0) + jitter() }))
    .sort((a, b) => b.prio - a.prio);
  let defenseBudget = Math.floor(income * p.defenseShare);
  for (const { id } of threatened) {
    if (defenseBudget <= 0) break;
    const want = Math.ceil((threat[id] ?? 0) * p.guard) - (sparks[id] ?? 0);
    if (want <= 0) continue;
    const k = addKindle(id, Math.min(want, defenseBudget));
    defenseBudget -= k;
  }
  const braceCandidates = threatened
    .filter(({ id }) => (threat[id] ?? 0) >= (sparks[id] ?? 0) * p.braceRatio && (sparks[id] ?? 0) >= 1)
    .sort((a, b) => b.prio - a.prio);
  let braces = 0;
  for (const { id } of braceCandidates) {
    if (braces >= p.maxBraces || actions >= MAX_DRIFT_AND_BRACE || budget < rp.braceCost) break;
    braced[id] = true;
    orders.braces.push({ shard: id });
    budget -= rp.braceCost;
    actions++;
    braces++;
  }

  // Sparks a shard should keep at home against threats other than `except`.
  const keepAt = (id: ShardId, except: ShardId): number => {
    let t = 0;
    for (const j of map.shards[id]?.links ?? []) {
      if (j === except) continue;
      const s = state.shards[j];
      if (s && s.owner !== null && s.owner !== seat) t = Math.max(t, s.sparks);
    }
    return Math.max(litFloor, Math.ceil(t * p.guard));
  };

  // Phase 1b: relight Dim shards under unlit scoring (all of them before a Bell).
  if (unlitOn) {
    const dim = owned
      .filter((id) => (sparks[id] ?? 0) === 0)
      .map((id) => ({ id, prio: (value[id] ?? 0) + jitter() }))
      .sort((a, b) => b.prio - a.prio);
    const bellNext = bellAfterTide(rp, state.tide + 1) !== null;
    const n = bellNext ? dim.length : Math.round(dim.length * p.wLit);
    for (const { id } of dim.slice(0, n)) addKindle(id, 1);
  }

  // Phase 2: attacks on linked shards, best value per spark first.
  const targets: Array<{ id: ShardId; need: number; score: number }> = [];
  for (let t = 0; t < SHARD_COUNT; t++) {
    const o = owner(t);
    if (o === seat) continue;
    if (o !== null && !p.attackPlayers) continue;
    const links = map.shards[t]?.links ?? [];
    if (!links.some((j) => owner(j) === seat)) continue;
    const def = defenderStrength(state.shards[t]?.sparks ?? 0, false);
    const need = def + 1 + (o === null ? p.neutralMargin : p.playerMargin);
    const hunted = p.prey !== undefined && (o === p.prey.seat || reachOf(t) === p.prey.seat);
    const v = (value[t] ?? 0) * (o === null ? 1 : p.wAggression) * (hunted ? (p.prey?.weight ?? 1) : 1);
    targets.push({ id: t, need, score: v / need + jitter() });
  }
  targets.sort((a, b) => b.score - a.score);
  const used = new Set<string>();
  for (const tg of targets) {
    if (actions >= MAX_DRIFT_AND_BRACE) break;
    const sources = (map.shards[tg.id]?.links ?? [])
      .filter((j) => owner(j) === seat && !braced[j] && !used.has(`${j}>${tg.id}`))
      .map((j) => ({ id: j, spare: Math.max(0, (sparks[j] ?? 0) - keepAt(j, tg.id)) }))
      .sort((a, b) => b.spare - a.spare || a.id - b.id);
    // Simulate: take spare sparks from up to the free action slots, kindling on the first source if short.
    const slots = MAX_DRIFT_AND_BRACE - actions;
    const picked: Array<{ id: ShardId; send: number }> = [];
    let total = 0;
    for (const src of sources) {
      if (picked.length >= slots || total >= tg.need) break;
      if (src.spare <= 0) continue;
      const send = Math.min(src.spare, tg.need - total);
      picked.push({ id: src.id, send });
      total += send;
    }
    let extra = 0;
    let kindleOn: ShardId | null = null;
    if (total < tg.need) {
      const short = tg.need - total;
      const first = picked[0]?.id ?? (picked.length < slots ? sources[0]?.id : undefined);
      if (first === undefined) continue;
      const room = SPARK_CAP - (state.shards[first]?.sparks ?? 0) - (kindle[first] ?? 0);
      if (short > budget || short > room) continue;
      extra = short;
      kindleOn = first;
    }
    if (kindleOn !== null) {
      addKindle(kindleOn, extra);
      const existing = picked.find((x) => x.id === kindleOn);
      if (existing) existing.send += extra;
      else picked.push({ id: kindleOn, send: extra });
    }
    for (const pk of picked) {
      orders.drifts.push({ from: pk.id, to: tg.id, count: pk.send });
      sparks[pk.id] = (sparks[pk.id] ?? 0) - pk.send;
      used.add(`${pk.id}>${tg.id}`);
      actions++;
    }
  }

  // Phase 2b: a Bell toll that can dim shards (toll from 1) would leave shards at 1 Dim after the Bell;
  // top them up to 2 so they stay lit (and keep Footing) for the next Tides.
  if (p.wLit > 0 && rp.bellTollFrom === 1 && bellAfterTide(rp, state.tide + 1) !== null) {
    const low = owned
      .filter((id) => (sparks[id] ?? 0) === rp.bellTollAmount)
      .map((id) => ({ id, prio: (value[id] ?? 0) + jitter() }))
      .sort((x, y) => y.prio - x.prio);
    for (const { id } of low) addKindle(id, 1);
  }

  // Phase 3: spend leftover income on frontier shards (most threatened, then most useful for next attacks).
  if (budget > 0) {
    const frontier = owned
      .filter((id) => (map.shards[id]?.links ?? []).some((j) => owner(j) !== seat))
      .map((id) => ({
        id,
        prio: (threat[id] ?? 0) - (sparks[id] ?? 0) * 0.5 + (value[id] ?? 0) * 0.1 + jitter(),
      }))
      .sort((a, b) => b.prio - a.prio);
    for (const { id } of frontier) {
      if (budget <= 0) break;
      addKindle(id, budget);
    }
    if (budget > 0) {
      for (const id of owned) {
        if (budget <= 0) break;
        addKindle(id, budget);
      }
    }
  }

  // Phase 4: move interior sparks toward the frontier with spare action slots.
  if (actions < MAX_DRIFT_AND_BRACE) {
    const dist = frontierDistance(state, seat);
    for (const id of owned) {
      if (actions >= MAX_DRIFT_AND_BRACE) break;
      const d = dist[id] ?? 0;
      if (d <= 0 || braced[id]) continue;
      const movable = (sparks[id] ?? 0) - litFloor;
      if (movable < 2) continue;
      let to: ShardId | null = null;
      for (const j of map.shards[id]?.links ?? []) {
        if (owner(j) === seat && (dist[j] ?? 99) < d && !used.has(`${id}>${j}`)) {
          if (to === null || (sparks[j] ?? 0) < (sparks[to] ?? 0)) to = j;
        }
      }
      if (to === null) continue;
      orders.drifts.push({ from: id, to, count: movable });
      sparks[id] = (sparks[id] ?? 0) - movable;
      used.add(`${id}>${to}`);
      actions++;
    }
  }

  for (let i = 0; i < SHARD_COUNT; i++) {
    const k = kindle[i] ?? 0;
    if (k > 0) orders.kindles.push({ shard: i, count: k });
  }
  return orders;
}

/** Link distance from each owned shard to the nearest shard not owned by `seat` (0 for frontier shards' neighbours). */
function frontierDistance(state: MatchState, seat: Seat): number[] {
  const dist = new Array<number>(SHARD_COUNT).fill(-1);
  const queue: ShardId[] = [];
  for (let i = 0; i < SHARD_COUNT; i++) {
    if (state.shards[i]?.owner !== seat) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  for (let q = 0; q < queue.length; q++) {
    const id = queue[q];
    if (id === undefined) continue;
    for (const j of state.map.shards[id]?.links ?? []) {
      if (dist[j] === -1) {
        dist[j] = (dist[id] ?? 0) + 1;
        queue.push(j);
      }
    }
  }
  // Owned shards adjacent to foreign shards get 1; interior ones more.
  return dist.map((d, i) => (state.shards[i]?.owner === seat ? Math.max(0, d - 1) : 0));
}

/**
 * Decide one seat's orders from a view of the match, with randomness only from `rng` (on the
 * platform, the engine's RNG). Always returns orders that pass validateOrders: if the heuristic
 * plan were ever invalid it falls back to dropping drifts, then braces, then to no orders.
 */
export function decideOrders(state: LanternreachView, seat: Seat, personality: Personality | PersonalityName, rng: Rng): Orders {
  const plan = planOrders(state, seat, personality, rng);
  if (validateOrders(state, seat, plan).ok) return plan;
  const noDrifts: Orders = { ...plan, drifts: [] };
  if (validateOrders(state, seat, noDrifts).ok) return noDrifts;
  const kindlesOnly: Orders = { ...noDrifts, braces: [] };
  if (validateOrders(state, seat, kindlesOnly).ok) return kindlesOnly;
  return emptyOrders();
}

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
