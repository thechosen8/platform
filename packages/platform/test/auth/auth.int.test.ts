import { account, session, user } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCOUNT_SESSION_IDLE_MS,
  isPlaceholderEmail,
  resolveSession,
  SESSION_LIFETIME_SECONDS,
  SESSION_REFRESH_SECONDS,
} from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, FIXTURE_SECRET, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T008 against the library and a real PostgreSQL: what the configuration of createAuth does.

const DAY_MS = 86_400_000;
const REFRESH = { refreshAfterMs: SESSION_REFRESH_SECONDS * 1000 };

describe.skipIf(skipDatabaseTests)('createAuth on PostgreSQL (T008)', () => {
  let fixture: AuthFixture;

  beforeAll(async () => {
    fixture = await createAuthFixture();
  }, 30_000);

  afterAll(async () => {
    await fixture.close();
  });

  const userRow = async (id: string) => (await fixture.database.db.select().from(user).where(eq(user.id, id)))[0];
  const sessionsOf = (userId: string) => fixture.database.db.select().from(session).where(eq(session.userId, userId));
  const userCount = async () => (await fixture.database.db.select({ id: user.id }).from(user)).length;
  const headersOf = (browser: Browser) => new Headers({ cookie: browser.header() });

  /** Moves a user's sessions into the past, as if last refreshed `days` ago. */
  async function ageSessions(userId: string, days: number): Promise<void> {
    const refreshedAt = new Date(Date.now() - days * DAY_MS);
    await fixture.database.db
      .update(session)
      .set({ updatedAt: refreshedAt, expiresAt: new Date(refreshedAt.getTime() + SESSION_LIFETIME_SECONDS * 1000) })
      .where(eq(session.userId, userId));
  }

  describe('a guest', () => {
    it('is a user with no name, a lower-case placeholder address and the guest flag', async () => {
      const guest = await fixture.newGuest();
      expect(guest.response.status).toBe(200);
      const row = await userRow(guest.id);
      expect(row).toMatchObject({ name: '', isAnonymous: true, emailVerified: false, deletedAt: null });
      expect(isPlaceholderEmail(row?.email ?? '')).toBe(true);
      expect(row?.email).toBe(row?.email.toLowerCase());
    });

    it('gets a session of 90 days in a cookie that scripts cannot read, SameSite=Lax', async () => {
      const guest = await fixture.newGuest();
      const cookie = guest.response.headers.getSetCookie().find((line) => line.startsWith('chosen8.session_token='));
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax/i);
      expect(cookie).toMatch(/;\s*Path=\//i);
      expect(cookie).toMatch(new RegExp(`Max-Age=${SESSION_LIFETIME_SECONDS}\\b`, 'i'));
      // Plain http on the loopback address: the browser would drop a Secure cookie here.
      expect(cookie).not.toMatch(/;\s*Secure/i);
      const [row] = await sessionsOf(guest.id);
      const lifetimeMs = (row?.expiresAt.getTime() ?? 0) - Date.now();
      expect(lifetimeMs).toBeGreaterThan(89 * DAY_MS);
      expect(lifetimeMs).toBeLessThanOrEqual(90 * DAY_MS);
    });

    it('cannot create a second user by signing up: GUEST_USE_UPGRADE, and nothing is written', async () => {
      const guest = await fixture.newGuest();
      const users = await userCount();
      const response = await fixture.post(guest.browser, '/sign-up/email', {
        name: '',
        email: `second-${Date.now()}@chosen8.example`,
        password: FIXTURE_PASSWORD,
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'GUEST_USE_UPGRADE' });
      expect(await userCount()).toBe(users);
    });

    it('is not removed by the library\'s delete routes', async () => {
      const guest = await fixture.newGuest();
      expect((await fixture.post(guest.browser, '/delete-anonymous-user', {})).status).toBe(400);
      expect((await fixture.post(guest.browser, '/delete-user', {})).status).toBe(404);
      expect(await userRow(guest.id)).toBeDefined();
      expect(await sessionsOf(guest.id)).toHaveLength(1);
    });
  });

  describe('an account', () => {
    it('is stored with its address in lower case, and its password only as a hash', async () => {
      const email = `Mixed.Case-${Date.now()}@Chosen8.Example`;
      const response = await fixture.post(new Browser(), '/sign-up/email', { name: '', email, password: FIXTURE_PASSWORD });
      expect(response.status).toBe(200);
      const id = ((await response.json()) as { user: { id: string } }).user.id;
      expect((await userRow(id))?.email).toBe(email.toLowerCase());
      const [credential] = await fixture.database.db.select().from(account).where(eq(account.userId, id));
      expect(credential?.providerId).toBe('credential');
      expect(credential?.password).toBeTruthy();
      expect(credential?.password).not.toContain(FIXTURE_PASSWORD);
    });

    it('is not removed by the library\'s delete route', async () => {
      const owner = await fixture.newAccount();
      expect((await fixture.post(owner.browser, '/delete-user', { password: FIXTURE_PASSWORD })).status).toBe(404);
      expect(await userRow(owner.id)).toBeDefined();
    });
  });

  describe('a bearer token (D2)', () => {
    it('works in the signed form the server hands out', async () => {
      const owner = await fixture.newAccount();
      expect(owner.bearer).toContain('.');
      const response = await fixture.get(new Browser(), '/get-session', { authorization: `Bearer ${owner.bearer}` });
      expect(((await response.json()) as { user: { id: string } } | null)?.user.id).toBe(owner.id);
    });

    it('is refused as the bare value of session.token, and with a signature made from another secret', async () => {
      const owner = await fixture.newAccount();
      const [row] = await sessionsOf(owner.id);
      const bare = row?.token ?? '';
      expect(bare.length).toBeGreaterThan(10);
      expect(owner.bearer.startsWith(bare)).toBe(true);

      for (const token of [bare, `${bare}.`, `${bare}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, owner.bearer.slice(0, -2)]) {
        const response = await fixture.get(new Browser(), '/get-session', { authorization: `Bearer ${token}` });
        expect(await response.json(), token === bare ? 'the bare token' : 'a wrong signature').toBeNull();
      }
    });
  });

  describe('resolveSession (D6)', () => {
    it('finds nothing without a cookie or token', async () => {
      expect(await resolveSession(fixture.auth, fixture.database.db, new Headers(), REFRESH)).toEqual({
        identity: null,
        ended: false,
        responseHeaders: null,
      });
    });

    it('gives the identity of a fresh session and never the token', async () => {
      const guest = await fixture.newGuest();
      const resolved = await resolveSession(fixture.auth, fixture.database.db, headersOf(guest.browser), REFRESH);
      expect(resolved.identity).toMatchObject({ userId: guest.id, isGuest: true, emailVerified: false });
      expect(resolved.responseHeaders).toBeNull();
      const [row] = await sessionsOf(guest.id);
      expect(JSON.stringify(resolved)).not.toContain(row?.token ?? 'missing');

      const owner = await fixture.newAccount();
      const account = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), REFRESH);
      expect(account.identity).toMatchObject({ userId: owner.id, isGuest: false, email: owner.email });
    });

    it('ends an account\'s session last refreshed 31 days ago, and removes it', async () => {
      const owner = await fixture.newAccount();
      await ageSessions(owner.id, 31);
      const resolved = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), REFRESH);
      expect(resolved).toEqual({ identity: null, ended: true, responseHeaders: null });
      expect(await sessionsOf(owner.id)).toEqual([]);
      // The library no longer knows the cookie either.
      expect(await (await fixture.get(owner.browser, '/get-session')).json()).toBeNull();
    });

    it('keeps a guest\'s session last refreshed 31 days ago, and refreshes it', async () => {
      const guest = await fixture.newGuest();
      await ageSessions(guest.id, 31);
      const resolved = await resolveSession(fixture.auth, fixture.database.db, headersOf(guest.browser), REFRESH);
      expect(resolved.identity?.userId).toBe(guest.id);
      expect(resolved.ended).toBe(false);
      expect(resolved.responseHeaders?.getSetCookie().some((line) => line.startsWith('chosen8.session_token='))).toBe(true);
      const [row] = await sessionsOf(guest.id);
      expect(Date.now() - (row?.updatedAt.getTime() ?? 0)).toBeLessThan(60_000);
      expect((row?.expiresAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(89 * DAY_MS);
    });

    it('keeps an account\'s session last refreshed 29 days ago, and refreshes it', async () => {
      const owner = await fixture.newAccount();
      await ageSessions(owner.id, 29);
      const resolved = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), REFRESH);
      expect(resolved.identity?.userId).toBe(owner.id);
      const [row] = await sessionsOf(owner.id);
      expect(Date.now() - (row?.updatedAt.getTime() ?? 0)).toBeLessThan(60_000);
    });

    it('does not write on a request when the session was refreshed less than a day ago', async () => {
      const owner = await fixture.newAccount();
      const [before] = await sessionsOf(owner.id);
      const resolved = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), REFRESH);
      expect(resolved.responseHeaders).toBeNull();
      expect(await sessionsOf(owner.id)).toEqual([before]);
    });

    it('measures the 30 days at the boundary with the clock it is given', async () => {
      const owner = await fixture.newAccount();
      const [row] = await sessionsOf(owner.id);
      const refreshedAt = row?.updatedAt.getTime() ?? 0;
      const justInside = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), {
        refreshAfterMs: Number.POSITIVE_INFINITY,
        now: () => refreshedAt + ACCOUNT_SESSION_IDLE_MS,
      });
      expect(justInside.identity?.userId).toBe(owner.id);
      const justOutside = await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), {
        refreshAfterMs: Number.POSITIVE_INFINITY,
        now: () => refreshedAt + ACCOUNT_SESSION_IDLE_MS + 1,
      });
      expect(justOutside).toMatchObject({ identity: null, ended: true });
    });

    it('finds nothing for a guest\'s session past its 90 days, and for a removed one', async () => {
      const guest = await fixture.newGuest();
      await ageSessions(guest.id, 91);
      expect((await resolveSession(fixture.auth, fixture.database.db, headersOf(guest.browser), REFRESH)).identity).toBeNull();

      const owner = await fixture.newAccount();
      await fixture.database.db.delete(session).where(eq(session.userId, owner.id));
      expect((await resolveSession(fixture.auth, fixture.database.db, headersOf(owner.browser), REFRESH)).identity).toBeNull();
    });

    it('resolves a signed bearer token like the cookie, and not the bare token', async () => {
      const owner = await fixture.newAccount();
      const signed = await resolveSession(fixture.auth, fixture.database.db, new Headers({ authorization: `Bearer ${owner.bearer}` }), REFRESH);
      expect(signed.identity?.userId).toBe(owner.id);
      const [row] = await sessionsOf(owner.id);
      const bare = await resolveSession(fixture.auth, fixture.database.db, new Headers({ authorization: `Bearer ${row?.token}` }), REFRESH);
      expect(bare.identity).toBeNull();
    });
  });

  it('wrote no secret, token or password into the library\'s log lines during all of the above', async () => {
    const tokens = (await fixture.database.db.select({ token: session.token }).from(session)).map((row) => row.token);
    const hashes = (await fixture.database.db.select({ password: account.password }).from(account)).map((row) => row.password ?? 'none');
    const text = fixture.logs.join('\n');
    for (const secret of [FIXTURE_SECRET, FIXTURE_PASSWORD, ...tokens, ...hashes]) expect(text).not.toContain(secret);
  });
});

describe.skipIf(skipDatabaseTests)('createAuth behind https', () => {
  it('marks the session cookie Secure and gives it the __Secure- name', async () => {
    const fixture = await createAuthFixture({ baseUrl: 'https://play.chosen8.example', allowedOrigins: ['https://play.chosen8.example'] });
    try {
      const guest = await fixture.newGuest();
      const cookie = guest.response.headers.getSetCookie().find((line) => line.startsWith('__Secure-chosen8.session_token='));
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/;\s*Secure/i);
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax/i);
    } finally {
      await fixture.close();
    }
  }, 30_000);
});
