// The registry: one entry per (game id, rules version) (spec 002, FR-010).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import type { AnyGameEntry } from '../src/index.ts';
import { conquestPrototypeV1, findGame, games, newestGame, newestOf, offeredGames, offeredOf, refbidV1 } from '../src/index.ts';
import { testingOf } from '../src/testing.ts';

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
    expect(keys).toEqual(['refbid@1', 'conquest-prototype@1']);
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

  it('holds the Lanternreach prototype under (conquest-prototype, 1), with the three seat-filling bots', () => {
    const entry = findGame('conquest-prototype', 1);
    expect(entry).toBe(conquestPrototypeV1);
    expect(newestGame('conquest-prototype')).toBe(conquestPrototypeV1);
    expect(Object.keys(conquestPrototypeV1.bots).sort()).toEqual(['balanced', 'cautious', 'expander']);
    expect(conquestPrototypeV1.standInBot).toBe('balanced');
    expect(conquestPrototypeV1.definition.seats).toEqual({ min: 8, max: 8 });
    expect(findGame('conquest', 1)).toBeUndefined();
    const open = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
    expect(() => { open(conquestPrototypeV1)['standInBot'] = 'expander'; }).toThrow(TypeError);
    expect(() => { open(conquestPrototypeV1.bots)['extra'] = conquestPrototypeV1.bots['balanced']; }).toThrow(TypeError);
    expect(() => { open(conquestPrototypeV1.definition)['id'] = 'conquest'; }).toThrow(TypeError);
  });

  it('offers no registered entry to players: the reference game and the prototype are for tools', () => {
    expect(refbidV1.audience).toBe('tools');
    expect(conquestPrototypeV1.audience).toBe('tools');
    expect(games.map((entry) => entry.audience)).toEqual(['tools', 'tools']);
    expect(offeredGames()).toEqual([]);
    // Tools and stored matches still reach both.
    expect(findGame('refbid', 1)).toBe(refbidV1);
    expect(findGame('conquest-prototype', 1)).toBe(conquestPrototypeV1);
    expect(newestGame('refbid')).toBe(refbidV1);
    expect(newestGame('conquest-prototype')).toBe(conquestPrototypeV1);
    for (const entry of games) expect(testingOf(entry)).toBeDefined();
  });

  it('counts an entry that names no audience, or players, as offered, and only those', () => {
    // Made-up entries: only the member matters to the choice.
    const { audience: _tools, ...unnamed } = refbidV1;
    const silent: AnyGameEntry = { ...unnamed, definition: { ...refbidV1.definition, id: 'silent' } };
    const named: AnyGameEntry = { ...silent, audience: 'players', definition: { ...refbidV1.definition, id: 'named' } };
    const tool: AnyGameEntry = { ...silent, audience: 'tools', definition: { ...refbidV1.definition, id: 'tool' } };
    expect('audience' in silent).toBe(false);
    expect(offeredOf([silent])).toEqual([silent]);
    expect(offeredOf([tool, silent, refbidV1, named, conquestPrototypeV1])).toEqual([silent, named]);
    expect(offeredOf([tool])).toEqual([]);
    expect(offeredOf([])).toEqual([]);
  });

  it('newestOf picks the highest rules version of the game asked for, wherever it stands in the list', () => {
    // Made-up entries: only the identity matters to the choice.
    const made = (id: string, rulesVersion: number): AnyGameEntry => ({ ...refbidV1, definition: { ...refbidV1.definition, id, rulesVersion } });
    const [a1, a2, a3, b1, b5] = [made('alpha', 1), made('alpha', 2), made('alpha', 3), made('beta', 1), made('beta', 5)];
    expect(newestOf([a1, a2, a3], 'alpha')).toBe(a3);
    expect(newestOf([a3, a2, a1], 'alpha')).toBe(a3);
    expect(newestOf([a2, b5, a3, b1, a1], 'alpha')).toBe(a3);
    expect(newestOf([a2, b5, a3, b1, a1], 'beta')).toBe(b5);
    expect(newestOf([b1, a2, a1], 'alpha')).toBe(a2);
    expect(newestOf([a1, a2], 'gamma')).toBeUndefined();
    expect(newestOf([], 'alpha')).toBeUndefined();
  });

  it('is read-only: a write to the list, an entry, its bots or its definition throws', () => {
    const open = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
    expect(() => { (games as AnyGameEntry[]).push(refbidV1); }).toThrow(TypeError);
    expect(() => { open(games)['0'] = null; }).toThrow(TypeError);
    expect(() => { open(refbidV1)['standInBot'] = 'random'; }).toThrow(TypeError);
    expect(() => { open(refbidV1.bots)['extra'] = refbidV1.bots['random']; }).toThrow(TypeError);
    expect(() => { open(refbidV1.bots['random'])['strength'] = 99; }).toThrow(TypeError);
    expect(() => { open(refbidV1.definition)['id'] = 'other'; }).toThrow(TypeError);
    expect(() => { open(refbidV1.definition.clockPresets['standard'])['turnMs'] = 1; }).toThrow(TypeError);
    expect(games).toHaveLength(2);
    expect(refbidV1.standInBot).toBe('heuristic');
  });

  it('has the testing hooks of every entry, with tables for the tools to play', () => {
    for (const entry of games) {
      const testing = testingOf(entry);
      expect(testing).toBeDefined();
      // A tool that is told no table plays the game's own; every one fits the game's seat range.
      expect(testing!.tables!.length).toBeGreaterThan(0);
      for (const table of testing!.tables!) {
        expect(table.teams.length).toBeGreaterThanOrEqual(entry.definition.seats.min);
        expect(table.teams.length).toBeLessThanOrEqual(entry.definition.seats.max);
      }
    }
    // A game says what it hides: refbid gives hidden variants, the prototype hides nothing and gives none.
    expect(typeof testingOf(refbidV1)!.hiddenVariant).toBe('function');
    expect(testingOf(conquestPrototypeV1)!.hiddenVariant).toBeUndefined();
    // Hooks belong to the registry's own entries: a copy of one has none.
    expect(testingOf({ ...refbidV1 })).toBeUndefined();
  });
});
