import { HANDLE_MIN_LENGTH, handleKey } from './format.ts';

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
 * Names nobody may take (spec FR-020), as skeletons. A handle is refused when its skeleton, or
 * its skeleton without trailing digits, is on this list.
 *
 * Kept by the platform: add a word here when a new route, role or system name appears.
 * `test/handles/reserved.test.ts` pins the whole list.
 */
export const RESERVED_HANDLES: readonly string[] = [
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
  'team',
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

  // Names the interface uses for someone who is not an account.
  'guest',
  'guests',
  'anonymous',
  'anon',
  'deleted',
  'deletedplayer',
  'unknown',
  'nobody',
  'everyone',
  'all',
  'none',
  'null',
  'undefined',
  'bot',
  'bots',
  'player',
  'players',
  'spectator',
  'spectators',
  'you',
  'self',
];

/** The platform's and the game's names: refused anywhere inside a handle's skeleton. */
export const RESERVED_ANYWHERE: readonly string[] = ['chosen8', 'thechosen8', 'lanternreach'];

const reserved: ReadonlySet<string> = new Set(RESERVED_HANDLES);

/**
 * True for a handle no account may take:
 * - its skeleton starts with `guest`;
 * - its skeleton contains the platform's or the game's name;
 * - its skeleton is on the list;
 * - its skeleton without trailing digits is on the list (`admin1`, `mod_2`). This last rule skips
 *   listed names shorter than a handle can be (`u`, `me`, `ws`), so `me2` stays free.
 */
export function isReservedHandle(handle: string): boolean {
  const skeleton = handleSkeleton(handle);
  if (skeleton.startsWith(GUEST_SKELETON_PREFIX)) return true;
  if (RESERVED_ANYWHERE.some((name) => skeleton.includes(name))) return true;
  if (reserved.has(skeleton)) return true;
  const withoutDigits = skeleton.replace(/[0-9]+$/, '');
  return withoutDigits.length >= HANDLE_MIN_LENGTH && reserved.has(withoutDigits);
}
