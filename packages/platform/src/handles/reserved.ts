import { handleKey } from './format.ts';

/** Generated guest handles start with this (research R2). */
export const GUEST_HANDLE_PREFIX = 'guest-';

/** No account may take a handle whose skeleton starts with this, so an account never looks like a guest. */
const GUEST_SKELETON_PREFIX = 'guest';

/**
 * What a reserved name is compared on: the handle in lower case with `_` and `-` removed, so
 * `Admin_`, `ad-min` and `admin` are one name. Look-alike characters (`1` for `l`, `0` for `o`)
 * are not folded; that is with the owner (issue #8).
 */
export function handleSkeleton(handle: string): string {
  return handleKey(handle).replace(/[_-]/g, '');
}

/**
 * Names someone could pose as (spec FR-020), as skeletons: the platform, the game, staff, roles
 * and the identities the system itself shows. A handle is refused when its skeleton is one of
 * these, also with digits after it (`admin1`, `mod_2`, `bot7`).
 *
 * Kept by the platform: add a name here when a new role or system identity appears.
 * `test/handles/reserved.test.ts` pins both groups whole.
 */
export const RESERVED_IMPERSONATION: readonly string[] = [
  // The platform and its first game.
  'chosen8',
  'thechosen8',
  'lanternreach',
  'conquest',
  'platform',
  'official',
  'system',
  'server',
  'service',

  // Staff and roles.
  'admin',
  'admins',
  'administrator',
  'mod',
  'mods',
  'moderator',
  'moderators',
  'staff',
  'owner',
  'operator',
  'root',
  'sysadmin',
  'superuser',
  'support',
  'help',
  'helpdesk',
  'security',
  'abuse',
  'legal',
  'billing',
  'contact',
  'info',
  'dev',
  'developer',
  'postmaster',
  'webmaster',
  'hostmaster',
  'noreply',

  // Identities the system itself shows.
  'bot',
  'bots',
  'deleted',
  'deletedplayer',
];

/**
 * Routes and generic words, as skeletons. A handle is refused only when its skeleton is exactly
 * one of these: `player` is reserved, `player1` is an ordinary handle that impersonates nobody.
 */
export const RESERVED_GENERIC: readonly string[] = [
  // Routes and addresses.
  'api',
  'ws',
  'u',
  'www',
  'app',
  'auth',
  'callback',
  'settings',
  'signup',
  'signin',
  'signout',
  'login',
  'logout',
  'register',
  'reset',
  'verify',
  'welcome',
  'privacy',
  'terms',
  'health',
  'healthz',
  'about',
  'static',
  'assets',
  'play',
  'lobby',
  'room',
  'rooms',
  'match',
  'matches',
  'game',
  'games',
  'replay',
  'replays',
  'leaderboard',
  'leaderboards',
  'profile',
  'profiles',
  'account',
  'accounts',
  'user',
  'users',
  'me',
  'export',
  'delete',

  // Generic words the interface uses.
  'team',
  'guest',
  'guests',
  'anonymous',
  'anon',
  'unknown',
  'nobody',
  'everyone',
  'all',
  'none',
  'null',
  'undefined',
  'player',
  'players',
  'spectator',
  'spectators',
  'you',
  'self',
];

/** Every reserved name: both groups. */
export const RESERVED_HANDLES: readonly string[] = [...RESERVED_IMPERSONATION, ...RESERVED_GENERIC];

/** The platform's and the game's names: refused anywhere inside a handle's skeleton. */
export const RESERVED_ANYWHERE: readonly string[] = ['chosen8', 'thechosen8', 'lanternreach'];

const reserved: ReadonlySet<string> = new Set(RESERVED_HANDLES);
const impersonation: ReadonlySet<string> = new Set(RESERVED_IMPERSONATION);

/**
 * True for a handle no account may take:
 * - its skeleton starts with `guest`;
 * - its skeleton contains the platform's or the game's name;
 * - its skeleton is a reserved name of either group;
 * - its skeleton without trailing digits is a name someone could pose as (`admin1`, `mod_2`).
 */
export function isReservedHandle(handle: string): boolean {
  const skeleton = handleSkeleton(handle);
  if (skeleton.startsWith(GUEST_SKELETON_PREFIX)) return true;
  if (RESERVED_ANYWHERE.some((name) => skeleton.includes(name))) return true;
  if (reserved.has(skeleton)) return true;
  return impersonation.has(skeleton.replace(/[0-9]+$/, ''));
}
