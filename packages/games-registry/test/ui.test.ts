// T025 (spec 004, research R17): the registry's interface entry point. These tests load no interface:
// a loader is a lazy import, and calling it needs a bundler that compiles Svelte. That the import
// resolves and has the right shape is checked by the type check of `src/ui.ts` (`bun run check`).
import { describe, expect, it } from 'vitest';
import { findGame } from '../src/index.ts';
import { gameInterface, gamesWithInterface } from '../src/ui.ts';

describe('the interface entry point', () => {
  it('gives a loader for the reference game, version 1', () => {
    expect(typeof gameInterface('refbid', 1)).toBe('function');
  });

  it('gives nothing for a game or a version without an interface', () => {
    expect(gameInterface('refbid', 2)).toBeUndefined();
    expect(gameInterface('no-such-game', 1)).toBeUndefined();
    expect(gameInterface('conquest-prototype', 1)).toBeUndefined();
    // A name every object has is not a game.
    expect(gameInterface('constructor', 1)).toBeUndefined();
    expect(gameInterface('__proto__', 1)).toBeUndefined();
  });

  it('names only registered games: every interface belongs to an entry of the registry', () => {
    const keys = gamesWithInterface();
    expect(keys).toContain('refbid@1');
    for (const key of keys) {
      const [gameId, version] = key.split('@');
      expect(findGame(gameId!, Number(version)), key).toBeDefined();
    }
  });
});
