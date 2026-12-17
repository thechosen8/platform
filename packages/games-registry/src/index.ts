// @chosen8/games-registry: every playable game, one entry per (game id, rules version)
// (spec 002, FR-010). A stored match names both, so it is always loaded with exactly the rules it was
// played under; a published version stays here as long as any stored match names it (engine
// contract, section 9). Adding a game is one import and one line in `games`.

import { STAND_IN_BOT, seatBots } from '@chosen8/conquest-bots';
import { conquestPrototype } from '@chosen8/conquest-rules';
import type { LanternreachTypes } from '@chosen8/conquest-rules';
import type { GameEntry, GameTypes } from '@chosen8/engine';
import { heuristicBot, randomBot } from '@chosen8/refbid-bots';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidTypes } from '@chosen8/refbid-rules';

/** An entry whose game types are not known to the caller: what the host and the tools work with. */
export type AnyGameEntry = GameEntry<GameTypes>;

/**
 * Refbid, the reference game, rules version 1. It is there to exercise the contract, the kit and
 * the simulator, and is not offered to players: `audience: 'tools'`.
 */
export const refbidV1: GameEntry<RefbidTypes> = Object.freeze({
  audience: 'tools',
  definition: refbid,
  bots: Object.freeze({ random: randomBot, heuristic: heuristicBot }),
  standInBot: 'heuristic',
});

/**
 * Lanternreach's rules core behind the prototype definition of spec 002, Story 5: here so that the
 * simulator and the property kit play a real game through the contract. It is not a game to offer
 * to players: `audience: 'tools'`. The finished game is registered as its own entry by feature 008.
 */
export const conquestPrototypeV1: GameEntry<LanternreachTypes> = Object.freeze({
  audience: 'tools',
  definition: conquestPrototype,
  bots: seatBots,
  standInBot: STAND_IN_BOT,
});

/**
 * Every registered entry. The list, the entries, their bots and their definitions are frozen: they
 * are shared by every match on a server, so a write to one throws.
 */
export const games: readonly AnyGameEntry[] = Object.freeze([refbidV1, conquestPrototypeV1]);

/**
 * The entries of `entries` a shell may offer, match and list: those for players, which is every
 * entry that does not say `audience: 'tools'` (engine contract, `GameEntry.audience`).
 */
export function offeredOf(entries: readonly AnyGameEntry[]): AnyGameEntry[] {
  return entries.filter((entry) => entry.audience !== 'tools');
}

/**
 * The registered entries a shell may offer to players. None today: both registered entries are for
 * tools. `findGame` and `newestGame` still find every entry, so a stored match and a tool reach them.
 */
export function offeredGames(): AnyGameEntry[] {
  return offeredOf(games);
}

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
