// The registry: one entry per (game id, rules version) (spec 002, FR-010).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import { findGame, games, newestGame, refbidV1 } from '../src/index.ts';

describe('the registry', () => {
  it('holds refbid version 1 under (refbid, 1)', () => {
    const entry = findGame('refbid', 1);
    expect(entry).toBe(refbidV1);
    expect(entry!.definition.id).toBe('refbid');
    expect(entry!.definition.rulesVersion).toBe(1);
  });

  it('gives nothing for an unknown game or version', () => {
    expect(findGame('refbid', 2)).toBeUndefined();
    expect(findGame('refbid', 0)).toBeUndefined();
    expect(findGame('nothing', 1)).toBeUndefined();
    expect(findGame('REFBID', 1)).toBeUndefined();
    expect(newestGame('nothing')).toBeUndefined();
  });

  it('gives the newest version of a game', () => {
    expect(newestGame('refbid')).toBe(refbidV1);
  });

  it('lists every entry once: no (id, version) twice', () => {
    const keys = games.map((entry) => `${entry.definition.id}@${entry.definition.rulesVersion}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('refbid@1');
  });

  it('holds only well-formed entries: at least one bot, a stand-in that is one of them, an id in lower case', () => {
    for (const entry of games) {
      const names = Object.keys(entry.bots);
      expect(names.length).toBeGreaterThan(0);
      expect(names).toContain(entry.standInBot);
      expect(entry.definition.id).toBe(entry.definition.id.toLowerCase());
      expect(Number.isInteger(entry.definition.rulesVersion) && entry.definition.rulesVersion >= 1).toBe(true);
      expect(entry.definition.seats.min).toBeGreaterThanOrEqual(2);
      expect(entry.definition.seats.max).toBeLessThanOrEqual(8);
      expect(Object.keys(entry.definition.clockPresets).length).toBeGreaterThan(0);
    }
  });

  it('gives refbid a random and a heuristic bot, the heuristic one standing in', () => {
    expect(Object.keys(refbidV1.bots).sort()).toEqual(['heuristic', 'random']);
    expect(refbidV1.standInBot).toBe('heuristic');
  });
});
