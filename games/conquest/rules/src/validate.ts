// Order validation. Every limit in RULES.md "Orders" and "Adrift" is enforced here.
import { areLinked } from './map.ts';
import { incomeOf, isAdrift, paramsOf, rekindleTargets } from './income.ts';
import { matchTides } from './score.ts';
import { MAX_DRIFT_AND_BRACE, SEATS, SHARD_COUNT, SPARK_CAP } from './types.ts';
import type {
  BraceOrder,
  DriftOrder,
  KindleOrder,
  OrderErrorCode,
  OrderRef,
  Orders,
  RekindleOrder,
  Seat,
  ValidationResult,
} from './types.ts';
import type { LanternreachView } from './view.ts';

/** Orders that do nothing. */
export function emptyOrders(): Orders {
  return { kindles: [], drifts: [], braces: [], rekindle: null };
}

function fail(code: OrderErrorCode, kind: OrderRef['kind'], index: number, message: string): ValidationResult {
  return { ok: false, code, order: { kind, index }, message };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isShardId(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < SHARD_COUNT;
}

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

/**
 * Structural normalisation: missing arrays become empty, a missing rekindle becomes null.
 * Returns null when the input is not shaped like Orders at all.
 */
export function normaliseOrders(input: unknown): Orders | null {
  if (!isObj(input)) return null;
  const k = input['kindles'] ?? [];
  const d = input['drifts'] ?? [];
  const b = input['braces'] ?? [];
  const r = input['rekindle'] ?? null;
  if (!Array.isArray(k) || !Array.isArray(d) || !Array.isArray(b)) return null;
  if (r !== null && !isObj(r)) return null;
  return {
    kindles: k as KindleOrder[],
    drifts: d as DriftOrder[],
    braces: b as BraceOrder[],
    rekindle: r as RekindleOrder | null,
  };
}

/**
 * Validate one seat's orders against a view of the match (the engine's `validate(view, seat, action)`).
 * Returns ok or the first failing order with a stable code.
 */
export function validateOrders(state: LanternreachView, seat: Seat, input: Orders): ValidationResult {
  if (state.tide >= matchTides(paramsOf(state))) return fail('MATCH_OVER', 'orders', 0, 'The match is over.');
  if (!Number.isInteger(seat) || seat < 0 || seat >= SEATS) {
    return fail('BAD_SEAT', 'orders', 0, `Seat ${String(seat)} does not exist.`);
  }
  const orders = normaliseOrders(input);
  if (!orders) return fail('MALFORMED', 'orders', 0, 'Orders must be an object with kindles, drifts and braces arrays.');

  const shards = state.shards;
  const owns = (id: number): boolean => shards[id]?.owner === seat;
  const income = incomeOf(state, seat);
  let spent = 0;

  // Kindles
  const kindled: number[] = new Array<number>(SHARD_COUNT).fill(0);
  for (let i = 0; i < orders.kindles.length; i++) {
    const o: unknown = orders.kindles[i];
    if (!isObj(o)) return fail('MALFORMED', 'kindle', i, 'Kindle must be an object.');
    if (!isShardId(o['shard'])) return fail('UNKNOWN_SHARD', 'kindle', i, 'Unknown shard.');
    if (!isCount(o['count'])) return fail('BAD_COUNT', 'kindle', i, 'Kindle count must be a positive integer.');
    const shard = o['shard'];
    const count = o['count'];
    if (!owns(shard)) return fail('NOT_OWNER', 'kindle', i, `You do not own shard ${shard}.`);
    kindled[shard] = (kindled[shard] ?? 0) + count;
    if ((shards[shard]?.sparks ?? 0) + (kindled[shard] ?? 0) > SPARK_CAP) {
      return fail('KINDLE_OVER_CAP', 'kindle', i, `Shard ${shard} would exceed ${SPARK_CAP} sparks.`);
    }
    spent += count;
    if (spent > income) return fail('OVER_BUDGET', 'kindle', i, `Orders cost more than the income of ${income}.`);
  }

  // Braces
  const braced: boolean[] = new Array<boolean>(SHARD_COUNT).fill(false);
  for (let i = 0; i < orders.braces.length; i++) {
    const o: unknown = orders.braces[i];
    if (!isObj(o)) return fail('MALFORMED', 'brace', i, 'Brace must be an object.');
    if (!isShardId(o['shard'])) return fail('UNKNOWN_SHARD', 'brace', i, 'Unknown shard.');
    const shard = o['shard'];
    if (!owns(shard)) return fail('NOT_OWNER', 'brace', i, `You do not own shard ${shard}.`);
    if (braced[shard]) return fail('DUPLICATE_BRACE', 'brace', i, `Shard ${shard} is already braced.`);
    if (i + 1 > MAX_DRIFT_AND_BRACE) {
      return fail('TOO_MANY_ACTIONS', 'brace', i, `At most ${MAX_DRIFT_AND_BRACE} Drift and Brace orders per Tide.`);
    }
    braced[shard] = true;
    spent += paramsOf(state).braceCost;
    if (spent > income) return fail('OVER_BUDGET', 'brace', i, `Orders cost more than the income of ${income}.`);
  }

  // Drifts
  const leaving: number[] = new Array<number>(SHARD_COUNT).fill(0);
  const pairs: string[] = [];
  for (let i = 0; i < orders.drifts.length; i++) {
    const o: unknown = orders.drifts[i];
    if (!isObj(o)) return fail('MALFORMED', 'drift', i, 'Drift must be an object.');
    if (!isShardId(o['from']) || !isShardId(o['to'])) return fail('UNKNOWN_SHARD', 'drift', i, 'Unknown shard.');
    if (!isCount(o['count'])) return fail('BAD_COUNT', 'drift', i, 'Drift count must be a positive integer.');
    const from = o['from'];
    const to = o['to'];
    const count = o['count'];
    if (orders.braces.length + i + 1 > MAX_DRIFT_AND_BRACE) {
      return fail('TOO_MANY_ACTIONS', 'drift', i, `At most ${MAX_DRIFT_AND_BRACE} Drift and Brace orders per Tide.`);
    }
    if (!owns(from)) return fail('NOT_OWNER', 'drift', i, `You do not own shard ${from}.`);
    if (!areLinked(state.map, from, to)) return fail('NOT_LINKED', 'drift', i, `Shards ${from} and ${to} are not linked.`);
    if (braced[from]) return fail('BRACED_ORIGIN', 'drift', i, `Shard ${from} is braced; its sparks cannot drift.`);
    const key = `${from}>${to}`;
    if (pairs.includes(key)) return fail('DUPLICATE_DRIFT', 'drift', i, `Only one Drift from ${from} to ${to}.`);
    pairs.push(key);
    leaving[from] = (leaving[from] ?? 0) + count;
    const available = (shards[from]?.sparks ?? 0) + (kindled[from] ?? 0);
    if ((leaving[from] ?? 0) > available) {
      return fail('DRIFT_EXCEEDS_SPARKS', 'drift', i, `Shard ${from} has only ${available} sparks after kindling.`);
    }
  }

  // Rekindle
  if (orders.rekindle !== null) {
    const r: unknown = orders.rekindle;
    if (!isObj(r)) return fail('MALFORMED', 'rekindle', 0, 'Rekindle must be an object.');
    if (!isAdrift(state, seat)) return fail('REKINDLE_NOT_ADRIFT', 'rekindle', 0, 'Only an Adrift guild may Rekindle.');
    if (!isShardId(r['shard'])) return fail('UNKNOWN_SHARD', 'rekindle', 0, 'Unknown shard.');
    if (!rekindleTargets(state, seat).includes(r['shard'])) {
      return fail('REKINDLE_BAD_TARGET', 'rekindle', 0, `Shard ${r['shard']} is not a valid Rekindle target.`);
    }
  }
  return { ok: true };
}
