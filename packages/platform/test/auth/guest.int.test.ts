import { profiles, session, user } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GUEST_HANDLE_ATTEMPTS, GUEST_SIGN_IN_PATH, isGuestSignIn } from '../../src/auth/index.ts';
import { isGuestHandle, isReservedHandle } from '../../src/handles/index.ts';
import { Browser, createAuthFixture, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T023: a guest's `profiles` row is written in the same transaction as its `user` row, or the
// sign-in fails as a whole. Every value here is made up.

describe.skipIf(skipDatabaseTests)('a guest and its profile (T023)', () => {
  /** What the next guests are handed as handles; empty means the real generator. */
  const queue: string[] = [];
  let handed = 0;
  let fixture: AuthFixture;
  let db: AuthFixture['database']['db'];

  beforeAll(async () => {
    fixture = await createAuthFixture({
      generateGuestHandle: () => {
        handed += 1;
        const next = queue.shift();
        if (next !== undefined) return next;
        // Unique within this test database; the real generator has its own unit test.
        return `guest-${(handed + 1_000_000).toString(32).padStart(6, '0').replace(/[ilou]/g, 'z')}`;
      },
    });
    db = fixture.database.db;
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  const counts = async () => ({
    users: (await db.select({ id: user.id }).from(user)).length,
    profiles: (await db.select({ id: profiles.userId }).from(profiles)).length,
    sessions: (await db.select({ id: session.id }).from(session)).length,
  });

  it('writes the profile with the user: a guest handle, the user id as seed, the guest flag and last seen', async () => {
    const guest = await fixture.newGuest();
    expect(guest.response.status).toBe(200);
    const [row] = await db.select().from(profiles).where(eq(profiles.userId, guest.id));
    expect(row).toBeDefined();
    expect(isGuestHandle(row?.handle ?? '')).toBe(true);
    // The form no account may take (packages/platform/src/handles/reserved.ts).
    expect(isReservedHandle(row?.handle ?? '')).toBe(true);
    expect(row).toMatchObject({ avatarSeed: guest.id, isGuest: true, displayName: null, handleChangedAt: null, termsVersion: null });
    expect(Math.abs(Date.now() - (row?.lastSeenAt.getTime() ?? 0))).toBeLessThan(60_000);
    expect(Math.abs(Date.now() - (row?.createdAt.getTime() ?? 0))).toBeLessThan(60_000);
    const [stored] = await db.select().from(user).where(eq(user.id, guest.id));
    expect(stored).toMatchObject({ isAnonymous: true, name: '', image: null });
  });

  it('tries another handle when the generated one is taken (a forced collision)', async () => {
    queue.push('guest-c0111d');
    const first = await fixture.newGuest();
    expect(first.response.status).toBe(200);

    // The next guest draws the same handle, then the same in other letter case, then a free one.
    queue.push('guest-c0111d', 'GUEST-C0111D', 'guest-free01');
    const before = handed;
    const second = await fixture.newGuest();
    expect(second.response.status).toBe(200);
    expect(handed - before).toBe(3);
    const [row] = await db.select().from(profiles).where(eq(profiles.userId, second.id));
    expect(row?.handle).toBe('guest-free01');
    expect((await db.select().from(profiles).where(eq(profiles.userId, first.id)))[0]?.handle).toBe('guest-c0111d');
    // The refused attempts left the transaction usable: the user and its session are there.
    expect(await db.select().from(session).where(eq(session.userId, second.id))).toHaveLength(1);
  });

  it('fails as a whole when no handle is free: no user, no profile, no session, no cookie', async () => {
    queue.push('guest-taken1');
    expect((await fixture.newGuest()).response.status).toBe(200);
    const before = await counts();

    for (let i = 0; i < GUEST_HANDLE_ATTEMPTS; i += 1) queue.push('guest-taken1');
    const browser = new Browser();
    await expect(fixture.post(browser, GUEST_SIGN_IN_PATH, {})).rejects.toMatchObject({ name: 'GuestHandleUnavailableError' });
    expect(queue).toHaveLength(0);
    expect(await counts()).toEqual(before);
    expect(browser.header()).toBe('');
  });

  it('fails as a whole when the profile cannot be written for another reason', async () => {
    const before = await counts();
    // Not a handle the database accepts (the format check), so the insert is refused and not retried.
    queue.push('9-not-a-handle');
    const drawn = handed;
    const browser = new Browser();
    await expect(fixture.post(browser, GUEST_SIGN_IN_PATH, {})).rejects.toBeInstanceOf(Error);
    expect(handed - drawn).toBe(1);
    expect(await counts()).toEqual(before);
    expect(browser.header()).toBe('');
  });

  it('rolls the guest back when the library answers the sign-in with an error after the user was written', async () => {
    // A session cannot be written for this guest: the session table refuses the row.
    const before = await counts();
    const sqlText = 'ALTER TABLE "session" ADD CONSTRAINT session_refused_in_test CHECK (false) NOT VALID';
    await db.execute(sqlText);
    try {
      const browser = new Browser();
      const outcome = await fixture.post(browser, GUEST_SIGN_IN_PATH, {}).then(
        (response) => response.status,
        () => 'thrown' as const,
      );
      expect(outcome === 'thrown' || outcome >= 400).toBe(true);
      expect(browser.header()).toBe('');
    } finally {
      await db.execute('ALTER TABLE "session" DROP CONSTRAINT session_refused_in_test');
    }
    expect(await counts()).toEqual(before);
  });

  it('refuses to create a guest outside the sign-in transaction (a direct call of the library)', async () => {
    const before = await counts();
    await expect(fixture.auth.api.signInAnonymous({ headers: new Headers() })).rejects.toBeInstanceOf(Error);
    expect(await counts()).toEqual(before);
  });

  it('an account created by sign-up gets its own profile, not a guest\'s', async () => {
    const account = await fixture.newAccount();
    const rows = await db.select().from(profiles).where(eq(profiles.userId, account.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isGuest).toBe(false);
    expect(rows[0]?.handle.startsWith('guest-')).toBe(false);
  });

  it('knows a guest sign-in by method and path only', () => {
    const at = (path: string, method = 'POST') => new Request(`http://127.0.0.1:3000${path}`, { method });
    expect(isGuestSignIn(at('/api/auth/sign-in/anonymous'), '/api/auth')).toBe(true);
    expect(isGuestSignIn(at('/api/auth/sign-in/anonymous/'), '/api/auth')).toBe(true);
    expect(isGuestSignIn(at('/api/auth/sign-in/anonymous?x=1'), '/api/auth')).toBe(true);
    expect(isGuestSignIn(at('/api/auth/sign-in/anonymous', 'GET'), '/api/auth')).toBe(false);
    expect(isGuestSignIn(at('/api/auth/sign-in/email'), '/api/auth')).toBe(false);
    expect(isGuestSignIn(at('/api/auth/sign-in/anonymous/more'), '/api/auth')).toBe(false);
  });
});

// Review of PR #35, finding 2: the two ways out of the transaction that the real configuration
// does not take today. Each needs a configuration of its own.
describe.skipIf(skipDatabaseTests)('a guest sign-in that is rolled back hands out no session (T023)', () => {
  const countsOf = async (db: AuthFixture['database']['db']) => ({
    users: (await db.select({ id: user.id }).from(user)).length,
    profiles: (await db.select({ id: profiles.userId }).from(profiles)).length,
    sessions: (await db.select({ id: session.id }).from(session)).length,
  });

  it('an error answer after the user, the profile and the session were written leaves with no cookie and no token', async () => {
    // A hook that runs after the route: by then the library has made the session and put its
    // cookie and token on the answer. It answers with an error instead of throwing one through.
    const fixture = await createAuthFixture({}, (options) => ({
      ...options,
      hooks: {
        ...options.hooks,
        after: createAuthMiddleware(async (ctx) => {
          if (ctx.path === GUEST_SIGN_IN_PATH) throw new APIError('BAD_REQUEST', { code: 'REFUSED_IN_TEST', message: 'Refused in a test.' });
        }),
      },
    }));
    try {
      const db = fixture.database.db;
      const response = await fixture.auth.handler(
        new Request(`${fixture.baseUrl}/api/auth${GUEST_SIGN_IN_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: fixture.baseUrl },
          body: '{}',
        }),
      );
      // An answer, not a throw: the line under test is the one that turns it into a roll-back.
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'REFUSED_IN_TEST' });
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get('set-auth-token')).toBeNull();
      expect(await countsOf(db)).toEqual({ users: 0, profiles: 0, sessions: 0 });
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('a sign-in that ended without a profile fails as a whole', async () => {
    // A configuration whose after-hook writes no profile; the guard before the user row stays.
    const fixture = await createAuthFixture({}, (options) => ({
      ...options,
      databaseHooks: {
        ...options.databaseHooks,
        user: { ...options.databaseHooks.user, create: { before: options.databaseHooks.user.create.before } },
      },
    }));
    try {
      const browser = new Browser();
      await expect(fixture.post(browser, GUEST_SIGN_IN_PATH, {})).rejects.toThrow('guest sign-in ended without a profile');
      expect(browser.header()).toBe('');
      expect(await countsOf(fixture.database.db)).toEqual({ users: 0, profiles: 0, sessions: 0 });
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
