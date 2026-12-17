import { createDatabase, type DatabaseHandle } from '@chosen8/db/client';
import { runMigrations } from '@chosen8/db/migrate';
import * as schema from '@chosen8/db/schema';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { anonymous } from 'better-auth/plugins/anonymous';
import { bearer } from 'better-auth/plugins/bearer';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// T007, the spike for research.md D1: does the installed library (Better Auth 1.7.30) let a guest
// be upgraded on its own `user` row? Everything here goes through the library's real request
// handler against a real PostgreSQL; only the provider's two HTTP answers are made up.
//
// The configuration below is the smallest that shows the four parts of the task. T008's
// configuration (packages/platform/src/auth/index.ts) carries the same settings, and the
// integration tests of T041 and T042 repeat the upgrade against it.

const baseDatabaseUrl = process.env['DATABASE_URL'];
const isCi = process.env['REQUIRE_DB_TESTS'] === '1';

const BASE_URL = 'http://127.0.0.1:3000';
const AUTH = `${BASE_URL}/api/auth`;
const FIXTURE_SECRET = 'spike-fixture-secret-0123456789-abcdef';
const PASSWORD = 'fixture-password-1';

/** What the made-up provider answers for the next callback. */
interface ProviderPerson {
  readonly id: string;
  readonly email: string | null;
  readonly verified: boolean;
}

/** The cookies of one browser. */
class Browser {
  private readonly cookies = new Map<string, string>();

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  take(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

describe.skipIf(!baseDatabaseUrl && !isCi)('T007 spike: a guest is upgraded on its own row (research.md D1)', () => {
  let scratch: ScratchDatabase;
  let database: DatabaseHandle;
  let auth: ReturnType<typeof createSpikeAuth>;
  let providerPerson: ProviderPerson = { id: 'unset', email: null, verified: false };
  /** Every `validateUserInfo` call, to show when the hook runs. */
  const validations: string[] = [];

  function createSpikeAuth(db: DatabaseHandle['db']) {
    return betterAuth({
      baseURL: BASE_URL,
      secret: FIXTURE_SECRET,
      trustedOrigins: [BASE_URL],
      database: drizzleAdapter(db, { provider: 'pg', schema, transaction: true }),
      emailAndPassword: { enabled: true },
      rateLimit: { enabled: false },
      logger: { disabled: true },
      plugins: [anonymous({ disableDeleteAnonymousUser: true }), bearer({ requireSignature: true })],
      socialProviders: {
        discord: { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret', disableImplicitSignUp: true },
      },
      account: { accountLinking: { allowDifferentEmails: true, disableImplicitLinking: true } },
      user: {
        // Part (b): the hook that runs before a link is written, and part (d)'s net under the before-hook.
        validateUserInfo: async (data, ctx) => {
          validations.push(`${data.source.action}:${data.source.method}`);
          if (data.source.action === 'link-account') {
            const email = typeof data.user.email === 'string' ? data.user.email.toLowerCase() : undefined;
            if (email === undefined) return;
            const [owner] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
            if (owner !== undefined && owner.id !== data.user.id) {
              return { error: 'UPGRADE_CONFLICT', errorDescription: 'This address already has an account.' };
            }
            return;
          }
          if (data.source.action === 'create-user' && data.source.method !== 'anonymous') {
            const session = await getSessionFromCtx(ctx);
            if (session?.user['isAnonymous'] === true) return { error: 'GUEST_USE_UPGRADE' };
          }
          return;
        },
      },
      hooks: {
        // Part (d): refuse account creation in a guest session before the route runs.
        before: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as { requestSignUp?: unknown } | undefined;
          const creates = ctx.path === '/sign-up/email' || (ctx.path === '/sign-in/social' && body?.requestSignUp === true);
          if (!creates) return;
          const session = await getSessionFromCtx(ctx);
          if (session?.user['isAnonymous'] === true) {
            throw new APIError('FORBIDDEN', { code: 'GUEST_USE_UPGRADE', message: 'A guest creates an account by upgrading.' });
          }
        }),
      },
    });
  }

  async function post(browser: Browser, path: string, body: unknown): Promise<Response> {
    const response = await auth.handler(
      new Request(`${AUTH}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE_URL, cookie: browser.header() },
        body: JSON.stringify(body),
      }),
    );
    browser.take(response);
    return response;
  }

  async function get(browser: Browser, pathAndQuery: string): Promise<Response> {
    const response = await auth.handler(new Request(`${AUTH}${pathAndQuery}`, { headers: { cookie: browser.header() } }));
    browser.take(response);
    return response;
  }

  async function sessionOf(browser: Browser): Promise<{ user: { id: string; email: string; isAnonymous?: boolean | null } } | null> {
    return (await (await get(browser, '/get-session')).json()) as { user: { id: string; email: string; isAnonymous?: boolean | null } } | null;
  }

  async function newGuest(): Promise<{ browser: Browser; id: string; placeholder: string }> {
    const browser = new Browser();
    const response = await post(browser, '/sign-in/anonymous', {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { id: string; email: string } };
    validations.length = 0;
    return { browser, id: body.user.id, placeholder: body.user.email };
  }

  let seq = 0;
  /** A separate account, made through the library's own sign-up. */
  async function newAccount(): Promise<{ id: string; email: string }> {
    seq += 1;
    const email = `owner-${seq}-${Date.now()}@chosen8.example`;
    const response = await post(new Browser(), '/sign-up/email', { name: '', email, password: PASSWORD });
    expect(response.status).toBe(200);
    validations.length = 0;
    return { id: ((await response.json()) as { user: { id: string } }).user.id, email };
  }

  /** Runs the provider round trip that `start` (a link or a sign-in) began, and returns where the library sends the browser. */
  async function finishAtProvider(browser: Browser, start: Response, person: ProviderPerson): Promise<string> {
    expect(start.status).toBe(200);
    const authorize = new URL(((await start.json()) as { url: string }).url);
    expect(authorize.origin).toBe('https://discord.com');
    providerPerson = person;
    const state = authorize.searchParams.get('state') ?? '';
    const callback = await get(browser, `/callback/discord?code=fixture-code&state=${encodeURIComponent(state)}`);
    expect(callback.status).toBe(302);
    return callback.headers.get('location') ?? '';
  }

  const rows = {
    user: (id: string) => database.db.select().from(schema.user).where(eq(schema.user.id, id)),
    accounts: (userId: string) => database.db.select().from(schema.account).where(eq(schema.account.userId, userId)),
    userCount: async () => (await database.db.select({ id: schema.user.id }).from(schema.user)).length,
  };

  beforeAll(async () => {
    if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for the spike');
    scratch = await createScratchDatabase(baseDatabaseUrl);
    await runMigrations({ databaseUrl: scratch.url });
    database = createDatabase({ databaseUrl: scratch.url, maxConnections: 4 });
    auth = createSpikeAuth(database.db);

    // The provider's two answers. Nothing else is intercepted, and nothing leaves the machine.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === 'https://discord.com/api/oauth2/token') {
        return Response.json({ access_token: 'fixture-access-token', token_type: 'Bearer', expires_in: 600, scope: 'identify email' });
      }
      if (url.startsWith('https://discord.com/api/users/')) {
        return Response.json({
          id: providerPerson.id,
          username: 'fixture-person',
          global_name: null,
          discriminator: '0',
          avatar: null,
          email: providerPerson.email,
          verified: providerPerson.verified,
        });
      }
      if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
      throw new Error(`the spike reached out to ${new URL(url).origin}`);
    });
  }, 30_000);

  afterEach(() => {
    validations.length = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await database.close();
    await scratch.drop();
  });

  describe('(a) email and password, on the guest\'s own row', () => {
    it('keeps user.id: email set, isAnonymous cleared, credential account made by setPassword, in one transaction', async () => {
      const guest = await newGuest();
      const email = `upgraded-${Date.now()}@chosen8.example`;
      expect(guest.placeholder).toMatch(/@anonymous\.placeholder\.invalid$/);

      await database.transaction(async (tx) => {
        await tx.update(schema.user).set({ email, isAnonymous: false, emailVerified: false }).where(eq(schema.user.id, guest.id));
        const result = await auth.api.setPassword({ body: { newPassword: PASSWORD }, headers: new Headers({ cookie: guest.browser.header() }) });
        expect(result.status).toBe(true);
      });

      const [row] = await rows.user(guest.id);
      expect(row).toMatchObject({ id: guest.id, email, isAnonymous: false });
      const accounts = await rows.accounts(guest.id);
      expect(accounts.map((account) => [account.providerId, account.accountId])).toEqual([['credential', guest.id]]);
      expect(accounts[0]?.password).not.toContain(PASSWORD);

      // The guest's existing session is now the account's session: same cookie, same id.
      expect((await sessionOf(guest.browser))?.user).toMatchObject({ id: guest.id, email, isAnonymous: false });

      // And the library's own sign-in accepts the new address and password for that same id.
      const elsewhere = new Browser();
      const signIn = await post(elsewhere, '/sign-in/email', { email, password: PASSWORD });
      expect(signIn.status).toBe(200);
      expect(((await signIn.json()) as { user: { id: string } }).user.id).toBe(guest.id);
    });

    it('rolls every step back when a later step fails: no credential account stays, the guest is as before', async () => {
      const guest = await newGuest();
      const email = `rolled-back-${Date.now()}@chosen8.example`;

      const attempt = database.transaction(async (tx) => {
        await tx.update(schema.user).set({ email, isAnonymous: false }).where(eq(schema.user.id, guest.id));
        await auth.api.setPassword({ body: { newPassword: PASSWORD }, headers: new Headers({ cookie: guest.browser.header() }) });
        // Inside the transaction the library's write is visible...
        expect(await tx.select().from(schema.account).where(eq(schema.account.userId, guest.id))).toHaveLength(1);
        // ...and a failure after it (the handle was just taken, say) undoes it.
        throw new Error('a later step failed');
      });
      await expect(attempt).rejects.toThrow('a later step failed');

      expect(await rows.accounts(guest.id)).toEqual([]);
      const [row] = await rows.user(guest.id);
      expect(row).toMatchObject({ email: guest.placeholder, isAnonymous: true });
      expect((await sessionOf(guest.browser))?.user).toMatchObject({ id: guest.id, isAnonymous: true });
    });

    it('is refused by the database when the address belongs to another user, and nothing of the guest changes', async () => {
      const owner = await newAccount();
      const guest = await newGuest();

      const attempt = database.transaction(async (tx) => {
        await tx.update(schema.user).set({ email: owner.email, isAnonymous: false }).where(eq(schema.user.id, guest.id));
        await auth.api.setPassword({ body: { newPassword: PASSWORD }, headers: new Headers({ cookie: guest.browser.header() }) });
      });
      await expect(attempt).rejects.toThrow();

      expect(await rows.accounts(guest.id)).toEqual([]);
      expect((await rows.user(guest.id))[0]).toMatchObject({ email: guest.placeholder, isAnonymous: true });
      expect((await rows.user(owner.id))[0]).toMatchObject({ email: owner.email });
      expect((await rows.accounts(owner.id)).map((account) => account.providerId)).toEqual(['credential']);
    });

    it('needs the transaction: outside one, setPassword writes at once on its own', async () => {
      const guest = await newGuest();
      await auth.api.setPassword({ body: { newPassword: PASSWORD }, headers: new Headers({ cookie: guest.browser.header() }) });
      expect(await rows.accounts(guest.id)).toHaveLength(1);
      expect(database.inTransaction()).toBe(false);
    });
  });

  describe('(b) Google or Discord, by /link-social from the guest session', () => {
    it('keeps user.id and writes the provider account for the guest; the flags stay for the platform to clear', async () => {
      const guest = await newGuest();
      const start = await post(guest.browser, '/link-social', { provider: 'discord', callbackURL: '/welcome', disableRedirect: true });
      const location = await finishAtProvider(guest.browser, start, { id: '900000000000000001', email: 'person-1@chosen8.example', verified: true });

      expect(new URL(location, BASE_URL).pathname).toBe('/welcome');
      expect(validations).toEqual(['link-account:oauth']);
      const accounts = await rows.accounts(guest.id);
      expect(accounts.map((account) => [account.providerId, account.accountId])).toEqual([['discord', '900000000000000001']]);
      // The library changes nothing on the user: the id, the placeholder address and the guest flag stay.
      expect((await rows.user(guest.id))[0]).toMatchObject({ id: guest.id, email: guest.placeholder, isAnonymous: true });
      expect((await sessionOf(guest.browser))?.user.id).toBe(guest.id);
    });

    it('validateUserInfo refuses before the link is written when the provider\'s address belongs to another user', async () => {
      const owner = await newAccount();
      const guest = await newGuest();
      const start = await post(guest.browser, '/link-social', {
        provider: 'discord',
        callbackURL: '/welcome',
        errorCallbackURL: '/signup',
        disableRedirect: true,
      });
      const location = await finishAtProvider(guest.browser, start, { id: '900000000000000002', email: owner.email.toUpperCase(), verified: true });

      const target = new URL(location, BASE_URL);
      expect(target.pathname).toBe('/signup');
      expect(target.searchParams.get('error')).toBe('UPGRADE_CONFLICT');
      expect(validations).toEqual(['link-account:oauth']);
      expect(await rows.accounts(guest.id)).toEqual([]);
      expect(await database.db.select().from(schema.account).where(eq(schema.account.accountId, '900000000000000002'))).toEqual([]);
      expect((await rows.user(guest.id))[0]).toMatchObject({ email: guest.placeholder, isAnonymous: true });
      expect((await rows.accounts(owner.id)).map((account) => account.providerId)).toEqual(['credential']);
    });

    it('refuses a provider account that another user already has, without moving it', async () => {
      const first = await newGuest();
      const person = { id: '900000000000000003', email: 'person-3@chosen8.example', verified: true };
      await finishAtProvider(first.browser, await post(first.browser, '/link-social', { provider: 'discord', callbackURL: '/welcome', disableRedirect: true }), person);

      const second = await newGuest();
      const start = await post(second.browser, '/link-social', { provider: 'discord', callbackURL: '/welcome', errorCallbackURL: '/signup', disableRedirect: true });
      const location = await finishAtProvider(second.browser, start, person);

      expect(new URL(location, BASE_URL).searchParams.get('error')).toBe('account_already_linked_to_different_user');
      expect(await rows.accounts(second.id)).toEqual([]);
      expect((await rows.accounts(first.id)).map((account) => account.accountId)).toEqual(['900000000000000003']);
    });

    it('refuses a provider address that the provider has not verified', async () => {
      const guest = await newGuest();
      const start = await post(guest.browser, '/link-social', { provider: 'discord', callbackURL: '/welcome', errorCallbackURL: '/signup', disableRedirect: true });
      const location = await finishAtProvider(guest.browser, start, { id: '900000000000000004', email: 'person-4@chosen8.example', verified: false });

      expect(new URL(location, BASE_URL).searchParams.get('error')).toBe('unable_to_link_account');
      expect(await rows.accounts(guest.id)).toEqual([]);
    });
  });

  describe('(c) disableDeleteAnonymousUser: a guest who signs in to an existing account', () => {
    it('by email and password: the session is the account\'s, and the guest row is still there, unchanged', async () => {
      const owner = await newAccount();
      const guest = await newGuest();
      const before = (await rows.user(guest.id))[0];

      const signIn = await post(guest.browser, '/sign-in/email', { email: owner.email, password: PASSWORD });
      expect(signIn.status).toBe(200);
      expect((await sessionOf(guest.browser))?.user.id).toBe(owner.id);

      expect((await rows.user(guest.id))[0]).toEqual(before);
      expect(await rows.accounts(guest.id)).toEqual([]);
    });

    it('by provider: the same, and no second user is made', async () => {
      // An account that already has this provider account linked.
      const owner = await newGuest();
      const person = { id: '900000000000000005', email: 'person-5@chosen8.example', verified: true };
      await finishAtProvider(owner.browser, await post(owner.browser, '/link-social', { provider: 'discord', callbackURL: '/welcome', disableRedirect: true }), person);
      await database.db.update(schema.user).set({ isAnonymous: false, email: 'person-5@chosen8.example' }).where(eq(schema.user.id, owner.id));

      const guest = await newGuest();
      const before = (await rows.user(guest.id))[0];
      const users = await rows.userCount();

      const start = await post(guest.browser, '/sign-in/social', { provider: 'discord', callbackURL: '/', disableRedirect: true });
      const location = await finishAtProvider(guest.browser, start, person);
      expect(new URL(location, BASE_URL).pathname).toBe('/');

      expect((await sessionOf(guest.browser))?.user.id).toBe(owner.id);
      expect((await rows.user(guest.id))[0]).toEqual(before);
      expect(await rows.userCount()).toBe(users);
    });

    it('the library\'s own delete routes remove nothing', async () => {
      const guest = await newGuest();
      const deleteAnonymous = await post(guest.browser, '/delete-anonymous-user', {});
      expect(deleteAnonymous.status).toBe(400);
      const deleteUser = await post(guest.browser, '/delete-user', {});
      expect(deleteUser.status).toBeGreaterThanOrEqual(400);
      expect(await rows.user(guest.id)).toHaveLength(1);
    });
  });

  describe('(d) no second user from a guest session', () => {
    it('the before-hook refuses /sign-up/email with GUEST_USE_UPGRADE and creates no user', async () => {
      const guest = await newGuest();
      const users = await rows.userCount();

      const response = await post(guest.browser, '/sign-up/email', { name: '', email: `second-${Date.now()}@chosen8.example`, password: PASSWORD });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
      expect(await rows.userCount()).toBe(users);
      expect(validations).toEqual([]);
      expect((await sessionOf(guest.browser))?.user.id).toBe(guest.id);
    });

    it('the before-hook refuses a social sign-in with requestSignUp: true and creates no user', async () => {
      const guest = await newGuest();
      const users = await rows.userCount();

      const response = await post(guest.browser, '/sign-in/social', { provider: 'discord', callbackURL: '/', requestSignUp: true, disableRedirect: true });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
      expect(await rows.userCount()).toBe(users);
    });

    it('a guest\'s social sign-in without the flag makes no user for an unknown provider account', async () => {
      const guest = await newGuest();
      const users = await rows.userCount();

      const start = await post(guest.browser, '/sign-in/social', { provider: 'discord', callbackURL: '/', errorCallbackURL: '/signin', disableRedirect: true });
      const location = await finishAtProvider(guest.browser, start, { id: '900000000000000006', email: 'person-6@chosen8.example', verified: true });

      expect(new URL(location, BASE_URL).searchParams.get('error')).toBe('signup_disabled');
      expect(await rows.userCount()).toBe(users);
      expect((await sessionOf(guest.browser))?.user.id).toBe(guest.id);
    });

    it('a sign-up started without a session and finished in a guest session is refused by validateUserInfo', async () => {
      // The flag travels in the provider state, so the before-hook cannot see it at the callback.
      const browser = new Browser();
      const start = await post(browser, '/sign-in/social', { provider: 'discord', callbackURL: '/welcome', errorCallbackURL: '/signup', requestSignUp: true, disableRedirect: true });
      const becameGuest = await post(browser, '/sign-in/anonymous', {});
      const guestId = ((await becameGuest.json()) as { user: { id: string } }).user.id;
      const users = await rows.userCount();
      validations.length = 0;

      const location = await finishAtProvider(browser, start, { id: '900000000000000007', email: 'person-7@chosen8.example', verified: true });

      expect(new URL(location, BASE_URL).searchParams.get('error')).toBe('GUEST_USE_UPGRADE');
      expect(validations).toEqual(['create-user:oauth']);
      expect(await rows.userCount()).toBe(users);
      expect((await sessionOf(browser))?.user.id).toBe(guestId);
    });

    it('a visitor without a session can still create an account both ways', async () => {
      const users = await rows.userCount();
      await newAccount();

      const browser = new Browser();
      const start = await post(browser, '/sign-in/social', { provider: 'discord', callbackURL: '/welcome', requestSignUp: true, disableRedirect: true });
      const location = await finishAtProvider(browser, start, { id: '900000000000000008', email: 'person-8@chosen8.example', verified: true });

      expect(new URL(location, BASE_URL).pathname).toBe('/welcome');
      expect(await rows.userCount()).toBe(users + 2);
      const created = await database.db
        .select({ userId: schema.account.userId })
        .from(schema.account)
        .where(and(eq(schema.account.providerId, 'discord'), eq(schema.account.accountId, '900000000000000008')));
      expect((await sessionOf(browser))?.user.id).toBe(created[0]?.userId);
    });
  });
});
