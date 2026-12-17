// The bot levels a lobby of this game offers (spec 004, T027): the id is a key of the game's bots in
// the registry and is what `lobby.bot` sends; the label is this interface's own name for the level.
// `LobbyState` carries only the id of a bot already placed, so the page takes the list from here,
// through the game's entry in `@chosen8/games-registry/ui`.
import type { BotChoice } from '@chosen8/ui-kit/match';

export const botLevels: readonly BotChoice[] = Object.freeze([
  Object.freeze({ id: 'random', label: 'Random bidder' }),
  Object.freeze({ id: 'heuristic', label: 'Careful bidder' }),
]);
