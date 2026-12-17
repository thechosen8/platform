// Keyboard navigation and order shortcuts for the Lanternreach sky map.
// Pure helpers so every keybinding is testable without a DOM.
import { rekindleTargets } from '@chosen8/conquest-rules';
import type { MatchState } from '@chosen8/conquest-rules';
import { DIRECTIONS, neighbourInDirection } from './geometry.ts';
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

/** A linked shard counts as lying "that way" when it is within this angle of the arrow's direction. */
const LINK_CONE_DEG = 60;

/**
 * The linked neighbour of `fromId` closest to the arrow's direction, or null when no link leads
 * that way (within 60 degrees of it). Ties go to the nearer shard.
 */
export function linkedNeighbourInDirection(geom: BoardGeom, fromId: number, dir: Direction): number | null {
  const a = geom.shards[fromId];
  if (!a) return null;
  const d = DIRECTIONS[dir];
  const minCos = Math.cos((LINK_CONE_DEG * Math.PI) / 180);
  let best: number | null = null;
  let bestCos = -Infinity;
  let bestLen = Infinity;
  for (const id of a.def.links) {
    const b = geom.shards[id];
    if (!b || b.id === fromId) continue;
    const vx = b.c.x - a.c.x;
    const vy = b.c.y - a.c.y;
    const len = Math.hypot(vx, vy);
    if (len === 0) continue;
    const cosA = (vx * d.x + vy * d.y) / len;
    if (cosA < minCos) continue;
    if (cosA > bestCos + 1e-9 || (Math.abs(cosA - bestCos) <= 1e-9 && len < bestLen)) {
      best = b.id;
      bestCos = cosA;
      bestLen = len;
    }
  }
  return best;
}

/**
 * Where an arrow key takes the focus from `fromId`: along a link to the linked neighbour closest
 * to the arrow's direction; when no link leads that way, to the nearest shard in that direction
 * (geometry.neighbourInDirection); null at the edge of the map.
 */
export function nextShardInDirection(geom: BoardGeom, fromId: number, dir: Direction): number | null {
  return linkedNeighbourInDirection(geom, fromId, dir) ?? neighbourInDirection(geom, fromId, dir);
}

const ALL_DIRS: readonly Direction[] = ['up', 'down', 'left', 'right'];

/**
 * The largest number of arrow-key presses needed to move the focus between any two shards
 * (breadth-first over nextShardInDirection), or Infinity when some shard cannot be reached.
 */
export function arrowPressBound(geom: BoardGeom): number {
  const n = geom.shards.length;
  let worst = 0;
  for (let from = 0; from < n; from++) {
    const dist = new Array<number>(n).fill(-1);
    dist[from] = 0;
    const queue = [from];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head] as number;
      for (const dir of ALL_DIRS) {
        const next = nextShardInDirection(geom, cur, dir);
        if (next !== null && dist[next] === -1) {
          dist[next] = (dist[cur] as number) + 1;
          queue.push(next);
        }
      }
    }
    for (const d of dist) {
      if (d === -1) return Infinity;
      worst = Math.max(worst, d);
    }
  }
  return worst;
}

/** What a board shortcut does, decided from the match state alone; the session carries it out. */
export type ShortcutEffect =
  | { type: 'none' }
  | { type: 'deselect' }
  /** Select `shard` and Kindle one more spark on it. */
  | { type: 'kindle'; shard: number }
  /** Select `shard` and switch its Brace on or off. */
  | { type: 'brace'; shard: number }
  /** Same as Enter on `shard`: select it, or drift to it from the selected shard. */
  | { type: 'activate'; shard: number }
  /** Rekindle on `shard` (Adrift only). */
  | { type: 'rekindle'; shard: number };

export interface ShortcutContext {
  state: MatchState;
  /** The seat giving orders, or null when watching. */
  me: number | null;
  /** True while orders can be given. */
  planning: boolean;
  adrift: boolean;
  selected: number | null;
}

/**
 * The effect of a letter shortcut pressed on the focused shard `id`.
 * - Kindle and Brace act on the focused shard when it is the player's, else on the selected shard.
 * - Drift acts like Enter, except that on the already selected shard it does nothing (it never deselects).
 * - Rekindle works only while Adrift and only on a shard the rules allow.
 * - Cancel (Escape) deselects.
 */
export function boardShortcutEffect(ctx: ShortcutContext, action: BoardShortcut, id: number): ShortcutEffect {
  const { state, me } = ctx;
  if (!ctx.planning || me === null || !state.shards[id]) return { type: 'none' };
  if (action === 'cancel') return ctx.selected === null ? { type: 'none' } : { type: 'deselect' };
  if (ctx.adrift) {
    if (action === 'rekindle' && rekindleTargets(state, me).includes(id)) return { type: 'rekindle', shard: id };
    return { type: 'none' };
  }
  if (action === 'rekindle') return { type: 'none' };
  if (action === 'drift') return id === ctx.selected ? { type: 'none' } : { type: 'activate', shard: id };
  const own = (s: number | null): s is number => s !== null && state.shards[s]?.owner === me;
  const target = own(id) ? id : own(ctx.selected) ? ctx.selected : null;
  if (target === null) return { type: 'none' };
  return { type: action, shard: target };
}
