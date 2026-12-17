import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { normaliseAddress } from '../../src/middleware/session.ts';
import { createServerRateLimiter } from '../../src/ratelimit.ts';
import {
  AUTH_SECRET,
  freshAddress,
  freshEmail,
  freshHandle,
  OTHER_CLIENT_ORIGIN,
  PASSWORD,
  selectedRuntimes,
  SESSION_COOKIE,
  skipAccountsTests,
  skipMailTests,
  startAccountsServer,
  TERMS,
  type AccountsServer,
  type SignedIn,
} from '../helpers/accounts-server.ts';
import { relayTo } from '../helpers/redis-relay.ts';

// T041 and T042 through the server (acceptance SC-001; spec FR-018, FR-019; contracts/http-api.md
// section 2, `POST /api/me/upgrade`): a guest becomes an account with the same `userId`, keeping
// every record attached to it; an address another identity has refuses the upgrade and changes
// neither; who may ask, and how often. The upgrade itself is tested in packages/platform
// (test/auth/guest-upgrade*.int.test.ts). Every value here is made up.

vi.setConfig({ testTimeout: 60_000 });

interface Me {
  userId: string;
  handle: string | null;
  isGuest: boolean;
  emailVerified: boolean;
  verified: boolean;
  handleChangeAllowedAt: string | null;
}

/** The session cookie an answer sets, as `name=value`, or null. */
function sessionCookieOf(response: Response): string | null {
  const lines = response.headers.getSetCookie().filter((line) => line.startsWith(`${SESSION_COOKIE}=`));
  expect(lines.length).toBeLessThanOrEqual(1);
  return lines[0]?.split(';')[0] ?? null;
}

const upgradeBody = (email: string, overrides: Record<string, unknown> = {}) => ({
  email,
  password: PASSWORD,
  handle: freshHandle(),
  ...TERMS,
  ageConfirmed: true,
  ...overrides,
});

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`guest upgrade on ${runtime} (T041, T042, T043)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      await app.sql`create table test_owned_records (id serial primary key, user_id text not null references "user"(id), note text not null)`;
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const upgrade = (who: Pick<SignedIn, 'cookie'> | null, body: unknown, address: string | null = freshAddress(), headers: Record<string, string> = {}) =>
      app.request('/api/me/upgrade', {
        method: 'POST',
        headers: { origin: app.webOrigin, ...(who === null ? {} : { cookie: who.cookie }), ...(address === null ? {} : { 'x-forwarded-for': address }), ...headers },
        body,
      });
    const rowsOf = async (userId: string) => ({
      user: await app.sql`select id, email, email_verified, is_anonymous, name, created_at from "user" where id = ${userId}`,
      profile: await app.sql`select * from profiles where user_id = ${userId}`,
      accounts: await app.sql`select id, provider_id, account_id, password from account where user_id = ${userId}`,
    });

    it('keeps the identity: the same userId, isGuest false, the chosen handle, and every record still attached (SC-001)', async () => {
      const guest = await app.newGuest();
      await app.sql`insert into test_owned_records (user_id, note) values (${guest.userId}, 'a finished match'), (${guest.userId}, 'a setting')`;
      const email = freshEmail('upgraded');
      const handle = `Saved_${freshHandle().slice(2, 10)}`;

      const response = await upgrade(guest, upgradeBody(email, { handle }));
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const text = await response.text();
      const body = JSON.parse(text) as Me;
      expect(body).toMatchObject({ userId: guest.userId, handle, isGuest: false, emailVerified: false, verified: false, handleChangeAllowedAt: null });
      expect(text).not.toContain(email);
      expect(text).not.toContain(PASSWORD);

      // The session is replaced (review of PR #47, finding 2): a new cookie for the same identity,
      // no token to a request that carried a cookie, and every session of the guest has ended.
      expect(response.headers.get('set-auth-token')).toBeNull();
      const renewed = sessionCookieOf(response);
      expect(renewed).not.toBeNull();
      expect(renewed).not.toBe(guest.cookie);
      app.secrets.push(renewed ?? '');
      expect((await app.request('/api/me', { headers: { cookie: guest.cookie } })).status).toBe(401);
      expect((await app.request('/api/me', { headers: { authorization: `Bearer ${guest.bearer}` } })).status).toBe(401);
      const me = (await (await app.request('/api/me', { headers: { cookie: renewed ?? '' } })).json()) as Me;
      expect(me).toEqual(body);
      expect(await app.sql`select count(*)::int as n from session where user_id = ${guest.userId}`).toEqual([{ n: 1 }]);
      expect(await app.sql`select note from test_owned_records where user_id = ${guest.userId} order by id`).toEqual([{ note: 'a finished match' }, { note: 'a setting' }]);
      expect(await app.sql`select count(*)::int as n from "user" where email = ${email}`).toEqual([{ n: 1 }]);
      const rows = await rowsOf(guest.userId);
      expect(rows.user[0]).toMatchObject({ id: guest.userId, email, is_anonymous: false, email_verified: false });
      expect(rows.profile[0]).toMatchObject({ handle, is_guest: false, handle_changed_at: null, terms_version: 'draft-1', privacy_version: 'draft-1' });
      expect(rows.accounts).toEqual([expect.objectContaining({ provider_id: 'credential', account_id: guest.userId })]);

      // A public profile now, and the password signs in to the same identity.
      expect((await app.request(`/api/profiles/${handle.toLowerCase()}`)).status).toBe(200);
      const signIn = await app.signIn(email);
      expect(signIn.status).toBe(200);
      expect(((await signIn.json()) as { user: { id: string } }).user.id).toBe(guest.userId);
      expect(app.output()).not.toContain(email);
    });

    it.skipIf(skipMailTests)('mails the new address a verification link, and the link confirms it', async () => {
      const guest = await app.newGuest();
      const email = freshEmail('upgrade-mail');
      const upgraded = await upgrade(guest, upgradeBody(email));
      expect(upgraded.status).toBe(200);
      const cookie = sessionCookieOf(upgraded) ?? '';
      app.secrets.push(cookie);
      const token = await app.verifyToken(email);
      const verified = await app.post('/api/auth/verify-email', { token }, cookie);
      expect(verified.status).toBe(200);
      const me = (await (await app.request('/api/me', { headers: { cookie } })).json()) as Me;
      expect(me).toMatchObject({ userId: guest.userId, emailVerified: true, verified: true });
    });

    it('works for a client on another allowed origin with the signed bearer token', async () => {
      const guest = await app.newGuest();
      const response = await app.request('/api/me/upgrade', {
        method: 'POST',
        headers: { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${guest.bearer}`, 'x-forwarded-for': freshAddress() },
        body: upgradeBody(freshEmail('bearer')),
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as Me).userId).toBe(guest.userId);
      // A new signed token for the same identity, and no cookie; the guest's token has ended.
      expect(sessionCookieOf(response)).toBeNull();
      const token = response.headers.get('set-auth-token') ?? '';
      expect(token).toContain('.');
      expect(token).not.toBe(guest.bearer);
      app.secrets.push(token);
      const asked = (bearer: string) => app.request('/api/me', { headers: { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${bearer}` } });
      expect((await asked(guest.bearer)).status).toBe(401);
      const me = await asked(token);
      expect(me.status).toBe(200);
      expect(((await me.json()) as Me)).toMatchObject({ userId: guest.userId, isGuest: false });
    });

    it('answers only the new session when the guest\'s was due for its daily refresh', async () => {
      const guest = await app.newGuest();
      // Last refreshed two days ago: the server would renew it on this request.
      await app.sql`update session set updated_at = now() - interval '2 days' where user_id = ${guest.userId}`;
      const response = await upgrade(guest, upgradeBody(freshEmail('refresh-due')));
      expect(response.status).toBe(200);
      const renewed = sessionCookieOf(response) ?? '';
      app.secrets.push(renewed);
      const me = await app.request('/api/me', { headers: { cookie: renewed } });
      expect(me.status).toBe(200);
      expect(((await me.json()) as Me).userId).toBe(guest.userId);
      expect((await app.request('/api/me', { headers: { cookie: guest.cookie } })).status).toBe(401);
    });

    describe('an address that belongs to another identity (FR-019)', () => {
      it('refuses with 409 UPGRADE_CONFLICT, in any letter case, and changes neither identity', async () => {
        const owner = await app.newAccount();
        const guest = await app.newGuest();
        const before = [await rowsOf(owner.userId), await rowsOf(guest.userId)];
        for (const email of [owner.email, owner.email.toUpperCase()]) {
          const response = await upgrade(guest, upgradeBody(email, { password: 'the guest made this up' }));
          expect(response.status).toBe(409);
          const text = await response.text();
          expect(JSON.parse(text)).toEqual({ code: 'UPGRADE_CONFLICT', message: expect.any(String) as string });
          // Nothing of the other identity is in the answer.
          expect(text).not.toContain(owner.userId);
          expect(text).not.toContain(owner.handle);
        }
        expect([await rowsOf(owner.userId), await rowsOf(guest.userId)]).toEqual(before);
        expect((await app.signIn(owner.email)).status).toBe(200);
        expect((await app.signIn(owner.email, 'the guest made this up')).status).toBe(401);
        const me = (await (await app.request('/api/me', { headers: { cookie: guest.cookie } })).json()) as Me;
        expect(me).toMatchObject({ userId: guest.userId, isGuest: true });
      });
    });

    describe('who may ask', () => {
      it('answers 401 to a visitor and 403 NOT_A_GUEST to an account, and changes nothing', async () => {
        const account = await app.newAccount();
        const before = await rowsOf(account.userId);
        const visitor = await upgrade(null, upgradeBody(freshEmail('visitor')));
        expect(visitor.status).toBe(401);
        expect(((await visitor.json()) as { code: string }).code).toBe('UNAUTHENTICATED');
        const asAccount = await upgrade(account, upgradeBody(freshEmail('account')));
        expect(asAccount.status).toBe(403);
        expect(((await asAccount.json()) as { code: string }).code).toBe('NOT_A_GUEST');
        expect(await rowsOf(account.userId)).toEqual(before);
      });

      it('refuses a body that is not JSON, a request from another origin, and one without a client address', async () => {
        const guest = await app.newGuest();
        const before = await rowsOf(guest.userId);
        const form = await app.request('/api/me/upgrade', {
          method: 'POST',
          headers: { origin: app.webOrigin, cookie: guest.cookie, 'x-forwarded-for': freshAddress(), 'content-type': 'application/x-www-form-urlencoded' },
        });
        expect([form.status, ((await form.json()) as { code: string }).code]).toEqual([400, 'BAD_REQUEST']);
        const crossSite = await upgrade(guest, upgradeBody(freshEmail('cross')), freshAddress(), { origin: 'https://elsewhere.example' });
        expect([crossSite.status, ((await crossSite.json()) as { code: string }).code]).toEqual([403, 'ORIGIN_NOT_ALLOWED']);
        const noAddress = await upgrade(guest, upgradeBody(freshEmail('no-address')), null);
        expect([noAddress.status, ((await noAddress.json()) as { code: string }).code]).toEqual([400, 'CLIENT_ADDRESS_MISSING']);
        expect(await rowsOf(guest.userId)).toEqual(before);
      });

      it('answers each refusal with its code and the shared body', async () => {
        const owner = await app.newAccount();
        const cases: Array<[Record<string, unknown>, number, string]> = [
          [upgradeBody('not-an-address'), 400, 'INVALID_EMAIL'],
          [upgradeBody(freshEmail('short'), { password: 'x'.repeat(7) }), 400, 'PASSWORD_TOO_SHORT'],
          [upgradeBody(freshEmail('age'), { ageConfirmed: false }), 422, 'AGE_NOT_CONFIRMED'],
          [upgradeBody(freshEmail('terms'), { termsVersion: '' }), 422, 'TERMS_NOT_ACCEPTED'],
          [upgradeBody(freshEmail('handle'), { handle: 'guest-abcdef' }), 422, 'HANDLE_INVALID'],
          [upgradeBody(freshEmail('taken'), { handle: owner.handle.toUpperCase() }), 409, 'HANDLE_TAKEN'],
        ];
        for (const [body, status, code] of cases) {
          // Each by a guest and from an address of its own: every attempt counts in the limit.
          const guest = await app.newGuest();
          const response = await upgrade(guest, body);
          expect(response.status, code).toBe(status);
          expect(await response.json()).toEqual({ code, message: expect.any(String) as string });
          expect((await rowsOf(guest.userId)).user[0]).toMatchObject({ is_anonymous: true });
        }
      });
    });

    describe('the limit: 5 attempts a minute per guest and per client address (research.md D8)', () => {
      it('refuses the 6th attempt of one guest within a minute, also with a right address, and only successes are given back', async () => {
        const owner = await app.newAccount();
        const guest = await app.newGuest();
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          expect((await upgrade(guest, upgradeBody(owner.email))).status, `attempt ${attempt}`).toBe(409);
        }
        const sixth = await upgrade(guest, upgradeBody(freshEmail('sixth')));
        expect(sixth.status).toBe(429);
        expect(((await sixth.json()) as { code: string }).code).toBe('RATE_LIMITED');
        expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
        expect((await rowsOf(guest.userId)).user[0]).toMatchObject({ is_anonymous: true });
      });

      it('refuses the 6th attempt from one client address within a minute, whatever the guest', async () => {
        const owner = await app.newAccount();
        const address = freshAddress();
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          const guest = await app.newGuest();
          expect((await upgrade(guest, upgradeBody(owner.email), address)).status, `attempt ${attempt}`).toBe(409);
        }
        const guest = await app.newGuest();
        const sixth = await upgrade(guest, upgradeBody(freshEmail('from-address')), address);
        expect(sixth.status).toBe(429);
        // From another address the same guest goes through.
        expect((await upgrade(guest, upgradeBody(freshEmail('elsewhere')))).status).toBe(200);
      });
    });
  });

  describe.skipIf(skipAccountsTests)(`refused upgrades by the hour on ${runtime} (review of PR #47, finding 5)`, () => {
    let app: AccountsServer;
    let redis: Redis;
    // The server's own limiter over the same Redis: the test spends tokens as the server would.
    let limiter: ReturnType<typeof createServerRateLimiter>;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      redis = new Redis(process.env['REDIS_URL'] ?? '', { lazyConnect: true });
      await redis.connect();
      limiter = createServerRateLimiter(redis, AUTH_SECRET);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
      redis?.disconnect();
    }, 30_000);

    const upgrade = (who: Pick<SignedIn, 'cookie'>, body: unknown, address: string) =>
      app.request('/api/me/upgrade', { method: 'POST', headers: { origin: app.webOrigin, cookie: who.cookie, 'x-forwarded-for': address }, body });
    /** 19 of the hour's 20 refused attempts from `address`, as if made earlier in the hour. */
    const spendNineteen = async (address: string) => {
      // Counted as the server counts it: an IPv6 address by its /64.
      const subject = normaliseAddress(address) ?? '';
      for (let taken = 0; taken < 19; taken += 1) expect((await limiter.take('upgradeRefusedHourly', subject)).allowed).toBe(true);
    };

    it('refuses with 429 RATE_LIMITED past 20 refused attempts an hour from one address, and never gives a refusal back', async () => {
      const address = freshAddress();
      await spendNineteen(address);
      // The 20th, refused: it stays counted.
      const refused = await upgrade(await app.newGuest(), upgradeBody(freshEmail('twentieth'), { password: 'short' }), address);
      expect(refused.status).toBe(400);
      // The next one, from another guest and with a right body, is over the hour's limit.
      const guest = await app.newGuest();
      const over = await upgrade(guest, upgradeBody(freshEmail('over')), address);
      expect(over.status).toBe(429);
      expect(((await over.json()) as { code: string }).code).toBe('RATE_LIMITED');
      // A minute's bucket would answer within a minute; this one answers in the hour.
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(60);
      expect(await app.sql`select is_anonymous from "user" where id = ${guest.userId}`).toEqual([{ is_anonymous: true }]);
    });

    it('gives a successful upgrade back, so it does not count toward the 20', async () => {
      const address = freshAddress();
      await spendNineteen(address);
      expect((await upgrade(await app.newGuest(), upgradeBody(freshEmail('saved-a')), address)).status).toBe(200);
      expect((await upgrade(await app.newGuest(), upgradeBody(freshEmail('saved-b')), address)).status).toBe(200);
    });
  });

  describe.skipIf(skipAccountsTests)(`guest upgrade while Redis is away on ${runtime}`, () => {
    let app: AccountsServer;
    let redis: Awaited<ReturnType<typeof relayTo>>;

    beforeAll(async () => {
      redis = await relayTo(process.env['REDIS_URL'] ?? '');
      app = await startAccountsServer(runtime, { REDIS_URL: redis.url });
      // Until its first connection through the relay is up, the server cannot count and refuses
      // every limited request (it fails closed). Wait for a limited route to answer before the
      // guest is made, so the 503 below comes from the relay being closed and nothing else.
      const until = Date.now() + 15_000;
      for (;;) {
        const probe = await app.request('/api/handles/warm-up/available', { headers: { 'x-forwarded-for': freshAddress() } });
        if (probe.status === 200) break;
        if (Date.now() > until) throw new Error(`the server could not reach Redis through the relay: ${probe.status}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
      await redis?.close();
    }, 30_000);

    it('refuses an upgrade it cannot count: 503 UNAVAILABLE, and the guest stays a guest', async () => {
      const guest = await app.newGuest();
      await redis.close();
      const response = await app.request('/api/me/upgrade', {
        method: 'POST',
        headers: { origin: app.webOrigin, cookie: guest.cookie, 'x-forwarded-for': freshAddress() },
        body: upgradeBody(freshEmail('no-redis')),
      });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code: string }).code).toBe('UNAVAILABLE');
      expect(await app.sql`select is_anonymous from "user" where id = ${guest.userId}`).toEqual([{ is_anonymous: true }]);
      expect(await app.sql`select count(*)::int as n from account where user_id = ${guest.userId}`).toEqual([{ n: 0 }]);
    });
  });
}
