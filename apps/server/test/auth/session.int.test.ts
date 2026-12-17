import { runMigrations } from '@chosen8/db/migrate';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

    async function newAccount(): Promise<SignedIn> {
      seq += 1;
      const response = await request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { origin: webOrigin, 'x-forwarded-for': '203.0.113.7' },
        body: { name: '', email: `player-${runtime}-${seq}@chosen8.example`, password: PASSWORD },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, ...sessionOf(response) };
    }

    async function newGuest(): Promise<SignedIn> {
      const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers: { origin: webOrigin }, body: {} });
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
      expect(Object.keys(body).sort()).toEqual(['createdAt', 'emailVerified', 'isGuest', 'userId']);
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
          const response = await request('/api/auth/sign-in/anonymous', { method: 'POST', headers: { origin }, body: {} });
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
