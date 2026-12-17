// The property kit on the reference game and on its broken copies (spec SC-003, tasks T027):
// refbid passes every property, and each broken copy fails the one property it was broken for and
// no other. The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import { PROPERTIES, checkGameProperties, formatFailure, parseReplay, runGameProperties } from '../src/index.ts';
import { brokenGames } from './broken-games/index.ts';
import { refbidEntry, smallConfig } from './tables.ts';
import { refbidTesting } from '@chosen8/refbid-rules';

const LONG = 60_000;

describe('the property kit', () => {
  it('has one broken copy for every property', () => {
    expect([...new Set(brokenGames.map((game) => game.fails))].sort()).toEqual([...PROPERTIES].sort());
    expect(new Set(brokenGames.map((game) => game.name)).size).toBe(brokenGames.length);
  });

  it('passes refbid on every property', async () => {
    const report = await checkGameProperties(refbidEntry, refbidTesting, smallConfig);
    expect(report.failures.map(formatFailure)).toEqual([]);
    expect(report.failed).toEqual([]);
    // Nothing passed by checking nothing: every property looked at every match, and the hidden
    // variants and the public parts were really there to compare.
    for (const property of PROPERTIES) expect(report.checked[property]).toBe(smallConfig.tables.length * smallConfig.matches!);
    expect(report.variants).toBeGreaterThan(100);
    expect(report.publicParts).toBeGreaterThan(0);
    await expect(runGameProperties(refbidEntry, refbidTesting, smallConfig)).resolves.toEqual(report);
  }, LONG);

  for (const game of brokenGames) {
    it(`${game.name} (${game.wrong}) fails ${game.fails} and nothing else`, async () => {
      const report = await checkGameProperties(game.entry, game.testing, smallConfig);
      expect(report.failed).toEqual([game.fails]);
      expect(report.failures).toHaveLength(1);

      // The report names the game, the table, the seed and the step, and can be reproduced (FR-030).
      const failure = report.failures[0]!;
      expect(failure.property).toBe(game.fails);
      expect(failure.game).toEqual({ id: 'refbid', rulesVersion: 1 });
      expect(smallConfig.tables.map((table) => table.label)).toContain(failure.table);
      expect(failure.seats).toBe(failure.teams.length);
      expect(failure.options).toEqual(smallConfig.tables.find((table) => table.label === failure.table)!.options);
      expect(failure.seed).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(failure.step)).toBe(true);
      expect(failure.message.length).toBeGreaterThan(0);
      const text = formatFailure(failure);
      for (const part of ['refbid', failure.table, failure.seed, `step ${failure.step}`, failure.reproduce]) expect(text).toContain(part);
      expect(failure.reproduce).toContain(smallConfig.command!);

      // Running only what the reproduce line names gives the same failure again.
      const replay = parseReplay(failure.reproduce);
      expect(replay).toEqual({ property: failure.property, table: failure.tableIndex, seed: failure.seed });
      const again = await checkGameProperties(game.entry, game.testing, { ...smallConfig, replay: replay! });
      expect(again.failures).toEqual([failure]);
      expect(Object.values(again.checked).reduce((sum, count) => sum + count, 0)).toBe(1);

      await expect(runGameProperties(game.entry, game.testing, smallConfig)).rejects.toThrow(failure.seed);
    }, LONG);
  }

  it('checks only the properties it is asked for', async () => {
    const report = await checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, only: ['placements', 'bots'], matches: 1 });
    expect(Object.entries(report.checked).filter(([, count]) => count > 0).map(([name]) => name).sort()).toEqual(['bots', 'placements']);
  }, LONG);

  it('refuses a run it cannot repeat: a seed that is not 64 hex characters, or no table', async () => {
    await expect(checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, seed: 'abc' })).rejects.toThrow(/seed/);
    await expect(checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, tables: [] })).rejects.toThrow(/table/);
  });
});
