// @chosen8/games-registry: every playable game, one entry per (game id, rules version)
// (spec 002, FR-010). A stored match names both, so it is always loaded with exactly the rules it was
// played under; a published version stays here as long as any stored match names it (engine
// contract, section 9). Adding a game is one import and one line in `games`.

import type { GameEntry, GameTypes } from '@chosen8/engine';
import { heuristicBot, randomBot } from '@chosen8/refbid-bots';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidTypes } from '@chosen8/refbid-rules';

/** An entry whose game types are not known to the caller: what the host and the tools work with. */
export type AnyGameEntry = GameEntry<GameTypes>;

/** Refbid, the reference game, rules version 1. */
export const refbidV1: GameEntry<RefbidTypes> = Object.freeze({
  definition: refbid,
  bots: Object.freeze({ random: randomBot, heuristic: heuristicBot }),
  standInBot: 'heuristic',
});

/**
 * Every registered entry. The list, the entries, their bots and their definitions are frozen: they
 * are shared by every match on a server, so a write to one throws.
 */
export const games: readonly AnyGameEntry[] = Object.freeze([refbidV1]);

/** The entry for exactly this game and rules version, or undefined. */
export function findGame(gameId: string, rulesVersion: number): AnyGameEntry | undefined {
  return games.find((entry) => entry.definition.id === gameId && entry.definition.rulesVersion === rulesVersion);
}

/** The entry with the highest rules version of a game among `entries`, or undefined when it has none. */
export function newestOf(entries: readonly AnyGameEntry[], gameId: string): AnyGameEntry | undefined {
  let newest: AnyGameEntry | undefined;
  for (const entry of entries) {
    if (entry.definition.id !== gameId) continue;
    if (newest === undefined || entry.definition.rulesVersion > newest.definition.rulesVersion) newest = entry;
  }
  return newest;
}

/** The registered entry with the highest rules version of a game, which a new match takes, or undefined. */
export function newestGame(gameId: string): AnyGameEntry | undefined {
  return newestOf(games, gameId);
}
