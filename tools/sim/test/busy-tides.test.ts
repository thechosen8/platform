import { describe, expect, it } from 'vitest';
import { BUSY_TIDES_SEED, extractBusyTides } from '../conquest/busy-tides.ts';

describe('busy-Tide fixtures (T036)', () => {
  it('extracts deterministic guild-against-guild busy Tides covering ties, Brace, Scatter and Bell+Toll', () => {
    const run1 = extractBusyTides(BUSY_TIDES_SEED, 40, 5);
    const run2 = extractBusyTides(BUSY_TIDES_SEED, 40, 5);
    expect(run1).toHaveLength(5);
    expect(
      run1.map((f) => ({
        seed: f.seed,
        tide: f.tide,
        guildBattles: f.guildBattles,
        battles: f.battles.length,
        ties: f.ties,
        braced: f.bracedBattles,
        scatters: f.scatters,
        dimmed: f.dimmedByToll,
      })),
    ).toEqual(
      run2.map((f) => ({
        seed: f.seed,
        tide: f.tide,
        guildBattles: f.guildBattles,
        battles: f.battles.length,
        ties: f.ties,
        braced: f.bracedBattles,
        scatters: f.scatters,
        dimmed: f.dimmedByToll,
      })),
    );

    // Must return genuinely busy guild-against-guild Tides (not quiet or Tide-2-only neutral expansions).
    const top = run1[0]!;
    expect(top.guildBattles).toBeGreaterThanOrEqual(7);
    expect(top.tide).toBeGreaterThan(2);
    for (const f of run1) {
      expect(f.guildBattles).toBeGreaterThanOrEqual(3);
    }

    // Coverage required by Story 3 and T040 usability checks.
    expect(run1.some((f) => f.bell !== null && f.dimmedByToll > 0)).toBe(true);
    expect(run1.some((f) => f.ties > 0)).toBe(true);
    expect(run1.some((f) => f.bracedBattles > 0)).toBe(true);
    expect(run1.some((f) => f.scatters > 0)).toBe(true);
  });
});
