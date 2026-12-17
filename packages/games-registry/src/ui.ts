// @chosen8/games-registry/ui: where a game's interface is found (spec 004, research R17).
//
// A third entry point, beside the registry itself: the root entry point holds rules and bots and is
// what a server and the tools import; this one maps a game id and rules version to a lazy import of
// the game's `ui` package, and only the web app and the demo import it (an import rule holds that), so
// no interface code is loaded by a server or by the simulator. Adding a game's interface is one line
// in `interfaces`.
//
// The module a loader gives is the game's `ui` package. Its `Board` is the component the match shell
// is handed (`@chosen8/ui-kit/match`, `GameBoardProps`).
import type { Component } from 'svelte';

/** What a game's `ui` package gives the match page. The props are those the match shell passes to a board. */
export interface GameInterface {
  // `any`: the registry knows no game's view, and the shell's props are the kit's. The page that
  // mounts the board gives it the type.
  readonly Board: Component<any>;
  /**
   * The bot levels a lobby of this game offers, in the order to show them: `id` is a key of the game's
   * bots in the registry (what `lobby.bot` sends), `label` the interface's own name for the level.
   */
  readonly botLevels: readonly { readonly id: string; readonly label: string }[];
}

/** Loads a game's interface when it is first needed, as its own chunk of the page. */
export type GameInterfaceLoader = () => Promise<GameInterface>;

const interfaces: Readonly<Record<string, GameInterfaceLoader>> = Object.freeze({
  'refbid@1': () => import('@chosen8/refbid-ui'),
});

/** The loader of the interface for exactly this game and rules version, or undefined when it has none. */
export function gameInterface(gameId: string, rulesVersion: number): GameInterfaceLoader | undefined {
  const key = `${gameId}@${rulesVersion}`;
  return Object.hasOwn(interfaces, key) ? interfaces[key] : undefined;
}

/** Every `gameId@rulesVersion` that has an interface. */
export function gamesWithInterface(): string[] {
  return Object.keys(interfaces);
}
