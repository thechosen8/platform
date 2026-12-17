// The prototype's hooks for the property kit and the simulator (engine contract, sections 2 and 10).
// Exported next to the definition and never part of its registry entry.

import type { GameTesting, TestTable } from '@chosen8/engine';
import type { LanternreachOptions, LanternreachTypes } from './game.ts';
import { SEATS } from './types.ts';

/** The one table the game has: eight guilds, no teams, no options. */
const TABLES: readonly TestTable<LanternreachOptions>[] = Object.freeze([
  Object.freeze({ label: `${SEATS} seats`, options: Object.freeze({}), teams: Object.freeze(Array.from({ length: SEATS }, () => null)) }),
]);

export const conquestPrototypeTesting: GameTesting<LanternreachTypes> = Object.freeze<GameTesting<LanternreachTypes>>({
  /**
   * The state hides nothing from anyone: every viewer's view is the state itself, so no other state
   * can look the same to a viewer. The orders of the Tide being planned are hidden, and those are
   * in the host until they resolve; that they stay there is tested on the host, for every game.
   */
  hiddenVariant() {
    return null;
  },

  /** What `setup` draws from the public source: the map seed, and the map built from it. */
  publicParts(view) {
    return { seed: view.seed, map: view.map };
  },

  // No `hiddenBatch`: a Tide reveals every order it resolves, in events sent to all.

  tables: TABLES,
});
