import { describe, expect, it } from 'vitest';
import {
  GUEST_HANDLE_PREFIX,
  handleSkeleton,
  isReservedHandle,
  RESERVED_ANYWHERE,
  RESERVED_GENERIC,
  RESERVED_HANDLES,
  RESERVED_IMPERSONATION,
} from '../../src/handles/reserved.ts';
import { generateGuestHandle, isGuestHandle } from '../../src/handles/guest.ts';
import { checkHandle } from '../../src/handles/validate.ts';

// Both groups whole, so that removing, adding or moving an entry is a visible change to this file too.

// Names someone could pose as: refused as they are and with digits after them.
const EXPECTED_IMPERSONATION = [
  // The platform and its first game.
  'chosen8', 'thechosen8', 'lanternreach', 'conquest', 'platform', 'official', 'system', 'server', 'service',
  // Staff and roles.
  'admin', 'admins', 'administrator', 'mod', 'mods', 'moderator', 'moderators', 'staff', 'owner', 'operator',
  'root', 'sysadmin', 'superuser', 'support', 'help', 'helpdesk', 'security', 'abuse', 'legal', 'billing',
  'contact', 'info', 'dev', 'developer', 'postmaster', 'webmaster', 'hostmaster', 'noreply',
  // Identities the system itself shows.
  'bot', 'bots', 'deleted', 'deletedplayer',
];

// Routes and generic words: refused only as they are.
const EXPECTED_GENERIC = [
  // Routes and addresses.
  'api', 'ws', 'u', 'www', 'app', 'auth', 'callback', 'settings', 'signup', 'signin', 'signout', 'login',
  'logout', 'register', 'reset', 'verify', 'welcome', 'privacy', 'terms', 'health', 'healthz', 'about',
  'static', 'assets', 'play', 'lobby', 'room', 'rooms', 'match', 'matches', 'game', 'games', 'replay',
  'replays', 'leaderboard', 'leaderboards', 'profile', 'profiles', 'account', 'accounts', 'user', 'users',
  'me', 'export', 'delete',
  // Generic words the interface uses.
  'team', 'guest', 'guests', 'anonymous', 'anon', 'unknown', 'nobody', 'everyone', 'all', 'none', 'null',
  'undefined', 'player', 'players', 'spectator', 'spectators', 'you', 'self',
];

const EXPECTED_LIST = [...EXPECTED_IMPERSONATION, ...EXPECTED_GENERIC];

describe('the reserved list', () => {
  it('is exactly these two groups, with no name in both', () => {
    expect([...RESERVED_IMPERSONATION].sort()).toEqual([...EXPECTED_IMPERSONATION].sort());
    expect([...RESERVED_GENERIC].sort()).toEqual([...EXPECTED_GENERIC].sort());
    expect(RESERVED_IMPERSONATION.filter((entry) => RESERVED_GENERIC.includes(entry))).toEqual([]);
  });

  it('is exactly this list', () => {
    expect([...RESERVED_HANDLES].sort()).toEqual([...EXPECTED_LIST].sort());
    expect(RESERVED_HANDLES).toHaveLength(EXPECTED_LIST.length);
  });

  it('is written as skeletons: lower case, no separators, no repeats', () => {
    for (const entry of RESERVED_HANDLES) {
      expect(entry, entry).toMatch(/^[a-z0-9]+$/);
      expect(handleSkeleton(entry), entry).toBe(entry);
    }
    expect(new Set(RESERVED_HANDLES).size).toBe(RESERVED_HANDLES.length);
  });

  it('names the platform and the game as refused anywhere inside a handle', () => {
    expect([...RESERVED_ANYWHERE].sort()).toEqual(['chosen8', 'lanternreach', 'thechosen8']);
    for (const name of RESERVED_ANYWHERE) expect(RESERVED_HANDLES).toContain(name);
  });
});

describe('handle skeleton', () => {
  it.each([
    ['Admin_', 'admin'],
    ['no-reply', 'noreply'],
    ['The-Chosen_8', 'thechosen8'],
    ['a_-_b', 'ab'],
    ['lumen_fox', 'lumenfox'],
    ['X99', 'x99'],
  ])('of %s is %s', (handle, skeleton) => {
    expect(handleSkeleton(handle)).toBe(skeleton);
  });
});

describe('reserved handles (spec FR-020, story 4 scenario 5)', () => {
  it.each(['admin', 'support', 'chosen8'])('refuses the spec example %s', (handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each(EXPECTED_LIST.filter((entry) => entry.length >= 3))('refuses the listed name %s', (handle) => {
    expect(isReservedHandle(handle)).toBe(true);
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each(['Admin', 'ADMIN', 'aDmIn', 'Support', 'SUPPORT', 'Chosen8', 'CHOSEN8', 'Moderator', 'API', 'Settings'])(
    'refuses %s: letter case does not get around the list',
    (handle) => {
      expect(isReservedHandle(handle)).toBe(true);
      expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
    },
  );

  it.each([
    'Admin_', 'admin-', 'ad_min', 'a-d-m-i-n', 'mod_', 'system_', 'api_', 'no_reply', 'no-reply', 'deleted-player',
    'deleted_player', 'sign_up', 'leader-board',
  ])('refuses %s: a separator does not get around the list', (handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each([
    'admin1', 'admin_1', 'Admin-007', 'mod2', 'mod_2', 'support24', 'support99', 'bot7', 'Bots_12', 'staff_99',
    'system1', 'official2', 'security01', 'deleted1', 'deleted_player_2', 'conquest', 'Conquest_1', 'dev01',
  ])('refuses %s: trailing digits do not get around a name someone could pose as', (handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each(EXPECTED_IMPERSONATION.filter((entry) => entry.length >= 3 && entry.length <= 18))(
    'refuses the name %s with digits after it',
    (entry) => {
      expect(checkHandle(`${entry}1`)).toEqual({ ok: false, reason: 'reserved' });
      expect(checkHandle(`${entry}_42`)).toEqual({ ok: false, reason: 'reserved' });
    },
  );

  it.each([
    'player1', 'user42', 'game5', 'lobby2', 'api1', 'team7', 'room_101', 'match3', 'all4', 'none0', 'you2',
    'settings9', 'anon42', 'players_2027', 'Profile-1',
  ])('leaves %s alone: a route or a generic word followed by digits impersonates nobody', (handle) => {
    expect(isReservedHandle(handle)).toBe(false);
    expect(checkHandle(handle).ok).toBe(true);
  });

  it.each(EXPECTED_GENERIC.filter((entry) => entry.length >= 3 && entry.length <= 18 && !entry.startsWith('guest')))(
    'refuses the word %s only as it is, not with digits after it',
    (entry) => {
      expect(checkHandle(entry)).toEqual({ ok: false, reason: 'reserved' });
      expect(checkHandle(`${entry}_`)).toEqual({ ok: false, reason: 'reserved' });
      expect(checkHandle(`${entry}1`).ok).toBe(true);
    },
  );

  it.each([
    'Lanternreach_', 'lantern-reach', 'the-chosen-8', 'chosen8_official', 'official_chosen8', 'chosen8fan', 'xchosen8',
    'my_lantern_reach', 'Chosen-8-News', 'lanternreach2027', 'thechosen8x',
  ])('refuses %s: the platform\'s and the game\'s name are refused anywhere inside a handle', (handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each([
    'lumen_fox', 'administrate', 'supportive', 'apiary', 'mod_fan', 'my-guest-1', 'x99', 'player_one', 'all4one',
    'botanist', 'userland', 'gamer42', 'teammate', 'devon', 'helper7', 'rooted', 'infinity', 'deleted_scenes',
    'chosen_one', 'lantern_keeper', 'conquestador', 'a1b2c3', 'Zed-9_x',
  ])('leaves the ordinary handle %s alone', (handle) => {
    expect(isReservedHandle(handle)).toBe(false);
    expect(checkHandle(handle).ok).toBe(true);
  });

  it.each(['u123', 'me2', 'ws99', 'u_1', 'me-42'])(
    'leaves %s alone: a listed name shorter than a handle is not matched through trailing digits',
    (handle) => {
      expect(checkHandle(handle).ok).toBe(true);
    },
  );

  it.each(['adm1n', 'Adrnin', 'm0derator', 'supp0rt', 'ch0sen8'])(
    'does not fold look-alike characters: %s is not refused (with the owner, issue #8)',
    (handle) => {
      expect(checkHandle(handle).ok).toBe(true);
    },
  );
});

describe('an account can never look like a guest (spec edge case, tasks T013)', () => {
  it('keeps guest- as the prefix of generated handles', () => {
    expect(GUEST_HANDLE_PREFIX).toBe('guest-');
  });

  it.each([
    'guest-abc123', 'guest-7k2m9x', 'Guest-abc123', 'GUEST-ABC123', 'gUeSt-x', 'guest-a', 'guest--', 'guest-_',
    'guest-admin', 'guest-lumen_fox', 'guest-' + 'z'.repeat(14),
  ])('refuses %s, which starts with guest-', (handle) => {
    expect(isReservedHandle(handle)).toBe(true);
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each([
    'Guest_abc123', 'guestabc123', 'guest_7k2m9x', 'GUEST7k2m9x', 'g-u-e-s-t-1', 'gu_est_abc', 'guest1', 'guests',
    'guestbook', 'guesty', 'Guest__x',
  ])('refuses %s, whose skeleton starts with guest', (handle) => {
    expect(isReservedHandle(handle)).toBe(true);
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it('still recognises every generated guest handle as a guest handle, which only the generator hands out', () => {
    for (let n = 0; n < 200; n += 1) {
      const handle = generateGuestHandle();
      expect(isGuestHandle(handle)).toBe(true);
      expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
    }
  });

  it('does not refuse a handle only because guest appears later in it', () => {
    for (const handle of ['my-guest-1', 'theguest', 'be_my_guest']) {
      expect(checkHandle(handle).ok, handle).toBe(true);
    }
  });
});
