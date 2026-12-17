import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshAddress, PASSWORD, selectedRuntimes, SESSION_COOKIE, skipAccountsTests, startAccountsServer, type AccountsServer, type SignedIn } from '../helpers/accounts-server.ts';

// T033: signing out, ending the other sessions, and the list of an account's own sessions,
// through the real server (spec FR-015). Every value is made up.

// Each test makes several requests that hash a password.
vi.setConfig({ testTimeout: 30_000 });

interface SessionEntry {
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`sessions of an account on ${runtime} (T033)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const me = (headers: Record<string, string>) => app.request('/api/me', { headers });
    const sessionsOf = (cookie: string) => app.request('/api/me/sessions', { headers: { cookie } });
    const rows = async (userId: string) => (await app.sql<Array<{ n: number }>>`select count(*)::int as n from session where user_id = ${userId}`)[0]?.n;

    async function secondSession(account: SignedIn & { email: string }, address = '203.0.113.44', userAgent = 'made-up browser two'): Promise<Omit<SignedIn, 'userId'>> {
      const response = await app.signIn(account.email, PASSWORD, address, { 'user-agent': userAgent });
      expect(response.status).toBe(200);
      return app.sessionOf(response);
    }

    it('sign out ends the current session: its cookie and its bearer token get 401 afterwards', async () => {
      const account = await app.newAccount();
      const other = await secondSession(account);
      expect((await me({ cookie: account.cookie })).status).toBe(200);

      const out = await app.post('/api/auth/sign-out', {}, account.cookie);
      expect(out.status).toBe(200);
      // The browser is told to drop the cookie.
      const cleared = out.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`)) ?? '';
      expect(cleared).toMatch(/Max-Age=0/i);

      for (const headers of [{ cookie: account.cookie }, { authorization: `Bearer ${account.bearer}` }]) {
        const response = await me(headers);
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      }
      for (const path of ['/api/me/account', '/api/me/sessions']) {
        expect((await app.request(path, { headers: { cookie: account.cookie } })).status, path).toBe(401);
      }
      // The signed-out cookie can do nothing that needs the account.
      expect((await app.post('/api/auth/revoke-other-sessions', {}, account.cookie)).status).toBe(401);
      expect((await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another made-up passphrase' }, account.cookie)).status).toBe(401);
      expect((await app.post('/api/auth/change-email', { newEmail: 'someone-else@example.test' }, account.cookie)).status).toBe(401);
      expect((await app.post('/api/auth/send-verification-email', {}, account.cookie)).status).toBe(401);
      // Only that session ended.
      expect((await me({ cookie: other.cookie })).status).toBe(200);
      expect(await rows(account.userId)).toBe(1);
    });

    it('sign out other sessions ends all the others and keeps this one', async () => {
      const account = await app.newAccount();
      const second = await secondSession(account);
      const third = await secondSession(account, '203.0.113.45', 'made-up browser three');
      const bystander = await app.newAccount();
      expect(await rows(account.userId)).toBe(3);

      const response = await app.post('/api/auth/revoke-other-sessions', {}, second.cookie);
      expect(response.status).toBe(200);
      expect((await me({ cookie: second.cookie })).status).toBe(200);
      expect((await me({ cookie: account.cookie })).status).toBe(401);
      expect((await me({ cookie: third.cookie })).status).toBe(401);
      expect((await me({ authorization: `Bearer ${third.bearer}` })).status).toBe(401);
      expect((await me({ cookie: bystander.cookie })).status).toBe(200);
      expect(await rows(account.userId)).toBe(1);
      expect(await rows(bystander.userId)).toBe(1);
    });

    it('lists the account\'s own sessions, this one marked, without a token or an id', async () => {
      const account = await app.newAccount('203.0.113.43');
      const second = await secondSession(account);
      const bystander = await app.newAccount('203.0.113.99');

      const response = await sessionsOf(second.cookie);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const text = await response.text();
      const { sessions } = JSON.parse(text) as { sessions: SessionEntry[] };
      expect(sessions).toHaveLength(2);
      for (const entry of sessions) expect(Object.keys(entry).sort()).toEqual(['createdAt', 'current', 'ipAddress', 'lastUsedAt', 'userAgent']);
      expect(sessions.map((entry) => entry.current)).toEqual([true, false]);
      expect(sessions[0]).toMatchObject({ ipAddress: '203.0.113.44', userAgent: 'made-up browser two' });
      expect(sessions[1]).toMatchObject({ ipAddress: '203.0.113.43' });
      for (const entry of sessions) expect(Math.abs(Date.now() - Date.parse(entry.createdAt))).toBeLessThan(120_000);

      // No token of either session, no session id, and nothing of anyone else.
      const stored = await app.sql<Array<{ id: string; token: string; user_id: string }>>`select id, token, user_id from session`;
      expect(stored.length).toBeGreaterThanOrEqual(3);
      for (const row of stored) {
        expect(text).not.toContain(row.id);
        expect(text).not.toContain(row.token);
      }
      expect(text).not.toContain('203.0.113.99');
      expect(text).not.toContain(bystander.userId);
      expect(text).not.toContain(account.userId);

      const asBystander = (await (await sessionsOf(bystander.cookie)).json()) as { sessions: SessionEntry[] };
      expect(asBystander.sessions).toHaveLength(1);
      expect(asBystander.sessions[0]).toMatchObject({ current: true, ipAddress: '203.0.113.99' });
    });

    it('takes no word from the request about whose sessions to list', async () => {
      const account = await app.newAccount('203.0.113.50');
      const bystander = await app.newAccount('203.0.113.51');
      const response = await app.request(`/api/me/sessions?userId=${bystander.userId}&user_id=${bystander.userId}`, { headers: { cookie: account.cookie, 'x-user-id': bystander.userId } });
      const { sessions } = (await response.json()) as { sessions: SessionEntry[] };
      expect(sessions.map((entry) => entry.ipAddress)).toEqual(['203.0.113.50']);
    });

    it('the library\'s list, which carries tokens, and its ending of one session by token are closed', async () => {
      const account = await app.newAccount();
      const second = await secondSession(account);
      const list = await app.request('/api/auth/list-sessions', { headers: { cookie: account.cookie } });
      expect(list.status).toBe(404);
      const [row] = await app.sql<Array<{ token: string }>>`select token from session where user_id = ${account.userId} limit 1`;
      const revoke = await app.post('/api/auth/revoke-session', { token: row?.token }, account.cookie);
      expect(revoke.status).toBe(404);
      expect(await rows(account.userId)).toBe(2);
      expect((await me({ cookie: second.cookie })).status).toBe(200);
    });

    it('tells an account its own address, and a guest none', async () => {
      const account = await app.newAccount();
      const own = await app.request('/api/me/account', { headers: { cookie: account.cookie } });
      expect(own.status).toBe(200);
      expect(own.headers.get('cache-control')).toBe('no-store');
      expect(await own.json()).toEqual({ email: account.email, emailVerified: false });

      const guest = await app.newGuest();
      const asGuest = await app.request('/api/me/account', { headers: { cookie: guest.cookie } });
      const text = await asGuest.text();
      expect(JSON.parse(text)).toEqual({ email: null, emailVerified: false });
      expect(text).not.toContain('@');

      for (const path of ['/api/me/account', '/api/me/sessions']) {
        const signedOut = await app.request(path);
        expect(signedOut.status, path).toBe(401);
        const madeUp = await app.request(path, { headers: { cookie: `${SESSION_COOKIE}=made-up.made-up` } });
        expect(madeUp.status, path).toBe(401);
      }
    });

    it('a changed password ends the other sessions whatever the client asks for (finding 8)', async () => {
      for (const asked of [{ revokeOtherSessions: false }, {}, { revokeOtherSessions: 'no' }]) {
        const account = await app.newAccount();
        const second = await secondSession(account);
        const newPassword = 'another made-up passphrase';
        app.secrets.push(newPassword);
        const changed = await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword, ...asked }, account.cookie);
        expect(changed.status).toBe(200);
        const fresh = app.sessionOf(changed);
        expect((await me({ cookie: fresh.cookie })).status).toBe(200);
        expect((await me({ cookie: second.cookie })).status).toBe(401);
        expect((await me({ authorization: `Bearer ${second.bearer}` })).status).toBe(401);
        expect((await me({ cookie: account.cookie })).status).toBe(401);
        expect(await rows(account.userId)).toBe(1);
      }
    });

    it.each([
      ['a form that is also a JSON object', 'application/x-www-form-urlencoded', (newPassword: string) => JSON.stringify({ currentPassword: 'x', newPassword: 'y', z: `&currentPassword=${encodeURIComponent(PASSWORD)}&newPassword=${encodeURIComponent(newPassword)}&revokeOtherSessions=false&y=` })],
      ['a form', 'application/x-www-form-urlencoded', (newPassword: string) => `currentPassword=${encodeURIComponent(PASSWORD)}&newPassword=${encodeURIComponent(newPassword)}`],
      ['JSON sent as plain text', 'text/plain', (newPassword: string) => JSON.stringify({ currentPassword: PASSWORD, newPassword })],
      ['a new password that is no text', 'application/json', () => JSON.stringify({ currentPassword: PASSWORD, newPassword: ['made-up'] })],
    ])('a password change sent as %s is refused before the library: 400 BAD_REQUEST, nothing changed', async (_name, contentType, bodyOf) => {
      const account = await app.newAccount();
      const second = await secondSession(account);
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      const response = await fetch(`${app.server.url}/api/auth/change-password`, {
        method: 'POST',
        headers: { origin: app.webOrigin, cookie: account.cookie, 'content-type': contentType },
        body: bodyOf(newPassword),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
      expect((await me({ cookie: second.cookie })).status).toBe(200);
      expect((await app.signIn(account.email, newPassword)).status).toBe(401);
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
    });

    it.each([
      ['another origin', { origin: 'https://elsewhere.example.test' }],
      ['an origin that only starts like the site\'s', { origin: 'SITE.elsewhere.example.test' }],
      ['the origin "null"', { origin: 'null' }],
      ['no origin', { origin: '' }],
    ])('a password change and signing the other devices out are refused from %s by the server\'s own check (finding 12)', async (_name, headers) => {
      const account = await app.newAccount();
      const second = await secondSession(account);
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      const origin = headers.origin.startsWith('SITE') ? `${app.webOrigin}${headers.origin.slice(4)}` : headers.origin;
      const send = (path: string, body: unknown) =>
        fetch(`${app.server.url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: account.cookie, ...(origin === '' ? {} : { origin }) },
          body: JSON.stringify(body),
        });
      for (const [path, body] of [
        ['/api/auth/change-password', { currentPassword: PASSWORD, newPassword }],
        ['/api/auth/revoke-other-sessions', {}],
        ['/api/auth/revoke-sessions', {}],
        ['/api/auth/sign-out', {}],
      ] as const) {
        const response = await send(path, body);
        expect(response.status, path).toBe(403);
        // The code is the server's (`originGuard`), which answers before the library is asked.
        const answer = (await response.json()) as Record<string, unknown>;
        expect(Object.keys(answer).sort(), path).toEqual(['code', 'message']);
        expect(answer['code'], path).toBe('ORIGIN_NOT_ALLOWED');
        expect(response.headers.getSetCookie(), path).toEqual([]);
      }
      expect((await me({ cookie: account.cookie })).status).toBe(200);
      expect((await me({ cookie: second.cookie })).status).toBe(200);
      expect(await rows(account.userId)).toBe(2);
      expect((await app.signIn(account.email, newPassword)).status).toBe(401);
    });

    it('no answer below /api/auth/ may be kept by a cache, whoever made it (finding 6)', async () => {
      const account = await app.newAccount();
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      const address = { 'x-forwarded-for': freshAddress() };
      const answers: Array<[string, number, Response]> = [
        ['sign-in', 200, await app.signIn(account.email)],
        ['sign-in, wrong password', 401, await app.signIn(account.email, 'not the made-up password')],
        ['sign-in, no address', 400, await app.signIn(account.email, PASSWORD, null)],
        ['sign-up, refused', 400, await app.signUp({})],
        ['reset request', 200, await app.askReset(account.email)],
        ['reset, made-up token', 400, await app.post('/api/auth/reset-password', { token: 'madeUpTokenThatNobodyWasSent0', newPassword })],
        ['verify, made-up token', 400, await app.post('/api/auth/verify-email', { token: 'made-up' })],
        ['change-password, wrong', 400, await app.post('/api/auth/change-password', { currentPassword: 'not the made-up password', newPassword }, account.cookie)],
        ['change-password', 200, await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword }, account.cookie)],
        ['change-password, signed out', 401, await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword })],
        ['revoke-other-sessions, signed out', 401, await app.post('/api/auth/revoke-other-sessions', {})],
        ['get-session', 200, await app.request('/api/auth/get-session', { headers: { cookie: account.cookie } })],
        ['a closed route', 404, await app.request('/api/auth/list-sessions', { headers: { cookie: account.cookie } })],
        ['an unknown route', 404, await app.post('/api/auth/made-up', {})],
        ['the origin check', 403, await app.post('/api/auth/sign-out', {}, undefined, { origin: 'https://elsewhere.example.test' })],
        ['guest sign-in', 200, await app.guestSignIn()],
        ['requirements', 200, await app.request('/api/auth/sign-up/requirements', { headers: address })],
      ];
      const fresh = await app.newAccount();
      answers.push(['revoke-other-sessions', 200, await app.post('/api/auth/revoke-other-sessions', {}, fresh.cookie)]);
      answers.push(['sign-out', 200, await app.post('/api/auth/sign-out', {}, fresh.cookie)]);
      for (const [name, status, response] of answers) {
        expect(response.status, name).toBe(status);
        expect(response.headers.get('cache-control'), name).toBe('no-store');
      }
    });

    it('a wrong current password changes nothing, and another origin is refused', async () => {
      const account = await app.newAccount();
      const second = await secondSession(account);
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);

      const wrong = await app.post('/api/auth/change-password', { currentPassword: 'not the password', newPassword, revokeOtherSessions: true }, account.cookie);
      expect(wrong.status).toBe(400);
      expect((await me({ cookie: second.cookie })).status).toBe(200);
      expect((await app.signIn(account.email, newPassword)).status).toBe(401);

      const crossOrigin = await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword, revokeOtherSessions: true }, account.cookie, { origin: 'https://elsewhere.example.test' });
      expect(crossOrigin.status).toBe(403);

      const changed = await app.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword, revokeOtherSessions: true }, account.cookie);
      expect(changed.status).toBe(200);
      const fresh = app.sessionOf(changed);
      expect((await me({ cookie: fresh.cookie })).status).toBe(200);
      expect((await me({ cookie: second.cookie })).status).toBe(401);
      expect(await rows(account.userId)).toBe(1);
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(401);
      expect((await app.signIn(account.email, newPassword)).status).toBe(200);
      // The answer carries no token in its body: the session comes as the cookie and the header.
      expect(await app.sql`select count(*)::int as n from session where user_id = ${account.userId}`).toEqual([{ n: 2 }]);
    });

    it('wrote no session token, address or password to its output', () => {
      const output = app.output();
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      expect(output).not.toContain('@example.test');
      expect(output).not.toContain('203.0.113.');
    });
  });
}
