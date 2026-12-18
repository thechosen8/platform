// Deterministic busy-Tide fixtures extracted from seeded bot simulations (T036, spec US3).
// Used by non-overlap label tests (T037) and player readability sessions (T040).
import { createMatch, isOver, resolveTide } from '@chosen8/conquest-rules';
import type { BattleEvent, BellEvent, MatchState, ScatterEvent, TideEvent } from '@chosen8/conquest-rules';
import { MIXED_PERSONALITIES, botOrders } from '@chosen8/conquest-bots';
import type { PersonalityName } from '@chosen8/conquest-bots';

export interface BusyTideFixture {
  seed: number;
  tide: number;
  before: MatchState;
  after: MatchState;
  events: TideEvent[];
  battles: BattleEvent[];
  /** Battles where a guild defended (not neutral expansion). */
  guildBattles: number;
  ties: number;
  bracedBattles: number;
  scatters: number;
  bell: BellEvent | null;
  dimmedByToll: number;
}

export const BUSY_TIDES_SEED = 2027;

/** Resolve up to `targetTide` (1-based) of a seeded mixed-personality match and return its resulting state and battles. */
export function playTideBattles(seed: number, targetTide = 1): { after: MatchState; battles: BattleEvent[] } {
  const rot = seed % 3;
  const personalities: PersonalityName[] = Array.from(
    { length: 8 },
    (_, s) => MIXED_PERSONALITIES[(s + rot) % 3] ?? 'balanced',
  );
  let state = createMatch(seed);
  let battles: BattleEvent[] = [];
  for (let t = 0; t < targetTide && !isOver(state); t++) {
    const res = resolveTide(state, botOrders(state, personalities));
    state = res.state;
    battles = res.events.filter((e): e is BattleEvent => e.type === 'battle');
  }
  return { after: state, battles };
}

/** Resolve Tide 1 of a seeded mixed-personality match and return its resulting state and battles. */
export function playTide1Battles(seed: number): { after: MatchState; battles: BattleEvent[] } {
  return playTideBattles(seed, 1);
}

/**
 * Run `matches` seeded bot matches starting from `baseSeed` and return the `topN` busiest
 * guild-against-guild Tides, ensuring the set covers ties, Braced battles, Scatter, and a
 * busy Bell + Toll Tide with shards left Dim when present in the sample.
 */
export function extractBusyTides(
  baseSeed = BUSY_TIDES_SEED,
  matches = 40,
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
      const guildBattles = battles.filter((b) => b.ownerBefore !== null).length;
      const ties = battles.filter((b) => b.tie).length;
      const bracedBattles = battles.filter((b) => b.braced).length;
      const scatters = events.filter((e): e is ScatterEvent => e.type === 'scatter').length;
      const bell = events.find((e): e is BellEvent => e.type === 'bell') ?? null;
      const dimmedByToll = bell ? bell.toll.filter((t) => t.dimmed).length : 0;
      if (guildBattles >= 3) {
        candidates.push({
          seed,
          tide: after.tide,
          before,
          after,
          events,
          battles,
          guildBattles,
          ties,
          bracedBattles,
          scatters,
          bell,
          dimmedByToll,
        });
      }
      state = after;
    }
  }

  // Rank primarily by guild-vs-guild battle count, then total battles, then ties/braces/scatters.
  candidates.sort((a, b) => {
    const dg = b.guildBattles - a.guildBattles;
    if (dg !== 0) return dg;
    const db = b.battles.length - a.battles.length;
    if (db !== 0) return db;
    const dr = (b.ties + b.bracedBattles + b.scatters) - (a.ties + a.bracedBattles + a.scatters);
    if (dr !== 0) return dr;
    if (a.seed !== b.seed) return a.seed - b.seed;
    return a.tide - b.tide;
  });

  if (topN <= 0 || candidates.length === 0) return [];

  const picked: BusyTideFixture[] = [];
  const used = new Set<string>();
  const key = (f: BusyTideFixture): string => `${f.seed}:${f.tide}`;
  const add = (f: BusyTideFixture | undefined): void => {
    if (!f || picked.length >= topN) return;
    const k = key(f);
    if (used.has(k)) return;
    used.add(k);
    picked.push(f);
  };

  // Start with the single busiest guild-vs-guild Tide.
  add(candidates[0]);
  // Ensure coverage of Story 3's key events: Bell+Toll with Dim, Tie, Braced battle, Scatter.
  const predicates: Array<(f: BusyTideFixture) => boolean> = [
    (f) => f.bell !== null && f.dimmedByToll > 0,
    (f) => f.ties > 0,
    (f) => f.bracedBattles > 0,
    (f) => f.scatters > 0,
  ];
  for (const pred of predicates) {
    if (!picked.some(pred)) add(candidates.find((f) => !used.has(key(f)) && pred(f)));
  }
  // Fill any remaining slots with the next busiest guild-vs-guild Tides.
  for (const f of candidates) {
    if (picked.length >= topN) break;
    add(f);
  }
  return picked;
}
