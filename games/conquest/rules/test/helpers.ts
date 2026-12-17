// Test helpers: build hand-made positions on the real map.
import { SEATS, createMatch, emptyOrders } from '../src/index.ts';
import type { MatchState, Orders, RuleParams, Seat, TideEvent } from '../src/index.ts';

/** The pre-tuning (RULES.md draft 1) parameters, for tests of the original formulas. */
export const DRAFT1_PARAMS: Partial<RuleParams> = { unlit: 'off', incomeDivisor: 2, reachIncomeBonus: 2, catchUpIncome: 0, bellTollFrom: 0, finalBellMultiplier: 2 };

/** A seed whose map has no extra link (found by search, asserted in map tests). */
export function seedWithExtra(extra: 'none' | 'wings' | 'haven-hearth'): number {
  for (let s = 0; s < 1000; s++) if (createMatch(s).map.extraLink === extra) return s;
  throw new Error('no seed found');
}

/**
 * Position on the real map with every shard neutral and empty, then the given cells set.
 * cells: shard id -> [owner, sparks].
 */
export function position(
  cells: Record<number, readonly [Seat | null, number]>,
  tide = 0,
  params: Partial<RuleParams> = {},
): MatchState {
  const s = createMatch(seedWithExtra('none'), params);
  for (const sh of s.shards) {
    sh.owner = null;
    sh.sparks = 0;
  }
  for (const [id, [owner, sparks]] of Object.entries(cells)) {
    const sh = s.shards[Number(id)];
    if (!sh) throw new Error(`bad shard ${id}`);
    sh.owner = owner;
    sh.sparks = sparks;
  }
  s.tide = tide;
  return s;
}

/** Orders from a partial description. */
export function ord(o: Partial<Orders>): Orders {
  return { ...emptyOrders(), ...o };
}

/** Orders array with the given seats filled. */
export function bySeat(entries: Record<number, Partial<Orders>>): Array<Orders | null> {
  const out: Array<Orders | null> = new Array<Orders | null>(SEATS).fill(null);
  for (const [seat, o] of Object.entries(entries)) out[Number(seat)] = ord(o);
  return out;
}

/** The battle event on a shard, if any. */
export function battleOn(events: TideEvent[], shard: number): Extract<TideEvent, { type: 'battle' }> | undefined {
  for (const e of events) if (e.type === 'battle' && e.shard === shard) return e;
  return undefined;
}
