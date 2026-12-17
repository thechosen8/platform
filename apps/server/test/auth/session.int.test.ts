import { runMigrations } from '@chosen8/db/migrate';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshAddress, signUpBody } from '../helpers/accounts-server.ts';
import { clientAddress } from '../../src/middleware/session.ts';
import type { RuntimeName } from '../../src/runtime/adapter.ts';
import { getFreePort, spawnServer, type SpawnedServer } from '../helpers/spawn-server.ts';

// T018: the session middleware of T012 through the real server process, on Bun and on Node, with
// a real database. Every value here is made up.

const baseDatabaseUrl = process.env['DATABASE_URL'];
const requireDatabase = process.env['REQUIRE_DB_TESTS'] === '1';
const skip = !(baseDatabaseUrl && process.env['REDIS_URL']) && !requireDatabase;

function selectedRuntimes(): readonly RuntimeName[] {
  const requested = process.env['TEST_RUNTIME'];
  return requested === 'bun' || requested === 'node' ? [requested] : ['node', 'bun'];
}

const OTHER_CLIENT_ORIGIN = 'https://app.chosen8.example';
const FOREIGN_ORIGIN = 'https://elsewhere.example';
const AUTH_SECRET = 'fixture-auth-secret-0123456789-abcdef';
const PASSWORD = 'fixture-password-1';
const SESSION_COOKIE = 'chosen8.session_token';

interface SignedIn {
  readonly userId: string;
  /** `name=value` of the session cookie. */
  readonly cookie: string;
  /** The signed token of the `set-auth-token` header. */
  readonly bearer: string;
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skip)(`sessions over HTTP on ${runtime} (T018)`, () => {
    let scratch: ScratchDatabase;
    let sql: ReturnType<typeof postgres>;
    let server: SpawnedServer;
    let webOrigin: string;
    let seq = 0;
    /** Everything that must never show up in the server's output. */
    const secrets: string[] = [AUTH_SECRET, PASSWORD];

    beforeAll(async () => {
      if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for the session tests');
      scratch = await createScratchDatabase(baseDatabaseUrl);
      await runMigrations({ databaseUrl: scratch.url });
      sql = postgres(scratch.url, { max: 2, onnotice: () => {} });
      const port = await getFreePort();
      webOrigin = `http://127.0.0.1:${port}`;
      server = await spawnServer({
        runtime,
        port,
        env: {
          DATABASE_URL: scratch.url,
          AUTH_SECRET,
          ALLOWED_ORIGINS: `${webOrigin},${OTHER_CLIENT_ORIGIN}`,
          NODE_ENV: 'production',
          // Vitest sets TEST, with which the library takes a missing client address for 127.0.0.1.
          // Unset, as in a deployment, a missing address is stored as none.
          TEST: undefined,
          GOOGLE_CLIENT_ID: '',
          GOOGLE_CLIENT_SECRET: '',
          DISCORD_CLIENT_ID: '',
          DISCORD_CLIENT_SECRET: '',
          SMTP_USER: '',
          SMTP_PASSWORD: '',
          SMTP_SECURE: '',
        },
        readyTimeoutMs: 20_000,
      });
    }, 60_000);

    afterAll(async () => {
      await server?.stop();
      await sql?.end({ timeout: 5 });
      await scratch?.drop();
    }, 30_000);

    function request(path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Response> {
      return fetch(`${server.url}${path}`, {
        method: init.method ?? 'GET',
        headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: 'manual',
      });
    }

    function sessionOf(response: Response): { cookie: string; bearer: string } {
      const line = response.headers.getSetCookie().find((entry) => entry.startsWith(`${SESSION_COOKIE}=`)) ?? '';
      const cookie = line.split(';')[0] ?? '';
      const bearer = response.headers.get('set-auth-token') ?? '';
      expect(cookie.length).toBeGreaterThan(SESSION_COOKIE.length + 1);
      expect(bearer).toContain('.');
      secrets.push(cookie.slice(SESSION_COOKIE.length + 1), decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1)), bearer);
      return { cookie, bearer };
    }

    async function newAccount(forwardedFor = '203.0.113.7'): Promise<SignedIn & { email: string }> {
      seq += 1;
      const email = `player-${runtime}-${seq}@chosen8.example`;
      // Sign-ups are limited to 5 an hour per client address, so each comes from an address of its own.
      const signUp = await request('/api/auth/sign-up/email', { method: 'POST', headers: { origin: webOrigin, 'x-forwarded-for': freshAddress() }, body: signUpBody(email) });
      expect(signUp.status).toBe(200);
      // Signing up signs nobody in (FR-010); the session is the sign-in's.
      const response = await request('/api/auth/sign-in/email', { method: 'POST', headers: { origin: webOrigin, 'x-forwarded-for': forwardedFor }, body: { email, password: PASSWORD } });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, email, ...sessionOf(response) };
    }

    async function newGuest(): Promise<SignedIn> {
      // A guest sign-in is counted per client address (T024), so each guest here comes from its own.
      const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers: { origin: webOrigin, 'x-forwarded-for': freshAddress() }, body: {} });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, ...sessionOf(response) };
    }

    const me = (headers: Record<string, string>) => request('/api/me', { headers });

    async function sessionRows(userId: string) {
      return sql<Array<{ id: string; token: string; updated_at: Date; expires_at: Date; ip_address: string | null }>>`
        select id, token, updated_at, expires_at, ip_address from "session" where user_id = ${userId}`;
    }

    async function countUsers(): Promise<number> {
      const rows = await sql<Array<{ n: number }>>`select count(*)::int as n from "user"`;
      return rows[0]?.n ?? -1;
    }

    it('answers 401 with the shared error body when there is no session', async () => {
      const response = await me({});
      expect(response.status).toBe(401);
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('UNAUTHENTICATED');
      expect(typeof body['message']).toBe('string');
    });

    it('answers an unknown /api path with the shared error body', async () => {
      const response = await request('/api/no-such-route');
      expect(response.status).toBe(404);
      expect(((await response.json()) as { code: string }).code).toBe('NOT_FOUND');
    });

    it('knows an account by its cookie and a guest by theirs, and returns no address', async () => {
      const account = await newAccount();
      const asAccount = await me({ cookie: account.cookie });
      expect(asAccount.status).toBe(200);
      const body = (await asAccount.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['avatarSeed', 'createdAt', 'displayName', 'emailVerified', 'handle', 'handleChangeAllowedAt', 'isGuest', 'userId', 'verified']);
      expect(body).toMatchObject({ userId: account.userId, isGuest: false, emailVerified: false });
      expect(JSON.stringify(body)).not.toContain('@');

      const guest = await newGuest();
      const asGuest = await me({ cookie: guest.cookie });
      expect(asGuest.status).toBe(200);
      const guestBody = (await asGuest.json()) as Record<string, unknown>;
      expect(guestBody).toMatchObject({ userId: guest.userId, isGuest: true });
      expect(JSON.stringify(guestBody)).not.toContain('@');
    });

    it('stores the address the proxy names as the session address (research D4)', async () => {
      const account = await newAccount();
      expect((await sessionRows(account.userId)).map((row) => row.ip_address)).toEqual(['203.0.113.7']);
    });

    it.each([
      '203.0.113.9',
      '::ffff:203.0.113.10',
      '::ffff:cb00:710b',
      '2001:db8:1:2:3:4:5:6',
      '2001:DB8::1',
      '203.0.113.7, 198.51.100.1',
      'not-an-address',
      '203.0.113.7:4000',
    ])('reads the client address %s as the library stores it, or refuses the sign-in without one (finding 13)', async (forwardedFor) => {
      const expected = clientAddress(new Headers({ 'x-forwarded-for': forwardedFor }));
      const account = await newAccount();
      const signIn = await request('/api/auth/sign-in/email', { method: 'POST', headers: { origin: webOrigin, 'x-forwarded-for': forwardedFor }, body: { email: account.email, password: PASSWORD } });
      const rows = await sessionRows(account.userId);
      if (expected === null) {
        // The sign-in limit counts per client address, so a request without exactly one is refused before the library.
        expect(signIn.status).toBe(400);
        expect(await signIn.json()).toMatchObject({ code: 'CLIENT_ADDRESS_MISSING' });
        expect(rows).toHaveLength(1);
        return;
      }
      expect(signIn.status).toBe(200);
      expect(rows.map((row) => row.ip_address).sort()).toEqual(['203.0.113.7', expected].sort());
    });

    describe('error answers of the library\'s routes have the shared body (finding 14)', () => {
      it.each([
        ['POST', '/api/auth/get-access-token'],
        ['POST', '/api/auth/refresh-token'],
        ['GET', '/api/auth/account-info'],
        ['POST', '/api/auth/verify-password'],
        ['POST', '/api/auth/update-user'],
        ['GET', '/api/auth/no-such-route'],
      ])('%s %s is closed: 404 NOT_FOUND, also for a signed-in account', async (method, path) => {
        const account = await newAccount();
        const response = await request(path, {
          method,
          headers: { origin: webOrigin, cookie: account.cookie },
          ...(method === 'POST' ? { body: { providerId: 'google', password: PASSWORD, name: 'Chosen Name' } } : {}),
        });
        expect(response.status).toBe(404);
        const body = (await response.json()) as Record<string, unknown>;
        expect(body['code']).toBe('NOT_FOUND');
        expect(typeof body['message']).toBe('string');
        expect(await sql`select name, image from "user" where id = ${account.userId}`).toEqual([{ name: '', image: null }]);
      });

      it('a body the library does not accept gets a code and a message', async () => {
        const response = await request('/api/auth/sign-in/email', { method: 'POST', headers: { origin: webOrigin }, body: { email: 12 } });
        expect(response.status).toBe(400);
        const body = (await response.json()) as Record<string, unknown>;
        expect(typeof body['code']).toBe('string');
        expect(String(body['code']).length).toBeGreaterThan(0);
        expect(typeof body['message']).toBe('string');
      });

      it('a wrong password gets a code and a message, and says nothing about the address', async () => {
        const response = await request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin: webOrigin, 'x-forwarded-for': freshAddress() },
          body: { email: 'nobody-here@chosen8.example', password: PASSWORD },
        });
        expect(response.status).toBe(401);
        const body = (await response.json()) as Record<string, unknown>;
        expect(typeof body['code']).toBe('string');
        expect(typeof body['message']).toBe('string');
      });
    });

    describe('what the library\'s routes refuse, through the server', () => {
      it('a guest session on top of a session: 409 ALREADY_SIGNED_IN, and the account stays signed in (finding 16)', async () => {
        const account = await newAccount();
        const before = await countUsers();
        const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers: { origin: webOrigin, cookie: account.cookie }, body: {} });
        expect(response.status).toBe(409);
        expect(((await response.json()) as { code: string }).code).toBe('ALREADY_SIGNED_IN');
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(await countUsers()).toBe(before);
        expect(((await (await me({ cookie: account.cookie })).json()) as { userId: string }).userId).toBe(account.userId);

        const byToken = await request('/api/auth/sign-in/anonymous', {
          method: 'POST',
          headers: { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${account.bearer}` },
          body: {},
        });
        expect(byToken.status).toBe(409);
        expect(await countUsers()).toBe(before);
      });

      it('an id token sent by the client, on sign-in and on link (finding 1)', async () => {
        const guest = await newGuest();
        const idToken = { token: 'made-up.made-up.made-up' };
        const link = await request('/api/auth/link-social', { method: 'POST', headers: { origin: webOrigin, cookie: guest.cookie }, body: { provider: 'google', idToken } });
        expect(link.status).toBe(400);
        expect(((await link.json()) as { code: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED');
        const signIn = await request('/api/auth/sign-in/social', { method: 'POST', headers: { origin: webOrigin }, body: { provider: 'google', idToken } });
        expect(signIn.status).toBe(400);
        expect(await sql`select id from "account" where user_id = ${guest.userId}`).toHaveLength(0);
      });

      it('a sign-up with a placeholder address (finding 3)', async () => {
        const before = await countUsers();
        const response = await request('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { origin: webOrigin, 'x-forwarded-for': freshAddress() },
          body: signUpBody('deleted-abc@placeholder.invalid'),
        });
        expect(response.status).toBe(400);
        expect(((await response.json()) as { code: string }).code).toBe('INVALID_EMAIL');
        expect(await countUsers()).toBe(before);
      });
    });

    describe('a mutating request needs an Origin on the allow-list', () => {
      it.each([
        ['an origin outside the list', { origin: FOREIGN_ORIGIN }],
        ['no Origin at all', {}],
        ['the opaque origin', { origin: 'null' }],
        ['an allow-listed origin with a path added', { origin: `${OTHER_CLIENT_ORIGIN}/` }],
        ['an allow-listed host over http', { origin: 'http://app.chosen8.example' }],
      ] as Array<[string, Record<string, string>]>)('refuses guest creation with %s, and makes no user', async (_name, headers) => {
        const before = await countUsers();
        const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers, body: {} });
        expect(response.status).toBe(403);
        expect(((await response.json()) as { code: string }).code).toBe('ORIGIN_NOT_ALLOWED');
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(response.headers.get('set-auth-token')).toBeNull();
        expect(await countUsers()).toBe(before);
      });

      it('refuses a sign-out sent from another site with the player\'s cookie, and the session stays', async () => {
        const account = await newAccount();
        const response = await request('/api/auth/sign-out', { method: 'POST', headers: { origin: FOREIGN_ORIGIN, cookie: account.cookie }, body: {} });
        expect(response.status).toBe(403);
        expect(await sessionRows(account.userId)).toHaveLength(1);
        expect((await me({ cookie: account.cookie })).status).toBe(200);
      });

      it.each(['PUT', 'PATCH', 'DELETE'])('refuses %s on a platform route from another site', async (method) => {
        const response = await request('/api/me', { method, headers: { origin: FOREIGN_ORIGIN }, body: {} });
        expect(response.status).toBe(403);
        expect(((await response.json()) as { code: string }).code).toBe('ORIGIN_NOT_ALLOWED');
      });

      it('accepts the web origin and the other allow-listed origin', async () => {
        for (const origin of [webOrigin, OTHER_CLIENT_ORIGIN]) {
          const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers: { origin, 'x-forwarded-for': freshAddress() }, body: {} });
          expect(response.status, origin).toBe(200);
          sessionOf(response);
        }
      });
    });

    describe('a bearer token (research D2)', () => {
      it('works from an allow-listed other origin, for reading and for a mutating request', async () => {
        const account = await newAccount();
        const read = await me({ authorization: `Bearer ${account.bearer}`, origin: OTHER_CLIENT_ORIGIN });
        expect(read.status).toBe(200);
        expect(((await read.json()) as { userId: string }).userId).toBe(account.userId);
        // The other origin's page may read the answer; cookies are never shared with it.
        expect(read.headers.get('access-control-allow-origin')).toBe(OTHER_CLIENT_ORIGIN);
        expect(read.headers.get('access-control-allow-credentials')).toBeNull();

        const signOut = await request('/api/auth/sign-out', {
          method: 'POST',
          headers: { authorization: `Bearer ${account.bearer}`, origin: OTHER_CLIENT_ORIGIN },
          body: {},
        });
        expect(signOut.status).toBe(200);
        expect(await sessionRows(account.userId)).toHaveLength(0);
      });

      it('works without an Origin header for reading (a client that is not a browser)', async () => {
        const account = await newAccount();
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(200);
      });

      it('is refused when it comes with an Origin outside the allow-list', async () => {
        const account = await newAccount();
        const response = await me({ authorization: `Bearer ${account.bearer}`, origin: FOREIGN_ORIGIN });
        expect(response.status).toBe(403);
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
      });

      it('is refused as the bare value of session.token; only the signed form works', async () => {
        const account = await newAccount();
        const [row] = await sessionRows(account.userId);
        const bare = row?.token ?? '';
        expect(bare.length).toBeGreaterThan(10);
        expect(account.bearer.startsWith(`${bare}.`)).toBe(true);
        expect((await me({ authorization: `Bearer ${bare}` })).status).toBe(401);
        expect((await me({ authorization: `Bearer ${bare}`, origin: OTHER_CLIENT_ORIGIN })).status).toBe(401);
        expect((await me({ cookie: `${SESSION_COOKIE}=${bare}` })).status).toBe(401);
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(200);
      });

      it('is refused with a signature that does not match', async () => {
        const account = await newAccount();
        const last = account.bearer.slice(-1);
        const forged = `${account.bearer.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
        expect((await me({ authorization: `Bearer ${forged}` })).status).toBe(401);
        const other = await newAccount();
        const swapped = `${account.bearer.split('.')[0]}.${other.bearer.split('.').slice(1).join('.')}`;
        expect((await me({ authorization: `Bearer ${swapped}` })).status).toBe(401);
      });

      it('is refused once the session has expired', async () => {
        const account = await newAccount();
        await sql`update "session" set expires_at = now() - interval '1 minute' where user_id = ${account.userId}`;
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(401);
        expect((await me({ cookie: account.cookie })).status).toBe(401);
      });

      it('is refused once the session is revoked', async () => {
        const account = await newAccount();
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(200);
        const signOut = await request('/api/auth/sign-out', { method: 'POST', headers: { origin: webOrigin, cookie: account.cookie }, body: {} });
        expect(signOut.status).toBe(200);
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(401);
        expect((await me({ cookie: account.cookie })).status).toBe(401);
      });
    });

    describe('session lifetimes (research D6)', () => {
      it('refuses an account session last refreshed 31 days ago, and ends it', async () => {
        const account = await newAccount();
        await sql`update "session" set updated_at = now() - interval '31 days' where user_id = ${account.userId}`;
        const response = await me({ cookie: account.cookie });
        expect(response.status).toBe(401);
        expect(response.headers.getSetCookie().filter((line) => !/max-age=0/i.test(line))).toEqual([]);
        expect(await sessionRows(account.userId)).toHaveLength(0);
        expect((await me({ authorization: `Bearer ${account.bearer}` })).status).toBe(401);
      });

      it('does not let the library\'s own session route revive such a session', async () => {
        const account = await newAccount();
        await sql`update "session" set updated_at = now() - interval '31 days' where user_id = ${account.userId}`;
        const viaLibrary = await request('/api/auth/get-session', { headers: { cookie: account.cookie } });
        expect(viaLibrary.status).toBe(200);
        expect(await viaLibrary.json()).toBeNull();
        expect(await sessionRows(account.userId)).toHaveLength(0);
        expect((await me({ cookie: account.cookie })).status).toBe(401);
      });

      it('keeps a guest session last refreshed 31 days ago', async () => {
        const guest = await newGuest();
        await sql`update "session" set updated_at = now() - interval '31 days' where user_id = ${guest.userId}`;
        const response = await me({ cookie: guest.cookie });
        expect(response.status).toBe(200);
        expect(((await response.json()) as { userId: string }).userId).toBe(guest.userId);
        expect(await sessionRows(guest.userId)).toHaveLength(1);
      });

      it('keeps an account session last refreshed 29 days ago, and refreshes it', async () => {
        const account = await newAccount();
        await sql`update "session" set updated_at = now() - interval '29 days', expires_at = now() + interval '61 days' where user_id = ${account.userId}`;
        const response = await me({ cookie: account.cookie });
        expect(response.status).toBe(200);
        const cookie = response.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`)) ?? '';
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/SameSite=Lax/i);
        const [row] = await sessionRows(account.userId);
        expect(Date.now() - (row?.updated_at.getTime() ?? 0)).toBeLessThan(60_000);
        expect((row?.expires_at.getTime() ?? 0) - Date.now()).toBeGreaterThan(89 * 24 * 60 * 60 * 1000);
      });

      it('does not write to the session on every request', async () => {
        const account = await newAccount();
        const [before] = await sessionRows(account.userId);
        const response = await me({ cookie: account.cookie });
        expect(response.status).toBe(200);
        expect(response.headers.getSetCookie()).toEqual([]);
        const [after] = await sessionRows(account.userId);
        expect(after?.updated_at.getTime()).toBe(before?.updated_at.getTime());
      });
    });

    describe('the library\'s delete routes are off (research D3, D1)', () => {
      it('POST /api/auth/delete-user removes nothing', async () => {
        const account = await newAccount();
        const response = await request('/api/auth/delete-user', {
          method: 'POST',
          headers: { origin: webOrigin, cookie: account.cookie },
          body: { password: PASSWORD },
        });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(await sql`select id from "user" where id = ${account.userId}`).toHaveLength(1);
        expect(await sql`select id from "account" where user_id = ${account.userId}`).toHaveLength(1);
        expect(await sessionRows(account.userId)).toHaveLength(1);
        expect((await me({ cookie: account.cookie })).status).toBe(200);
      });

      it('POST /api/auth/delete-anonymous-user removes nothing', async () => {
        const guest = await newGuest();
        const response = await request('/api/auth/delete-anonymous-user', { method: 'POST', headers: { origin: webOrigin, cookie: guest.cookie }, body: {} });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(await sql`select id from "user" where id = ${guest.userId}`).toHaveLength(1);
        expect(await sessionRows(guest.userId)).toHaveLength(1);
        expect((await me({ cookie: guest.cookie })).status).toBe(200);
      });
    });

    describe('another origin\'s page (CORS)', () => {
      it('lets an allow-listed origin send the token header, without credentials', async () => {
        const response = await request('/api/me', {
          method: 'OPTIONS',
          headers: { origin: OTHER_CLIENT_ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
        });
        expect(response.status).toBe(204);
        expect(response.headers.get('access-control-allow-origin')).toBe(OTHER_CLIENT_ORIGIN);
        expect((response.headers.get('access-control-allow-headers') ?? '').toLowerCase()).toContain('authorization');
        expect(response.headers.get('access-control-allow-credentials')).toBeNull();
      });

      it('gives an origin outside the list nothing', async () => {
        const response = await request('/api/me', {
          method: 'OPTIONS',
          headers: { origin: FOREIGN_ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
        });
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
        const read = await me({ origin: FOREIGN_ORIGIN });
        expect(read.headers.get('access-control-allow-origin')).toBeNull();
      });
    });

    it('selects the SMTP mailer when NODE_ENV is production', () => {
      const line = server
        .getStdout()
        .split(/\r?\n/)
        .find((entry) => entry.includes('"mailer_selected"'));
      expect(JSON.parse(line ?? '{}')).toMatchObject({ level: 'info', msg: 'mailer_selected', kind: 'smtp' });
    });

    it('wrote no token, cookie, password or secret to its output', async () => {
      // Run last: by now every test above has added what it was given.
      const output = `${server.getStdout()}\n${server.getStderr()}`;
      const tokens = await sql<Array<{ token: string }>>`select token from "session"`;
      const hashes = await sql<Array<{ password: string | null }>>`select password from "account"`;
      const all = [...secrets, ...tokens.map((row) => row.token), ...hashes.map((row) => row.password ?? '')].filter((value) => value.length > 0);
      expect(all.length).toBeGreaterThan(10);
      for (const secret of all) expect(output).not.toContain(secret);
      expect(output).not.toMatch(/@chosen8\.example/);
    });
  });
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skip)(`with the database down on ${runtime} (review of PR #33, finding 2)`, () => {
    let server: SpawnedServer;
    let webOrigin: string;
    const DB_PASSWORD = 'fixture-db-password-down';

    beforeAll(async () => {
      const port = await getFreePort();
      webOrigin = `http://127.0.0.1:${port}`;
      server = await spawnServer({
        runtime,
        port,
        env: {
          // Nothing listens there, so every query fails at once.
          DATABASE_URL: `postgres://fixture-user:${DB_PASSWORD}@127.0.0.1:1/chosen8_none`,
          AUTH_SECRET,
          ALLOWED_ORIGINS: webOrigin,
          NODE_ENV: 'production',
        },
        readyTimeoutMs: 20_000,
      });
    }, 60_000);

    afterAll(async () => {
      await server?.stop();
    }, 30_000);

    it('a sign-in answers INTERNAL, and the output holds no address, password, SQL or parameter', async () => {
      const email = 'reader-down@chosen8.example';
      const response = await fetch(`${server.url}/api/auth/sign-in/email`, {
        method: 'POST',
        // The sign-in limit needs a client address, and looks the account up before the library does.
        headers: { 'content-type': 'application/json', origin: webOrigin, 'x-forwarded-for': freshAddress() },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ code: 'INTERNAL', message: expect.any(String) as string });

      const signUp = await fetch(`${server.url}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: webOrigin, 'x-forwarded-for': freshAddress() },
        body: JSON.stringify(signUpBody(email)),
      });
      expect(signUp.status).toBe(500);
      const withCookie = await fetch(`${server.url}/api/me`, { headers: { cookie: 'chosen8.session_token=made-up-token.bWFkZS11cA' } });
      expect([401, 500]).toContain(withCookie.status);

      const output = `${text}\n${await signUp.text()}\n${server.getStdout()}\n${server.getStderr()}`;
      expect(output).toContain('"request_failed"');
      for (const secret of [email, 'reader-down', PASSWORD, DB_PASSWORD, AUTH_SECRET, 'select ', 'SELECT ', 'insert ', 'params', 'SERVER_ERROR', 'made-up-token', '"user"']) {
        expect(output, secret).not.toContain(secret);
      }
    }, 30_000);
  });
}
