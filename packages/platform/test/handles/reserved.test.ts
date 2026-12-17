import { describe, expect, it } from 'vitest';
import { GUEST_HANDLE_PREFIX, isReservedHandle, RESERVED_HANDLES } from '../../src/handles/reserved.ts';
import { checkHandle } from '../../src/handles/validate.ts';

describe('reserved handles (spec FR-020, story 4 scenario 5)', () => {
  it.each(['admin', 'support', 'chosen8'])('refuses the spec example %s', (handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it.each(['Admin', 'ADMIN', 'aDmIn', 'Support', 'SUPPORT', 'Chosen8', 'CHOSEN8', 'Moderator', 'API', 'Settings'])(
    'refuses %s: letter case does not get around the list',
    (handle) => {
      expect(isReservedHandle(handle)).toBe(true);
      expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
    },
  );

  it.each(['api', 'settings', 'signup', 'signin', 'reset', 'verify', 'welcome', 'privacy', 'terms', 'healthz'])(
    'reserves the route name %s (research R3)',
    (handle) => {
      expect(isReservedHandle(handle)).toBe(true);
    },
  );

  it.each(['moderator', 'staff', 'owner', 'system', 'official', 'deleted', 'anonymous', 'guest', 'lanternreach'])(
    'reserves the platform word or staff role %s',
    (handle) => {
      expect(isReservedHandle(handle)).toBe(true);
    },
  );

  it('keeps the list lower case, ASCII and free of repeats', () => {
    const seen = new Set<string>();
    for (const entry of RESERVED_HANDLES) {
      expect(entry, entry).toMatch(/^[a-z0-9_-]+$/);
      expect(seen.has(entry), `repeated: ${entry}`).toBe(false);
      seen.add(entry);
    }
    expect(seen.size).toBeGreaterThan(50);
  });

  it('leaves ordinary handles alone, also ones that contain a reserved word', () => {
    for (const handle of ['lumen_fox', 'administrate', 'supportive', 'apiary', 'mod_fan', 'guestbook', 'guesty', 'my-guest-1']) {
      expect(isReservedHandle(handle), handle).toBe(false);
      expect(checkHandle(handle).ok, handle).toBe(true);
    }
  });
});

describe('the guest prefix belongs to guests (spec edge case, tasks T013)', () => {
  it('is guest-', () => {
    expect(GUEST_HANDLE_PREFIX).toBe('guest-');
  });

  it.each([
    'guest-abc123',
    'guest-7k2m9x',
    'Guest-abc123',
    'GUEST-ABC123',
    'gUeSt-x',
    'guest-a',
    'guest--',
    'guest-_',
    'guest-admin',
    'guest-lumen_fox',
    'guest-' + 'z'.repeat(14),
  ])('refuses %s for an account as reserved', (handle) => {
    expect(isReservedHandle(handle)).toBe(true);
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });
});
