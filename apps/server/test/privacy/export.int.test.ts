import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTH_SECRET, freshAddress, freshHandle, OTHER_CLIENT_ORIGIN, PASSWORD, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer } from '../helpers/accounts-server.ts';
import { relayTo, untilCounting } from '../helpers/redis-relay.ts';

// T057 (SC-007): the data export, through the real server (spec FR-026; contracts/http-api.md
// section 2, `GET /api/me/export`). It holds every field data-model.md "Exports registry" names,
// no secret, and nothing of anyone else. Every value is made up.

vi.setConfig({ testTimeout: 30_000 });

/** The sections and their fields, as data-model.md "Exports registry" names them. */
const ACCOUNT_FIELDS = ['createdAt', 'email', 'emailVerified'];
const SIGN_IN_METHOD_FIELDS = ['provider', 'providerAccountId'];
const SESSION_FIELDS = ['createdAt', 'expiresAt', 'ipAddress', 'userAgent'];

interface ExportFile {
  exportedAt: string;
  userId: string;
  sections: {
    account: Record<string, unknown>;
    profile: Record<string, unknown>;
    signInMethods: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
  };
}

const camel = (column: string) => column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`the data export on ${runtime} (T057, SC-007)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const exportWith = (headers: Record<string, string>) => app.request('/api/me/export', { headers });

    /** An account with a display name, a changed handle, two sessions and a second sign-in method. */
    async function richAccount(addresses: readonly [string, string] = ['203.0.113.10', '203.0.113.11'], userAgent = 'made-up browser two') {
      const account = await app.newAccount(addresses[0]);
      const second = await app.signIn(account.email, PASSWORD, addresses[1], { 'user-agent': userAgent });
      expect(second.status).toBe(200);
      const secondSession = app.sessionOf(second);
      const displayName = `Name ${freshHandle().slice(2, 8)}`;
      const handle = freshHandle();
      const changed = await app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, cookie: account.cookie }, body: { displayName, handle } });
      expect(changed.status).toBe(200);
      // A provider sign-in method, with the tokens a careless writer could have stored: none of
      // them may show in the export. Written by hand; the providers are wave 6's.
      const providerAccountId = `made-up-discord-${freshHandle()}`;
      await app.sql`insert into account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, created_at, updated_at)
        values (${`acc-${providerAccountId}`}, ${providerAccountId}, 'discord', ${account.userId}, 'made-up-access-token', 'made-up-refresh-token', 'made-up-id-token', now(), now())`;
      return { ...account, handle, displayName, secondSession, providerAccountId, addresses, userAgent };
    }

    it('holds every field of the four sections, and every column of the profile', async () => {
      const account = await richAccount();
      const response = await exportWith({ cookie: account.cookie });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="chosen8-export-\d{4}-\d{2}-\d{2}\.json"$/);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const file = (await response.json()) as ExportFile;

      expect(Object.keys(file).sort()).toEqual(['exportedAt', 'sections', 'userId']);
      expect(file.userId).toBe(account.userId);
      expect(Number.isNaN(Date.parse(file.exportedAt))).toBe(false);
      expect(Object.keys(file.sections)).toEqual(['account', 'profile', 'signInMethods', 'sessions']);

      expect(Object.keys(file.sections.account).sort()).toEqual(ACCOUNT_FIELDS);
      expect(file.sections.account).toMatchObject({ email: account.email.toLowerCase(), emailVerified: false });

      // Every column of `profiles`, as the database has them now (data-model.md: "all profiles columns").
      const columns = await app.sql<Array<{ column_name: string }>>`select column_name from information_schema.columns where table_name = 'profiles'`;
      expect(columns.length).toBeGreaterThan(10);
      expect(Object.keys(file.sections.profile).sort()).toEqual(columns.map((row) => camel(row.column_name)).sort());
      expect(file.sections.profile).toMatchObject({ userId: account.userId, handle: account.handle, displayName: account.displayName, isGuest: false, termsVersion: 'draft-1', privacyVersion: 'draft-1' });
      for (const key of ['termsAcceptedAt', 'ageConfirmedAt', 'lastSeenAt', 'createdAt', 'handleChangedAt']) {
        expect(typeof file.sections.profile[key], key).toBe('string');
      }

      expect(file.sections.signInMethods.map((method) => Object.keys(method).sort())).toEqual([SIGN_IN_METHOD_FIELDS, SIGN_IN_METHOD_FIELDS]);
      expect(file.sections.signInMethods).toEqual([
        { provider: 'credential', providerAccountId: account.userId },
        { provider: 'discord', providerAccountId: account.providerAccountId },
      ]);

      expect(file.sections.sessions).toHaveLength(2);
      for (const entry of file.sections.sessions) expect(Object.keys(entry).sort()).toEqual(SESSION_FIELDS);
      expect(file.sections.sessions.map((entry) => entry['ipAddress']).sort()).toEqual(['203.0.113.10', '203.0.113.11']);
      expect(file.sections.sessions.map((entry) => entry['userAgent'])).toContain('made-up browser two');
    });

    it('holds no password hash, no provider token and no session token or id', async () => {
      const account = await richAccount();
      const text = await (await exportWith({ cookie: account.cookie })).text();
      const hashes = await app.sql<Array<{ password: string }>>`select password from account where user_id = ${account.userId} and password is not null`;
      const sessions = await app.sql<Array<{ id: string; token: string }>>`select id, token from session where user_id = ${account.userId}`;
      expect(hashes).toHaveLength(1);
      expect(sessions).toHaveLength(2);
      const secrets = [
        ...hashes.map((row) => row.password),
        ...sessions.flatMap((row) => [row.id, row.token]),
        'made-up-access-token',
        'made-up-refresh-token',
        'made-up-id-token',
        account.bearer,
        account.secondSession.bearer,
        AUTH_SECRET,
        PASSWORD,
      ];
      for (const secret of secrets) expect(text.includes(secret), 'a secret in the export').toBe(false);
      // And no field that could carry one.
      const keys: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (typeof value === 'object' && value !== null) {
          for (const [key, inner] of Object.entries(value)) {
            keys.push(key);
            walk(inner);
          }
        }
      };
      walk(JSON.parse(text));
      expect(keys.filter((key) => /password|token|secret|scope|hash/i.test(key))).toEqual([]);
    });

    it('holds only the data of the session that asks: nothing of another account, whatever the request names', async () => {
      const mine = await richAccount();
      const theirs = await richAccount(['198.51.100.31', '198.51.100.32'], 'made-up browser of theirs');
      for (const path of [`/api/me/export?userId=${theirs.userId}`, `/api/me/export?user=${theirs.handle}`]) {
        const response = await app.request(path, { headers: { cookie: mine.cookie } });
        expect(response.status, path).toBe(200);
        const text = await response.text();
        const file = JSON.parse(text) as ExportFile;
        expect(file.userId).toBe(mine.userId);
        expect(file.sections.sessions).toHaveLength(2);
        expect(file.sections.signInMethods).toHaveLength(2);
        for (const value of [theirs.userId, theirs.email.toLowerCase(), theirs.handle, theirs.displayName, theirs.providerAccountId, theirs.bearer, ...theirs.addresses, theirs.userAgent]) {
          expect(text.toLowerCase().includes(value.toLowerCase()), 'another account in the export').toBe(false);
        }
      }
    });

    it('answers a bearer token from an allow-listed other origin, as a native client sends it', async () => {
      const account = await app.newAccount();
      const response = await exportWith({ authorization: `Bearer ${account.bearer}`, origin: OTHER_CLIENT_ORIGIN });
      expect(response.status).toBe(200);
      expect(((await response.json()) as ExportFile).userId).toBe(account.userId);
      // The same token from an origin outside the list is refused.
      const foreign = await exportWith({ authorization: `Bearer ${account.bearer}`, origin: 'https://elsewhere.example' });
      expect(foreign.status).toBe(403);
    });

    it('exports a placeholder address as null (research.md D5)', async () => {
      const account = await app.newAccount();
      await app.sql`update "user" set email = ${`provider-${account.userId.toLowerCase()}@placeholder.invalid`}, email_verified = true where id = ${account.userId}`;
      const file = (await (await exportWith({ cookie: account.cookie })).json()) as ExportFile;
      expect(file.sections.account).toMatchObject({ email: null, emailVerified: false });
      expect(JSON.stringify(file)).not.toContain('placeholder.invalid');
    });

    it('is limited to 10 an hour per account', async () => {
      const account = await app.newAccount();
      for (let i = 0; i < 10; i += 1) expect((await exportWith({ cookie: account.cookie })).status, `export ${i + 1}`).toBe(200);
      const refused = await exportWith({ cookie: account.cookie });
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: 'RATE_LIMITED' });
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      // Another account is not held up by it.
      const other = await app.newAccount();
      expect((await exportWith({ cookie: other.cookie })).status).toBe(200);
    });

    it('never writes the export or an address into the server output', async () => {
      const account = await richAccount();
      await exportWith({ cookie: account.cookie });
      const output = app.output();
      for (const value of [account.email.toLowerCase(), account.displayName, account.providerAccountId, ...app.secrets]) expect(output.includes(value)).toBe(false);
    });
  });

  describe.skipIf(skipAccountsTests)(`the data export while Redis is away on ${runtime} (review of PR #50, finding 6)`, () => {
    let app: AccountsServer;
    let redis: Awaited<ReturnType<typeof relayTo>>;

    beforeAll(async () => {
      redis = await relayTo(process.env['REDIS_URL'] ?? '');
      app = await startAccountsServer(runtime, { REDIS_URL: redis.url });
      // Wait for the server's first connection through the relay, so the 503 below comes from the relay being closed.
      await untilCounting(() => app.request('/api/handles/warm-up/available', { headers: { 'x-forwarded-for': freshAddress() } }));
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
      await redis?.close();
    }, 30_000);

    it('refuses an export it cannot count: 503 UNAVAILABLE, and no file', async () => {
      const account = await app.newAccount();
      await redis.close();
      const response = await app.request('/api/me/export', { headers: { cookie: account.cookie } });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code: string }).code).toBe('UNAVAILABLE');
      expect(response.headers.get('content-disposition')).toBeNull();
    });
  });
}
