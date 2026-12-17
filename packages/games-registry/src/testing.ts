// The testing hooks of every registered game, for server-side tools: the simulator and the property
// kit's runs over the whole registry. A separate entry point (`@chosen8/games-registry/testing`), so
// that a server, which imports the registry itself, loads none of this.
//
// The hooks are not part of a `GameEntry` (engine contract, section 2: "never registered"): a game
// exports them from its rules package next to its definition. This module only says which hooks
// belong to which entry, and it is the registry that says so because it is the one package that may
// import a game. Adding a game is one more line in `hooks`.

import { conquestPrototypeTesting } from '@chosen8/conquest-rules';
import type { GameTesting, GameTypes } from '@chosen8/engine';
import { refbidTesting } from '@chosen8/refbid-rules';
import { conquestPrototypeV1, refbidV1 } from './index.ts';
import type { AnyGameEntry } from './index.ts';

/** Testing hooks whose game types are not known to the caller. */
export type AnyGameTesting = GameTesting<GameTypes>;

const hooks: readonly (readonly [AnyGameEntry, AnyGameTesting])[] = Object.freeze([
  [refbidV1, refbidTesting],
  [conquestPrototypeV1, conquestPrototypeTesting],
]);

/** The testing hooks of a registered entry, or undefined when the entry is not the registry's own. */
export function testingOf(entry: AnyGameEntry): AnyGameTesting | undefined {
  return hooks.find(([registered]) => registered === entry)?.[1];
}
