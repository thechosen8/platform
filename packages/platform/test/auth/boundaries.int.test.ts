import { createDatabase } from '@chosen8/db/client';
import * as schema from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_SESSION_IDLE_MS, CLOSED_LIBRARY_PATHS, createAuth } from '../../src/auth/index.ts';
import { accountSettings, Browser, createAuthFixture, FIXTURE_PASSWORD, FIXTURE_SECRET, signUpBody, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// What a client must not be able to do through the library's routes (review of PR #33, round 1).
// Every test goes through the library's real request handler against PostgreSQL. Nothing here
// reaches a provider: an id token is a made-up, unsigned one, and where a test needs the library
// to take it for valid, the provider's `verifyIdToken` option answers true.

const GOOGLE = { clientId: 'fixture-google-id.apps.chosen8.example', clientSecret: 'fixture-google-secret' };

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** An id token as Google would shape it, signed by nobody. */
function madeUpIdToken(claims: { sub: string; email: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: 'https://accounts.google.com', aud: GOOGLE.clientId, iat: now, exp: now + 600, email_verified: true, name: 'Fixture Person', ...claims };
  return `${encode({ alg: 'RS256', typ: 'JWT', kid: 'fixture' })}.${encode(payload)}.${Buffer.from('not-a-signature').toString('base64url')}`;
}

type Altered = Parameters<NonNullable<Parameters<typeof createAuthFixture>[1]>>[0];
/** The configuration with Google taking every id token for valid: the worst case for the before-hook. */
const idTokensAccepted = (options: Altered) => ({
  ...options,
  socialProviders: { google: { ...GOOGLE, disableImplicitSignUp: true, disableIdTokenSignIn: false, verifyIdToken: async () => true } },
});

/** The configuration without the platform's before-route refusals. */
const withoutGuards = <T extends object>(options: T) => ({ ...options, hooks: {} });

describe.skipIf(skipDatabaseTests)('what the library\'s routes refuse', () => {
  let real: AuthFixture;
  /** The before-hook alone: the provider would accept the token. */
  let hookOnly: AuthFixture;
  /** Neither protection: shows that the tokens of these tests are ones the library links with. */
  let unprotected: AuthFixture;
  /** The provider setting alone: no before-hook. */
  let settingOnly: AuthFixture;

  beforeAll(async () => {
    real = await createAuthFixture({ google: GOOGLE });
    hookOnly = await createAuthFixture({ google: GOOGLE }, idTokensAccepted);
    unprotected = await createAuthFixture({ google: GOOGLE }, (options) => withoutGuards(idTokensAccepted(options)));
    // The provider as the platform configures it, except that it would take every token for
    // valid: only the platform's `disableIdTokenSignIn` stands between the token and the link.
    settingOnly = await createAuthFixture({ google: GOOGLE }, (options) =>
      withoutGuards({ ...options, socialProviders: { google: { ...GOOGLE, ...options.socialProviders.google, verifyIdToken: async () => true } } }),
    );
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
      throw new Error(`a test reached out to ${new URL(url).origin}`);
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const fixture of [real, hookOnly, unprotected, settingOnly]) await fixture?.close();
  });

  const accountsOf = (fixture: AuthFixture, userId: string) =>
    fixture.database.db.select().from(schema.account).where(eq(schema.account.userId, userId));
  const userCount = async (fixture: AuthFixture) => (await fixture.database.db.select({ id: schema.user.id }).from(schema.user)).length;

  describe('an id token sent by the client (finding 1)', () => {
    async function guestLinksOwnersGoogle(fixture: AuthFixture) {
      const owner = await fixture.newAccount();
      const guest = await fixture.newGuest();
      const token = madeUpIdToken({ sub: `google-sub-${guest.id}`, email: owner.email });
      const response = await fixture.post(guest.browser, '/link-social', { provider: 'google', idToken: { token } });
      return { owner, guest, response };
    }

    it('without the protections the library links the account: the tokens of these tests are real attacks', async () => {
      const { guest, response } = await guestLinksOwnersGoogle(unprotected);
      expect(response.status).toBe(200);
      expect((await accountsOf(unprotected, guest.id)).map((row) => row.providerId)).toEqual(['google']);
    });

    it('is refused on /link-social by the platform\'s configuration, and no link is written', async () => {
      const { guest, owner, response } = await guestLinksOwnersGoogle(real);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED');
      expect(await accountsOf(real, guest.id)).toEqual([]);
      expect((await accountsOf(real, owner.id)).map((row) => row.providerId)).toEqual(['credential']);
      expect(await real.database.db.select().from(schema.account).where(eq(schema.account.providerId, 'google'))).toEqual([]);
    });

    it('is refused on /link-social by the before-hook alone, when the provider would take the token for valid', async () => {
      const { guest, response } = await guestLinksOwnersGoogle(hookOnly);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED');
      expect(await accountsOf(hookOnly, guest.id)).toEqual([]);
    });

    it('is refused on /link-social by the provider setting alone (disableIdTokenSignIn)', async () => {
      const { guest, response } = await guestLinksOwnersGoogle(settingOnly);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await accountsOf(settingOnly, guest.id)).toEqual([]);
    });

    it('is refused on /link-social for an account too, not only for a guest', async () => {
      const account = await hookOnly.newAccount();
      const token = madeUpIdToken({ sub: 'google-sub-account', email: account.email });
      const response = await hookOnly.post(account.browser, '/link-social', { provider: 'google', idToken: { token } });
      expect(response.status).toBe(400);
      expect((await accountsOf(hookOnly, account.id)).map((row) => row.providerId)).toEqual(['credential']);
    });

    it.each([
      ['the platform\'s configuration', () => real],
      ['the before-hook alone', () => hookOnly],
      ['the provider setting alone', () => settingOnly],
    ] as Array<[string, () => AuthFixture]>)('is refused on /sign-in/social by %s: no user, no session', async (_name, pick) => {
      const fixture = pick();
      const before = await userCount(fixture);
      const browser = new Browser();
      const token = madeUpIdToken({ sub: 'google-sub-visitor', email: 'visitor@chosen8.example' });
      const response = await fixture.post(browser, '/sign-in/social', { provider: 'google', requestSignUp: true, idToken: { token } });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(browser.header()).toBe('');
      expect(await userCount(fixture)).toBe(before);
    });

    it('is refused on /sign-in/social for an address that has an account: no way in', async () => {
      const owner = await hookOnly.newAccount();
      const browser = new Browser();
      const token = madeUpIdToken({ sub: 'google-sub-owner', email: owner.email });
      const response = await hookOnly.post(browser, '/sign-in/social', { provider: 'google', idToken: { token } });
      expect(response.status).toBe(400);
      expect(browser.header()).toBe('');
      expect((await accountsOf(hookOnly, owner.id)).map((row) => row.providerId)).toEqual(['credential']);
    });
  });

  describe('a placeholder address at sign-up (finding 3)', () => {
    it.each([
      'deleted-abc123@placeholder.invalid',
      'someone@anonymous.placeholder.invalid',
      'provider-900000000000000001@placeholder.invalid',
      'Someone@PLACEHOLDER.invalid',
      'x@a.b.placeholder.invalid',
    ])('refuses %s and makes no user', async (email) => {
      const before = await userCount(real);
      const browser = new Browser();
      const response = await real.post(browser, '/sign-up/email', signUpBody(email));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe('INVALID_EMAIL');
      expect(browser.header()).toBe('');
      expect(await userCount(real)).toBe(before);
    });

    it('still takes an ordinary address that only looks similar', async () => {
      const response = await real.post(new Browser(), '/sign-up/email', signUpBody(`player-${Date.now()}@notplaceholder.invalid.chosen8.example`));
      expect(response.status).toBe(200);
    });
  });

  describe('routes the contract does not offer (findings 4, 6)', () => {
    it('lists the closed routes', () => {
      expect([...CLOSED_LIBRARY_PATHS].sort()).toEqual([
        '/account-info',
        '/change-email',
        '/get-access-token',
        '/list-sessions',
        '/refresh-token',
        '/revoke-session',
        '/send-verification-email',
        '/update-user',
        '/verify-email',
        '/verify-password',
      ]);
    });

    it.each([
      ['POST', '/get-access-token', { providerId: 'google' }],
      ['POST', '/refresh-token', { providerId: 'google' }],
      ['GET', '/account-info', undefined],
      ['POST', '/verify-password', { password: FIXTURE_PASSWORD }],
      ['POST', '/update-user', { name: 'Chosen Name', image: 'https://images.chosen8.example/a.png' }],
    ] as Array<[string, string, unknown]>)('%s %s answers 404 to a signed-in account and changes nothing', async (method, path, body) => {
      const account = await real.newAccount();
      const response = method === 'POST' ? await real.post(account.browser, path, body) : await real.get(account.browser, path);
      expect(response.status).toBe(404);
      const [row] = await real.database.db.select().from(schema.user).where(eq(schema.user.id, account.id));
      expect(row).toMatchObject({ name: '', image: null });
    });
  });

  describe('user.name and user.image (finding 15)', () => {
    it('are empty after a sign-up that sends a long name and a script address as image', async () => {
      const browser = new Browser();
      const email = `named-${Date.now()}@chosen8.example`;
      const response = await real.post(browser, '/sign-up/email', signUpBody(email, { name: 'N'.repeat(5000), image: 'javascript:alert(1)' }));
      expect(response.status).toBe(200);
      // The answer says nothing about the account: no name, no picture, no address (FR-010).
      expect(await response.json()).toEqual({ status: true });
      const [row] = await real.database.db.select().from(schema.user).where(eq(schema.user.email, email));
      expect(row).toMatchObject({ name: '', image: null });
    });

    it('are empty for a guest', async () => {
      const guest = await real.newGuest();
      const [row] = await real.database.db.select().from(schema.user).where(eq(schema.user.id, guest.id));
      expect(row).toMatchObject({ name: '', image: null });
    });

    it('stay empty when the library itself updates the user', async () => {
      const account = await real.newAccount();
      const context = await real.auth.$context;
      await context.internalAdapter.updateUser(account.id, { name: 'Written Later', image: 'https://images.chosen8.example/b.png' });
      const [row] = await real.database.db.select().from(schema.user).where(eq(schema.user.id, account.id));
      expect(row).toMatchObject({ name: '', image: null });
    });
  });

  describe('provider tokens are not stored (finding 4)', () => {
    it('drops them when the library creates an account row, and when it updates one', async () => {
      const account = await real.newAccount();
      const context = await real.auth.$context;
      const created = await context.internalAdapter.createAccount({
        userId: account.id,
        providerId: 'google',
        accountId: `google-sub-${account.id}`,
        accessToken: 'fixture-access-token',
        refreshToken: 'fixture-refresh-token',
        idToken: 'fixture-id-token',
        accessTokenExpiresAt: new Date(Date.now() + 600_000),
        refreshTokenExpiresAt: new Date(Date.now() + 600_000),
        scope: 'openid,email',
      });
      const read = async () => (await accountsOf(real, account.id)).find((row) => row.providerId === 'google');
      const empty = { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
      expect(await read()).toMatchObject({ ...empty, scope: 'openid,email' });

      await context.internalAdapter.updateAccount(created.id, {
        accessToken: 'fixture-access-token-2',
        refreshToken: 'fixture-refresh-token-2',
        idToken: 'fixture-id-token-2',
        accessTokenExpiresAt: new Date(Date.now() + 600_000),
        scope: 'openid,email,profile',
      });
      expect(await read()).toMatchObject({ ...empty, scope: 'openid,email,profile' });
    });

    it('keeps the password hash of a credential account', async () => {
      const account = await real.newAccount();
      const [row] = await accountsOf(real, account.id);
      expect(row?.providerId).toBe('credential');
      expect(row?.password?.length ?? 0).toBeGreaterThan(20);
    });
  });

  describe('/sign-in/anonymous from a request that has a session (finding 16)', () => {
    it('is refused for an account: the browser stays the account, and no guest is made', async () => {
      const account = await real.newAccount();
      const before = await userCount(real);
      const cookies = account.browser.header();
      const response = await real.post(account.browser, '/sign-in/anonymous', {});
      expect(response.status).toBe(409);
      expect(((await response.json()) as { code: string }).code).toBe('ALREADY_SIGNED_IN');
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(account.browser.header()).toBe(cookies);
      expect(await userCount(real)).toBe(before);
      const session = (await (await real.get(account.browser, '/get-session')).json()) as { user: { id: string } } | null;
      expect(session?.user.id).toBe(account.id);
    });

    it('is refused for a guest, who keeps the session they have', async () => {
      const guest = await real.newGuest();
      const before = await userCount(real);
      const response = await real.post(guest.browser, '/sign-in/anonymous', {});
      expect(response.status).toBe(409);
      expect(((await response.json()) as { code: string }).code).toBe('ALREADY_SIGNED_IN');
      expect(await userCount(real)).toBe(before);
      const session = (await (await real.get(guest.browser, '/get-session')).json()) as { user: { id: string } } | null;
      expect(session?.user.id).toBe(guest.id);
    });

    it('is refused for a signed bearer token as well', async () => {
      const account = await real.newAccount();
      const before = await userCount(real);
      const response = await real.post(new Browser(), '/sign-in/anonymous', {}, { authorization: `Bearer ${account.bearer}` });
      expect(response.status).toBe(409);
      expect(await userCount(real)).toBe(before);
    });

    it('still makes a guest for a request without a session, also with a cookie that names none', async () => {
      expect((await real.newGuest()).response.status).toBe(200);
      const response = await real.post(new Browser(), '/sign-in/anonymous', {}, { cookie: 'chosen8.session_token=made-up.made-up' });
      expect(response.status).toBe(200);
    });
  });

  describe('a guest who presents the session as a bearer token', () => {
    async function guestToken() {
      const guest = await real.newGuest();
      return { guest, bearer: guest.response.headers.get('set-auth-token') ?? '' };
    }

    it('is refused account creation by sign-up like a guest with a cookie', async () => {
      const { bearer } = await guestToken();
      expect(bearer).toContain('.');
      const before = await userCount(real);
      const response = await real.post(new Browser(), '/sign-up/email', signUpBody(`bearer-${Date.now()}@chosen8.example`), { authorization: `Bearer ${bearer}` });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
      expect(await userCount(real)).toBe(before);
    });

    it('is refused a provider sign-in that asks for a new account', async () => {
      const { bearer } = await guestToken();
      const response = await real.post(new Browser(), '/sign-in/social', { provider: 'google', requestSignUp: true, disableRedirect: true }, { authorization: `Bearer ${bearer}` });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
    });
  });

  it('pins the end of an unused account session at 30 days (finding 19)', () => {
    expect(ACCOUNT_SESSION_IDLE_MS).toBe(2_592_000_000);
  });
});

describe('an error the library does not handle (finding 2)', () => {
  it('is thrown to the caller, and nothing is printed: no address, no SQL, no parameter', async () => {
    // Nothing listens on this port, so every query fails at once.
    const database = createDatabase({ databaseUrl: 'postgres://fixture-user:fixture-db-password@127.0.0.1:1/chosen8_none', maxConnections: 1 });
    const lines: string[] = [];
    const auth = createAuth({
      db: database.db,
      secret: FIXTURE_SECRET,
      baseUrl: 'http://127.0.0.1:3000',
      allowedOrigins: ['http://127.0.0.1:3000'],
      log: (line) => lines.push(line),
      ...accountSettings(),
    });
    const printed: string[] = [];
    const spies = (['error', 'warn', 'log', 'info'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        printed.push(args.map((arg) => (arg instanceof Error ? `${arg.stack ?? ''} ${JSON.stringify(arg, Object.getOwnPropertyNames(arg))}` : String(arg))).join(' '));
      }),
    );
    try {
      const attempt = auth.handler(
        new Request('http://127.0.0.1:3000/api/auth/sign-in/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000' },
          body: JSON.stringify({ email: 'reader@chosen8.example', password: FIXTURE_PASSWORD }),
        }),
      );
      await expect(attempt).rejects.toBeInstanceOf(Error);
    } finally {
      for (const spy of spies) spy.mockRestore();
      await database.close();
    }
    const output = `${printed.join('\n')}\n${lines.join('\n')}`;
    for (const secret of ['reader@chosen8.example', FIXTURE_PASSWORD, 'fixture-db-password', 'select ', 'SELECT ', 'params', '127.0.0.1:1']) {
      expect(output, secret).not.toContain(secret);
    }
    expect(printed).toEqual([]);
  }, 30_000);
});
