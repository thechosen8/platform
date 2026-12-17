// Deterministic busy-Tide fixtures extracted from seeded bot simulations (T036, spec US3).
// Used by non-overlap label tests (T037) and player readability sessions (T040).
import { createMatch, isOver, resolveTide } from '@chosen8/conquest-rules';
import type { BattleEvent, BellEvent, MatchState, TideEvent } from '@chosen8/conquest-rules';
import { MIXED_PERSONALITIES, botOrders } from '@chosen8/conquest-bots';
import type { PersonalityName } from '@chosen8/conquest-bots';

export interface BusyTideFixture {
  seed: number;
  tide: number;
  before: MatchState;
  after: MatchState;
  events: TideEvent[];
  battles: BattleEvent[];
  bell: BellEvent | null;
  dimmedByToll: number;
}

export const BUSY_TIDES_SEED = 2027;

/**
 * Run `matches` seeded bot matches starting from `baseSeed` and return the `topN` busiest
 * Tides by battle count (plus at least one busy Bell+Toll Tide if any occurred).
 */
export function extractBusyTides(
  baseSeed = BUSY_TIDES_SEED,
  matches = 30,
  topN = 5,
): BusyTideFixture[] {
  const candidates: BusyTideFixture[] = [];

  for (let m = 0; m < matches; m++) {
    const seed = baseSeed + m;
    const rot = seed % 3;
    const personalities: PersonalityName[] = Array.from(
      { length: 8 },
      (_, s) => MIXED_PERSONALITIES[(s + rot) % 3] ?? 'balanced',
    );
    let state = createMatch(seed);
    while (!isOver(state)) {
      const before = state;
      const orders = botOrders(before, personalities);
      const { state: after, events } = resolveTide(before, orders);
      const battles = events.filter((e): e is BattleEvent => e.type === 'battle');
      const bell = events.find((e): e is BellEvent => e.type === 'bell') ?? null;
      const dimmedByToll = bell ? bell.toll.filter((t) => t.dimmed).length : 0;
      if (battles.length >= 4) {
        candidates.push({
          seed,
          tide: after.tide,
          before,
          after,
          events,
          battles,
          bell,
          dimmedByToll,
        });
      }
      state = after;
    }
  }

  candidates.sort((a, b) => {
    const db = b.battles.length - a.battles.length;
    if (db !== 0) return db;
    const dt = b.dimmedByToll - a.dimmedByToll;
    if (dt !== 0) return dt;
    if (a.seed !== b.seed) return a.seed - b.seed;
    return a.tide - b.tide;
  });

  const picked = candidates.slice(0, topN);
  if (topN > 0 && !picked.some((f) => f.bell !== null && f.dimmedByToll > 0)) {
    const bestBell = candidates.find((f) => f.bell !== null && f.dimmedByToll > 0);
    if (bestBell) {
      if (picked.length >= topN) picked[picked.length - 1] = bestBell;
      else picked.push(bestBell);
    }
  }
  return picked;
}
