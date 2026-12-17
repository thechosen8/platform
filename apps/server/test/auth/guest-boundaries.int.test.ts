import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshAddress, OTHER_CLIENT_ORIGIN, PASSWORD, selectedRuntimes, signUpBody, SESSION_COOKIE, skipAccountsTests, startAccountsServer, type AccountsServer, type SignedIn } from '../helpers/accounts-server.ts';

// T021: what a guest must not see or do, and what one session must not get about another
// identity from `GET /api/me` (spec FR-004). Every value here is made up.
//
// `GET /api/profiles/:handle` and `PATCH /api/me/profile` are built by later tasks (T048, T049).
// Until then the two groups about them pass through the answer of an unknown route; they are
// here so that those routes cannot arrive without the refusal.

interface Me {
  userId: string;
  handle: string | null;
  avatarSeed: string;
  isGuest: boolean;
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`guest boundaries on ${runtime} (T021)`, () => {
    let app: AccountsServer;
    let guestA: SignedIn;
    let guestB: SignedIn;
    let account: SignedIn & { email: string; handle: string };
    let handleA: string;
    let handleB: string;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      guestA = await app.newGuest();
      guestB = await app.newGuest();
      account = await app.newAccount();
      const handles = await app.sql<Array<{ user_id: string; handle: string }>>`select user_id, handle from profiles`;
      handleA = handles.find((row) => row.user_id === guestA.userId)?.handle ?? '';
      handleB = handles.find((row) => row.user_id === guestB.userId)?.handle ?? '';
      expect(handleA).toMatch(/^guest-/);
      expect(handleB).toMatch(/^guest-/);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const me = (headers: Record<string, string>, suffix = '') => app.request(`/api/me${suffix}`, { headers });
    const profileRow = async (userId: string) =>
      (await app.sql`select handle, display_name, is_guest, handle_changed_at, xmin::text as xmin from profiles where user_id = ${userId}`)[0];

    describe('a guest has no public profile', () => {
      it.each([
        ['the guest itself', () => ({ cookie: guestA.cookie })],
        ['another guest', () => ({ cookie: guestB.cookie })],
        ['an account', () => ({ cookie: account.cookie })],
        ['a visitor', () => ({})],
      ] as Array<[string, () => Record<string, string>]>)('GET /api/profiles/<guest handle> answers 404 to %s', async (_name, headers) => {
        for (const handle of [handleA, handleA.toUpperCase()]) {
          const response = await app.request(`/api/profiles/${handle}`, { headers: headers() });
          expect(response.status).toBe(404);
          const text = await response.text();
          expect(JSON.parse(text)).toEqual({ code: 'NOT_FOUND', message: expect.any(String) as string });
          expect(text).not.toContain(guestA.userId);
          expect(text.toLowerCase()).not.toContain(handleA);
        }
      });
    });

    describe('a guest cannot change a profile', () => {
      it.each([
        ['its own handle', () => ({ handle: 'Chosen_Name' })],
        ['its own display name', () => ({ displayName: 'Chosen Name' })],
        ['the guest flag', () => ({ isGuest: false })],
        ['another identity', () => ({ userId: guestB.userId, displayName: 'Chosen Name' })],
      ] as Array<[string, () => Record<string, unknown>]>)('PATCH /api/me/profile is refused for %s, and nothing changes', async (_name, body) => {
        const before = [await profileRow(guestA.userId), await profileRow(guestB.userId)];
        for (const headers of [
          { origin: app.webOrigin, cookie: guestA.cookie },
          { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${guestA.bearer}` },
        ]) {
          const response = await app.request('/api/me/profile', { method: 'PATCH', headers, body: body() });
          expect([401, 403, 404]).toContain(response.status);
          const answer = (await response.json()) as Record<string, unknown>;
          expect(Object.keys(answer).sort()).toEqual(['code', 'message']);
        }
        expect([await profileRow(guestA.userId), await profileRow(guestB.userId)]).toEqual(before);
      });

      it('nor through the library: its update route is closed', async () => {
        const response = await app.request('/api/auth/update-user', {
          method: 'POST',
          headers: { origin: app.webOrigin, cookie: guestA.cookie },
          body: { name: 'Chosen Name', isAnonymous: false },
        });
        expect(response.status).toBe(404);
        expect(await app.sql`select name, is_anonymous from "user" where id = ${guestA.userId}`).toEqual([{ name: '', is_anonymous: true }]);
      });
    });

    describe('GET /api/me never returns another identity\'s data', () => {
      const others = () => [
        { name: 'guest B', userId: guestB.userId, handle: handleB },
        { name: 'the account', userId: account.userId, handle: account.handle },
      ];

      async function expectOnlyA(response: Response): Promise<void> {
        expect(response.status).toBe(200);
        const text = await response.text();
        const body = JSON.parse(text) as Me;
        expect(body).toMatchObject({ userId: guestA.userId, handle: handleA, avatarSeed: guestA.userId, isGuest: true });
        for (const other of others()) {
          expect(text, other.name).not.toContain(other.userId);
          if (other.handle !== null) expect(text, other.name).not.toContain(other.handle);
        }
      }

      it('each session gets its own identity', async () => {
        const a = (await (await me({ cookie: guestA.cookie })).json()) as Me;
        const b = (await (await me({ cookie: guestB.cookie })).json()) as Me;
        const c = (await (await me({ cookie: account.cookie })).json()) as Me;
        expect(a).toMatchObject({ userId: guestA.userId, handle: handleA, isGuest: true });
        expect(b).toMatchObject({ userId: guestB.userId, handle: handleB, isGuest: true });
        expect(c).toMatchObject({ userId: account.userId, handle: account.handle, isGuest: false });
      });

      it('nothing in the request can name another identity', async () => {
        await expectOnlyA(await me({ cookie: guestA.cookie }, `?userId=${guestB.userId}&handle=${handleB}&user_id=${guestB.userId}`));
        await expectOnlyA(await me({ cookie: guestA.cookie, 'x-user-id': guestB.userId, 'x-handle': handleB }));
        await expectOnlyA(await me({ cookie: guestA.cookie }, `?id=${account.userId}`));
      });

      it('a path that names another identity is not a route', async () => {
        for (const path of [`/api/me/${guestB.userId}`, `/api/users/${guestB.userId}`, `/api/me/${handleB}`]) {
          const response = await app.request(path, { headers: { cookie: guestA.cookie } });
          expect(response.status, path).toBe(404);
          const text = await response.text();
          expect(text).not.toContain(guestB.userId);
          expect(text).not.toContain(handleB);
        }
      });

      it('another identity\'s session is not opened by its id, its bare token or a signature of one\'s own', async () => {
        const [row] = await app.sql<Array<{ id: string; token: string }>>`select id, token from "session" where user_id = ${guestB.userId}`;
        expect(row).toBeDefined();
        const bare = row?.token ?? '';
        const signatureOfA = guestA.bearer.split('.').slice(1).join('.');
        for (const headers of [
          { cookie: `${SESSION_COOKIE}=${bare}` },
          { cookie: `${SESSION_COOKIE}=${row?.id ?? ''}` },
          { cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${bare}.${signatureOfA}`)}` },
          { authorization: `Bearer ${bare}` },
          { authorization: `Bearer ${bare}.${signatureOfA}` },
          { authorization: `Bearer ${guestB.userId}` },
        ]) {
          const response = await me(headers);
          expect(response.status).toBe(401);
          expect(await response.text()).not.toContain(guestB.userId);
        }
      });

      it('no session, no identity', async () => {
        const response = await me({});
        expect(response.status).toBe(401);
        const text = await response.text();
        for (const part of [guestA.userId, guestB.userId, account.userId, handleA, handleB]) expect(text).not.toContain(part);
      });

      it('the answer is not kept by a cache that could hand it to someone else', async () => {
        for (const headers of [{ cookie: guestA.cookie }, { cookie: account.cookie }, {}]) {
          expect((await me(headers)).headers.get('cache-control')).toBe('no-store');
        }
      });
    });

    describe('GET /api/me never returns an address or anything of the session', () => {
      it('not the guest\'s placeholder address, not the account\'s real one', async () => {
        const emails = await app.sql<Array<{ id: string; email: string }>>`select id, email from "user"`;
        const guestEmail = emails.find((row) => row.id === guestA.userId)?.email ?? '';
        expect(guestEmail).toMatch(/placeholder\.invalid$/);
        expect(emails.find((row) => row.id === account.userId)?.email).toBe(account.email);
        for (const signedIn of [guestA, account]) {
          for (const headers of [{ cookie: signedIn.cookie }, { authorization: `Bearer ${signedIn.bearer}` }]) {
            const text = await (await me(headers)).text();
            expect(Object.keys(JSON.parse(text) as object)).not.toContain('email');
            for (const part of ['@', 'placeholder', 'invalid', guestEmail, account.email, 'chosen8.example']) expect(text, part).not.toContain(part);
          }
        }
      });

      it('not the session\'s token, id or address', async () => {
        const [row] = await app.sql<Array<{ id: string; token: string; ip_address: string | null }>>`
          select id, token, ip_address from "session" where user_id = ${guestA.userId}`;
        const response = await me({ cookie: guestA.cookie });
        const text = await response.text();
        for (const part of [row?.id ?? '-', row?.token ?? '-', row?.ip_address || '-', 'token', 'session']) expect(text, part).not.toContain(part);
        expect(response.headers.getSetCookie()).toEqual([]);
      });
    });

    describe('a guest stays a guest', () => {
      it('cannot make itself an account by signing up in the guest session', async () => {
        const users = await app.count('user');
        const response = await app.request('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { origin: app.webOrigin, cookie: guestA.cookie, 'x-forwarded-for': freshAddress() },
          body: signUpBody('guest-a-wants-in@chosen8.example'),
        });
        expect(response.status).toBe(403);
        expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
        expect(await app.count('user')).toBe(users);
        expect(((await (await me({ cookie: guestA.cookie })).json()) as Me).isGuest).toBe(true);
      });
    });
  });
}
