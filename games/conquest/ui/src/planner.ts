// Order editing for the planning tray. Every edit builds a candidate and asks the rules'
// validateOrders; an invalid candidate is refused with a short human message.
import {
  MAX_DRIFT_AND_BRACE,
  SPARK_CAP,
  SHARD_COUNT,
  emptyOrders,
  incomeOf,
  paramsOf,
  validateOrders,
} from '@chosen8/conquest-rules';
import type { MatchState, OrderErrorCode, Orders } from '@chosen8/conquest-rules';

export function cloneOrders(o: Orders): Orders {
  return {
    kindles: o.kindles.map((k) => ({ ...k })),
    drifts: o.drifts.map((d) => ({ ...d })),
    braces: o.braces.map((b) => ({ ...b })),
    rekindle: o.rekindle ? { ...o.rekindle } : null,
  };
}

export { emptyOrders };

const MESSAGES: Partial<Record<OrderErrorCode, string>> = {
  KINDLE_OVER_CAP: `A shard can hold at most ${SPARK_CAP} sparks.`,
  OVER_BUDGET: 'No income left this Tide.',
  TOO_MANY_ACTIONS: `You already have ${MAX_DRIFT_AND_BRACE} Drift and Brace orders.`,
  BRACED_ORIGIN: 'A braced shard cannot drift its sparks. Remove the Brace first.',
  DRIFT_EXCEEDS_SPARKS: 'Not enough sparks there. Kindle more, or lower another drift.',
  NOT_LINKED: 'Those shards are not linked.',
  NOT_OWNER: 'That shard is not yours.',
  DUPLICATE_DRIFT: 'That drift is already planned.',
  DUPLICATE_BRACE: 'That shard is already braced.',
  REKINDLE_BAD_TARGET: 'Rekindle only on a highlighted shard.',
  REKINDLE_NOT_ADRIFT: 'Only an Adrift guild can Rekindle.',
  MATCH_OVER: 'The match is over.',
};

export type EditResult = { ok: true; orders: Orders } | { ok: false; message: string };

export function attempt(state: MatchState, seat: number, candidate: Orders): EditResult {
  const r = validateOrders(state, seat, candidate);
  if (r.ok) return { ok: true, orders: candidate };
  return { ok: false, message: MESSAGES[r.code] ?? r.message };
}

export function kindleOn(o: Orders, shard: number): number {
  return o.kindles.find((k) => k.shard === shard)?.count ?? 0;
}

export function setKindle(o: Orders, shard: number, count: number): Orders {
  const next = cloneOrders(o);
  const k = next.kindles.find((x) => x.shard === shard);
  if (count <= 0) next.kindles = next.kindles.filter((x) => x.shard !== shard);
  else if (k) k.count = count;
  else next.kindles.push({ shard, count });
  return next;
}

export function setDrift(o: Orders, from: number, to: number, count: number): Orders {
  const next = cloneOrders(o);
  const d = next.drifts.find((x) => x.from === from && x.to === to);
  if (count <= 0) next.drifts = next.drifts.filter((x) => !(x.from === from && x.to === to));
  else if (d) d.count = count;
  else next.drifts.push({ from, to, count });
  return next;
}

export function setBrace(o: Orders, shard: number, on: boolean): Orders {
  const next = cloneOrders(o);
  next.braces = next.braces.filter((b) => b.shard !== shard);
  if (on) next.braces.push({ shard });
  return next;
}

export function isBraced(o: Orders, shard: number): boolean {
  return o.braces.some((b) => b.shard === shard);
}

export interface PlanSummary {
  income: number;
  spent: number;
  left: number;
  actions: number;
  /** Sparks after kindling, before drifts leave, per shard. */
  afterKindle: number[];
  /** Sparks planned to leave each shard. */
  leaving: number[];
}

export function summarise(state: MatchState, seat: number, o: Orders): PlanSummary {
  const income = incomeOf(state, seat);
  let spent = o.braces.length * paramsOf(state).braceCost;
  const afterKindle = state.shards.map((s) => s.sparks);
  for (const k of o.kindles) {
    spent += k.count;
    afterKindle[k.shard] = (afterKindle[k.shard] ?? 0) + k.count;
  }
  const leaving = new Array<number>(SHARD_COUNT).fill(0);
  for (const d of o.drifts) leaving[d.from] = (leaving[d.from] ?? 0) + d.count;
  return { income, spent, left: income - spent, actions: o.braces.length + o.drifts.length, afterKindle, leaving };
}

/** Default size for a new drift: all but one of the sparks still free on the origin (at least 1). */
export function defaultDrift(sum: PlanSummary, from: number): number {
  const free = (sum.afterKindle[from] ?? 0) - (sum.leaving[from] ?? 0);
  return Math.max(1, free - 1);
}

export function totalOrders(o: Orders): number {
  return o.kindles.length + o.drifts.length + o.braces.length + (o.rekindle ? 1 : 0);
}
