import { handleKey } from './format.ts';

/**
 * Generated guest handles start with this, and no account may take a handle that does
 * (spec edge case "A guest chooses a handle while upgrading"), so an account never looks like a guest.
 */
export const GUEST_HANDLE_PREFIX = 'guest-';

/**
 * Handles nobody may take (spec FR-020), in lower case. Matching ignores letter case.
 *
 * Kept by the platform: add a word here when a new route, role or system name appears. Entries
 * shorter than a handle can be are listed anyway, so the list reads as the full set of names.
 */
export const RESERVED_HANDLES: readonly string[] = [
  // The platform and its first game.
  'chosen8',
  'chosen-8',
  'chosen_8',
  'thechosen8',
  'the-chosen8',
  'the_chosen8',
  'lanternreach',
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
  'no-reply',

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
  'deleted-player',
  'deleted_player',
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

const reserved: ReadonlySet<string> = new Set(RESERVED_HANDLES);

/** True for a handle on the reserved list or starting with the guest prefix, in any letter case. */
export function isReservedHandle(handle: string): boolean {
  const key = handleKey(handle);
  return key.startsWith(GUEST_HANDLE_PREFIX) || reserved.has(key);
}
