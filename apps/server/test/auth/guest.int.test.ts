import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshAddress, OTHER_CLIENT_ORIGIN, PASSWORD, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer } from '../helpers/accounts-server.ts';

// T019: play as a guest through the real server process, on Bun and on Node, with a real
// database and Redis (spec FR-001, FR-002). T025: `last_seen_at`. Every value here is made up.

const ME_KEYS = ['avatarSeed', 'createdAt', 'displayName', 'emailVerified', 'handle', 'handleChangeAllowedAt', 'isGuest', 'userId', 'verified'];
const GUEST_HANDLE = /^guest-[0-9a-hjkmnp-tv-z]{6}$/;

interface ProfileRow {
  handle: string;
  display_name: string | null;
  avatar_seed: string;
  is_guest: boolean;
  last_seen_at: Date;
  created_at: Date;
  xmin: string;
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`play as a guest on ${runtime} (T019)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const me = (headers: Record<string, string>) => app.request('/api/me', { headers });
    const profileOf = async (userId: string) =>
      (await app.sql<ProfileRow[]>`select handle, display_name, avatar_seed, is_guest, last_seen_at, created_at, xmin::text as xmin from profiles where user_id = ${userId}`)[0];

    it('one request without any input creates the user and its profile: a guest handle, the id as avatar seed', async () => {
      const users = await app.count('user');
      const response = await app.guestSignIn();
      expect(response.status).toBe(200);
      const { cookieLine } = app.sessionOf(response);
      const body = (await response.json()) as { user: { id: string } };
      expect(await app.count('user')).toBe(users + 1);

      const stored = await app.sql`select is_anonymous, name, image, email_verified from "user" where id = ${body.user.id}`;
      expect(stored).toEqual([{ is_anonymous: true, name: '', image: null, email_verified: false }]);
      const profile = await profileOf(body.user.id);
      expect(profile).toMatchObject({ avatar_seed: body.user.id, is_guest: true, display_name: null });
      expect(profile?.handle).toMatch(GUEST_HANDLE);
      expect(Math.abs(Date.now() - (profile?.last_seen_at.getTime() ?? 0))).toBeLessThan(60_000);

      // The cookie is not readable by scripts and outlives the browser session (FR-002: 30 days at least).
      expect(cookieLine).toMatch(/HttpOnly/i);
      expect(cookieLine).toMatch(/SameSite=Lax/i);
      const maxAge = Number(/Max-Age=(\d+)/i.exec(cookieLine)?.[1] ?? 0);
      expect(maxAge).toBeGreaterThanOrEqual(30 * 24 * 60 * 60);
    });

    it('GET /api/me gives the guest its identity in the contract\'s fields, marked as a guest', async () => {
      const guest = await app.newGuest();
      const response = await me({ cookie: guest.cookie });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(ME_KEYS);
      const profile = await profileOf(guest.userId);
      expect(body).toEqual({
        userId: guest.userId,
        handle: profile?.handle,
        displayName: null,
        isGuest: true,
        emailVerified: false,
        verified: false,
        avatarSeed: guest.userId,
        createdAt: profile?.created_at.toISOString(),
        handleChangeAllowedAt: null,
      });
      expect(body['handle']).toMatch(GUEST_HANDLE);
    });

    it('the cookie keeps the same identity on later requests, and the token does for another client', async () => {
      const guest = await app.newGuest();
      const users = await app.count('user');
      const first = (await (await me({ cookie: guest.cookie })).json()) as { userId: string; handle: string };
      const second = (await (await me({ cookie: guest.cookie })).json()) as { userId: string; handle: string };
      expect(first.userId).toBe(guest.userId);
      expect(second).toEqual(first);
      const byToken = (await (await me({ authorization: `Bearer ${guest.bearer}`, origin: OTHER_CLIENT_ORIGIN })).json()) as { userId: string; handle: string };
      expect(byToken).toEqual(first);
      expect(await app.count('user')).toBe(users);
    });

    it('two guests are two identities with two handles', async () => {
      const a = await app.newGuest();
      const b = await app.newGuest();
      expect(a.userId).not.toBe(b.userId);
      const handles = [(await profileOf(a.userId))?.handle, (await profileOf(b.userId))?.handle];
      expect(new Set(handles).size).toBe(2);
    });

    it('an account gets the same fields, with the handle it chose', async () => {
      const account = await app.newAccount();
      const body = (await (await me({ cookie: account.cookie })).json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(ME_KEYS);
      expect(body).toMatchObject({ userId: account.userId, handle: account.handle, isGuest: false, emailVerified: false, avatarSeed: account.userId });
    });

    it('an account whose profile is missing gets the same fields, with no handle', async () => {
      const account = await app.newAccount();
      // Sign-up writes the profile with the account; a row without one is only ever a fault, and the route still answers.
      await app.sql`delete from profiles where user_id = ${account.userId}`;
      const body = (await (await me({ cookie: account.cookie })).json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(ME_KEYS);
      expect(body).toMatchObject({
        userId: account.userId,
        handle: null,
        displayName: null,
        isGuest: false,
        emailVerified: false,
        verified: false,
        avatarSeed: account.userId,
        handleChangeAllowedAt: null,
      });
      expect(JSON.stringify(body)).not.toContain('@');
    });

    describe('last_seen_at is written at most once an hour per session (T025)', () => {
      // The request does not wait for the write, so a test that expects one looks until it is
      // there, and a test that expects none gives a write that was started time to land.
      const writtenSince = async (userId: string, xmin: string | undefined) => {
        const deadline = Date.now() + 5000;
        for (;;) {
          const row = await profileOf(userId);
          if (row?.xmin !== xmin || Date.now() > deadline) return row;
          await new Promise((next) => setTimeout(next, 25));
        }
      };
      const settled = () => new Promise((next) => setTimeout(next, 300));

      it('does no write for requests inside the hour', async () => {
        const guest = await app.newGuest();
        const before = await profileOf(guest.userId);
        for (let i = 0; i < 12; i += 1) expect((await me({ cookie: guest.cookie })).status).toBe(200);
        expect((await app.request('/api/auth/get-session', { headers: { cookie: guest.cookie } })).status).toBe(200);
        await settled();
        const after = await profileOf(guest.userId);
        // `xmin` names the transaction that last wrote the row: unchanged means not written at all.
        expect(after?.xmin).toBe(before?.xmin);
        expect(after?.last_seen_at.getTime()).toBe(before?.last_seen_at.getTime());
      });

      it('writes once when the stored time is more than an hour old, and not again', async () => {
        const guest = await app.newGuest();
        await app.sql`update profiles set last_seen_at = now() - interval '61 minutes' where user_id = ${guest.userId}`;
        const stale = await profileOf(guest.userId);
        // The first request of this session since the server started looks, and writes.
        expect((await me({ cookie: guest.cookie })).status).toBe(200);
        const written = await writtenSince(guest.userId, stale?.xmin);
        expect(written?.xmin).not.toBe(stale?.xmin);
        expect(Math.abs(Date.now() - (written?.last_seen_at.getTime() ?? 0))).toBeLessThan(60_000);

        for (let i = 0; i < 12; i += 1) expect((await me({ cookie: guest.cookie })).status).toBe(200);
        await settled();
        expect((await profileOf(guest.userId))?.xmin).toBe(written?.xmin);
      });

      it('does not hold up the answer while the profile row is locked, and writes once the lock is gone', async () => {
        const guest = await app.newGuest();
        await app.sql`update profiles set last_seen_at = now() - interval '2 hours' where user_id = ${guest.userId}`;
        const stale = await profileOf(guest.userId);
        let release: () => void = () => {};
        const held = new Promise<void>((done) => (release = done));
        let locked: () => void = () => {};
        const isLocked = new Promise<void>((done) => (locked = done));
        // Another transaction holds the row, as a profile edit or the guest clean-up would.
        const holder = app.sql.begin(async (tx) => {
          await tx`select 1 from profiles where user_id = ${guest.userId} for update`;
          locked();
          await held;
        });
        try {
          await isLocked;
          const asked = Date.now();
          // The first request of this session since the server started: the one that looks.
          // Given up on after 5 seconds, so a server that waits for the lock fails here and the
          // lock is still released below.
          const response = await Promise.race([me({ cookie: guest.cookie }), new Promise<null>((late) => setTimeout(() => late(null), 5000))]);
          const took = Date.now() - asked;
          expect(response, 'an answer while the row is locked').not.toBeNull();
          expect(response?.status).toBe(200);
          expect(((await response?.json()) as { userId: string }).userId).toBe(guest.userId);
          expect(took, 'the answer while the row is locked').toBeLessThan(2000);
          // Still locked, so still unwritten.
          expect((await profileOf(guest.userId))?.xmin).toBe(stale?.xmin);
        } finally {
          release();
          await holder;
        }
        const written = await writtenSince(guest.userId, stale?.xmin);
        expect(written?.xmin).not.toBe(stale?.xmin);
        expect(Math.abs(Date.now() - (written?.last_seen_at.getTime() ?? 0))).toBeLessThan(60_000);
      }, 30_000);

      it('a second session of the same identity inside the hour writes nothing either', async () => {
        const account = await app.newAccount();
        await app.sql`update profiles set last_seen_at = now() - interval '2 hours' where user_id = ${account.userId}`;
        const stale = await profileOf(account.userId);
        expect((await me({ cookie: account.cookie })).status).toBe(200);
        const written = await writtenSince(account.userId, stale?.xmin);
        expect(Math.abs(Date.now() - (written?.last_seen_at.getTime() ?? 0))).toBeLessThan(60_000);

        const signIn = await app.request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin: app.webOrigin, 'x-forwarded-for': freshAddress() },
          body: { email: account.email, password: PASSWORD },
        });
        expect(signIn.status).toBe(200);
        const second = app.sessionOf(signIn);
        expect(second.cookie).not.toBe(account.cookie);
        for (let i = 0; i < 3; i += 1) expect((await me({ cookie: second.cookie })).status).toBe(200);
        await settled();
        expect((await profileOf(account.userId))?.xmin).toBe(written?.xmin);
      });

      it('a request without a session writes nothing', async () => {
        const guest = await app.newGuest();
        await app.sql`update profiles set last_seen_at = now() - interval '3 hours' where user_id = ${guest.userId}`;
        const stale = await profileOf(guest.userId);
        expect((await me({})).status).toBe(401);
        expect((await me({ cookie: 'chosen8.session_token=made-up.made-up' })).status).toBe(401);
        await settled();
        expect((await profileOf(guest.userId))?.xmin).toBe(stale?.xmin);
      });
    });

    it('wrote no token, cookie or address to its output', async () => {
      // Run last: by now every test above has added what it was given.
      const output = app.output();
      const tokens = await app.sql<Array<{ token: string }>>`select token from "session"`;
      for (const secret of [...app.secrets, ...tokens.map((row) => row.token)].filter((value) => value.length > 0)) expect(output).not.toContain(secret);
      expect(output).not.toContain('2001:db8');
      expect(output).not.toContain('placeholder.invalid');
      expect(output).not.toContain('@chosen8.example');
      expect(output).not.toContain('"last_seen_failed"');
    });
  });
}
