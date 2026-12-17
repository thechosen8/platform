// Keyboard navigation and order shortcuts for the Lanternreach sky map.
// Pure helpers so every keybinding is testable without a DOM.
import { neighbourInDirection } from './geometry.ts';
import type { BoardGeom, Direction } from './geometry.ts';

export type BoardShortcut = 'kindle' | 'drift' | 'brace' | 'rekindle' | 'cancel';

export type BoardKeyCommand =
  | { type: 'move'; dir: Direction }
  | { type: 'activate' }
  | { type: 'shortcut'; action: BoardShortcut };

const KEY_DIR: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/**
 * Translate a keyboard event key on a focused shard into a board command.
 * Ignores modified keys (Ctrl/Meta/Alt) so browser shortcuts keep working.
 */
export function boardKeyCommand(
  key: string,
  mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): BoardKeyCommand | null {
  if (mods.ctrlKey || mods.metaKey || mods.altKey) return null;
  const dir = KEY_DIR[key];
  if (dir) return { type: 'move', dir };
  if (key === 'Enter' || key === ' ') return { type: 'activate' };
  if (key === 'Escape') return { type: 'shortcut', action: 'cancel' };
  switch (key.toLowerCase()) {
    case 'k':
      return { type: 'shortcut', action: 'kindle' };
    case 'd':
      return { type: 'shortcut', action: 'drift' };
    case 'b':
      return { type: 'shortcut', action: 'brace' };
    case 'r':
      return { type: 'shortcut', action: 'rekindle' };
    default:
      return null;
  }
}

/**
 * Move from `fromId` along linked shards in `dir`, falling back to the nearest shard in `dir`
 * when no linked neighbour lies in that half-plane (delegates to geometry.neighbourInDirection).
 */
export function nextShardInDirection(geom: BoardGeom, fromId: number, dir: Direction): number | null {
  return neighbourInDirection(geom, fromId, dir);
}
