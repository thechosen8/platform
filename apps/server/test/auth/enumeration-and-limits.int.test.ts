import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  freshAddress,
  freshEmail,
  freshHandle,
  freshIpv4,
  mailsTo,
  PASSWORD,
  selectedRuntimes,
  signUpBody,
  skipAccountsTests,
  skipMailTests,
  startAccountsServer,
  waitForMails,
  type AccountsServer,
} from '../helpers/accounts-server.ts';

// T031: what must not be learned and what must not be tried without end (spec FR-010, FR-011).
// Sign-up and reset requests answer the same for an address with an account and one without; the
// 6th failed sign-in within a minute is refused, per account and per client address; one account's
// link does nothing for another. Through the real server and a real Redis; every value is made up,
// and every address and account is fresh, because a local Redis keeps a run's buckets for a minute.

vi.setConfig({ testTimeout: 60_000 });

const WRONG = 'not the made-up password';

/**
 * Whether two kinds of request take the same time, as far as a client can measure. Each is sent
 * five times in turn and the fastest of each kind is compared, because whatever else the machine
 * is doing only ever adds time; a busy moment gets two more rounds. Every answer must have waited
 * out the floor (400 ms).
 */
async function takeAsLong(one: () => Promise<number>, other: () => Promise<number>): Promise<void> {
  const gaps: number[] = [];
  for (let round = 0; round < 3; round += 1) {
    const first: number[] = [];
    const second: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      first.push(await one());
      second.push(await other());
    }
    for (const ms of [...first, ...second]) expect(ms).toBeGreaterThan(380);
    gaps.push(Math.abs(Math.min(...first) - Math.min(...second)));
    if ((gaps.at(-1) ?? Infinity) < 100) return;
  }
  expect(Math.min(...gaps), 'the gap between the two kinds of request, in ms').toBeLessThan(100);
}

/** What of an answer a client can see, apart from its date. */
async function seen(response: Response): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    if (name !== 'date') headers[name] = value;
  });
  return { status: response.status, body: await response.json(), headers };
}

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`no telling whether an address has an account on ${runtime} (T031)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const created = async () => ({ users: await app.count('user'), profiles: await app.count('profiles'), sessions: await app.count('session') });
    const askReset = (email: string) => app.post('/api/auth/request-password-reset', { email });
    async function timed(send: () => Promise<Response>): Promise<number> {
      const started = performance.now();
      const response = await send();
      await response.arrayBuffer();
      return performance.now() - started;
    }

    it('sign-up answers the same for an address that has an account: status, body, headers, nothing created', async () => {
      const account = await app.newAccount();
      const forNew = await seen(await app.signUp(signUpBody(freshEmail('new'))));
      const before = await created();
      const forKnown = await seen(await app.signUp(signUpBody(account.email)));
      // Another spelling of the same address is the same account.
      const forKnownCased = await seen(await app.signUp(signUpBody(account.email.toUpperCase())));
      expect(forNew.status).toBe(200);
      expect(forNew.body).toEqual({ status: true });
      expect(forKnown).toEqual(forNew);
      expect(forKnownCased).toEqual(forNew);
      expect(forKnown.headers['set-cookie']).toBeUndefined();
      expect(forKnown.headers['set-auth-token']).toBeUndefined();
      expect(await created()).toEqual(before);
      // The account is untouched: its password is still its own, and the handle offered was not taken.
      expect((await app.signIn(account.email)).status).toBe(200);
      expect(await app.sql`select handle from profiles where user_id = ${account.userId}`).toEqual([{ handle: account.handle }]);
    });

    it('sign-up refuses a taken handle the same way for both', async () => {
      const account = await app.newAccount();
      const forNew = await seen(await app.signUp(signUpBody(freshEmail('new'), { handle: account.handle })));
      const forKnown = await seen(await app.signUp(signUpBody(account.email, { handle: account.handle })));
      expect(forNew.status).toBe(409);
      expect(forKnown).toEqual(forNew);
    });

    it.skipIf(skipMailTests)('sign-up mails the owner of a known address nothing, and a new address its link', async () => {
      const account = await app.newAccount();
      await waitForMails(account.email);
      const email = freshEmail('new');
      expect((await app.signUp(signUpBody(account.email))).status).toBe(200);
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      // The new address was asked for last: by the time its mail is there, the other's would be too.
      await waitForMails(email);
      expect(await mailsTo(account.email)).toHaveLength(1);
    });

    it('sign-up takes as long for a known address as for a new one', async () => {
      const account = await app.newAccount();
      await takeAsLong(
        () => timed(() => app.signUp(signUpBody(account.email))),
        () => timed(() => app.signUp(signUpBody(freshEmail('timing')))),
      );
    });

    it('a reset request answers the same for an address without an account, and takes as long', async () => {
      const account = await app.newAccount();
      const forKnown = await seen(await askReset(account.email));
      const forUnknown = await seen(await askReset(freshEmail('nobody')));
      const forPlaceholder = await seen(await askReset('deleted-abc@placeholder.invalid'));
      expect(forKnown.status).toBe(200);
      expect(forUnknown).toEqual(forKnown);
      expect(forPlaceholder).toEqual(forKnown);

      await takeAsLong(
        () => timed(() => askReset(account.email)),
        () => timed(() => askReset(freshEmail('nobody'))),
      );
    });

    it('a failed sign-in answers the same for a wrong password and for an address without an account', async () => {
      const account = await app.newAccount();
      const wrongPassword = await seen(await app.signIn(account.email, WRONG));
      const noAccount = await seen(await app.signIn(freshEmail('nobody'), WRONG));
      expect(wrongPassword.status).toBe(401);
      expect(noAccount).toEqual(wrongPassword);
    });

    it.skipIf(skipMailTests)('one account\'s verification link verifies nobody else, whoever sends it', async () => {
      const owner = freshEmail('owner');
      expect((await app.signUp(signUpBody(owner))).status).toBe(200);
      const token = await app.verifyToken(owner);
      const other = await app.newAccount();
      const response = await app.post('/api/auth/verify-email', { token, email: other.email, userId: other.userId }, other.cookie);
      expect(response.status).toBe(400);
      expect(await app.sql`select email_verified from "user" where id = ${other.userId}`).toEqual([{ email_verified: false }]);
      expect(await app.sql`select email_verified from "user" where email = ${owner}`).toEqual([{ email_verified: false }]);
    });

    it.skipIf(skipMailTests)('one account\'s reset link resets only that account, whoever sends it and whatever else is sent', async () => {
      const owner = await app.newAccount();
      const other = await app.newAccount();
      expect((await askReset(owner.email)).status).toBe(200);
      const token = await app.resetToken(owner.email, 2);
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      // Sent from the other account's session, naming the other account every way a body or a query can.
      const response = await app.post(`/api/auth/reset-password?email=${encodeURIComponent(other.email)}&userId=${other.userId}`, { token, newPassword, email: other.email, userId: other.userId }, other.cookie);
      expect(response.status).toBe(200);
      expect((await app.signIn(other.email, newPassword)).status).toBe(401);
      expect((await app.signIn(other.email, PASSWORD)).status).toBe(200);
      expect((await app.request('/api/me', { headers: { cookie: other.cookie } })).status).toBe(200);
      expect((await app.signIn(owner.email, newPassword)).status).toBe(200);
    });
  });

  describe.skipIf(skipAccountsTests)(`the sign-in limits on ${runtime} (T031, T037)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const sessions = () => app.count('session');

    async function expectLimited(response: Response): Promise<void> {
      expect(response.status).toBe(429);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('RATE_LIMITED');
      const retryAfter = Number(response.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get('set-auth-token')).toBeNull();
    }

    it('refuses the 6th failed sign-in to one account within the minute, from whatever address, and checks no password then', async () => {
      const account = await app.newAccount();
      for (let i = 0; i < 5; i += 1) expect((await app.signIn(account.email, WRONG, freshIpv4())).status, `attempt ${i + 1}`).toBe(401);
      const before = await sessions();
      await expectLimited(await app.signIn(account.email, WRONG, freshIpv4()));
      // The refused request does not reach the library: the right password gets the same answer and no session.
      await expectLimited(await app.signIn(account.email, PASSWORD, freshIpv4()));
      expect(await sessions()).toBe(before);
      // The session the account already had goes on.
      expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);
    });

    it('counts every spelling of the address as the one account', async () => {
      const account = await app.newAccount();
      const [local = '', domain = ''] = account.email.split('@');
      const spellings = [account.email, account.email.toUpperCase(), `${local.toUpperCase()}@${domain}`, `${local}@${domain.toUpperCase()}`, ` ${account.email}`];
      const answers: number[] = [];
      for (const spelling of spellings) answers.push((await app.signIn(spelling, WRONG, freshIpv4())).status);
      // A spelling the library does not take as the account's (the leading space) is refused as a failed attempt all the same.
      expect(answers.filter((status) => status === 401 || status === 400)).toHaveLength(5);
      const failedForTheAccount = answers.filter((status) => status === 401).length;
      for (let i = failedForTheAccount; i < 5; i += 1) expect((await app.signIn(account.email, WRONG, freshIpv4())).status).toBe(401);
      await expectLimited(await app.signIn(account.email.toUpperCase(), PASSWORD, freshIpv4()));
      await expectLimited(await app.signIn(account.email, PASSWORD, freshIpv4()));
    });

    it('limits an address without an account the same way, so the limit tells nothing', async () => {
      const email = freshEmail('nobody');
      for (let i = 0; i < 5; i += 1) expect((await app.signIn(email, WRONG, freshIpv4())).status, `attempt ${i + 1}`).toBe(401);
      await expectLimited(await app.signIn(email, WRONG, freshIpv4()));
      await expectLimited(await app.signIn(email.toUpperCase(), WRONG, freshIpv4()));
    });

    it('refuses the 6th failed sign-in from one address within the minute, whichever accounts it tried', async () => {
      const address = freshIpv4();
      const untouched = await app.newAccount();
      for (let i = 0; i < 5; i += 1) expect((await app.signIn(freshEmail(`sprayed-${i}`), WRONG, address)).status, `attempt ${i + 1}`).toBe(401);
      const before = await sessions();
      await expectLimited(await app.signIn(freshEmail('sprayed-6'), WRONG, address));
      await expectLimited(await app.signIn(untouched.email, PASSWORD, address));
      expect(await sessions()).toBe(before);
      // From another address the same account signs in: only the address was held back.
      expect((await app.signIn(untouched.email, PASSWORD, freshIpv4())).status).toBe(200);
    });

    it('counts attempts made at the same moment: of 12 at once, 5 are checked', async () => {
      const account = await app.newAccount();
      const answers = await Promise.all(Array.from({ length: 12 }, () => app.signIn(account.email, WRONG, freshIpv4())));
      const statuses = answers.map((response) => response.status).sort();
      expect(statuses.filter((status) => status === 401)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    });

    it('does not count sign-ins that succeed', async () => {
      const account = await app.newAccount();
      const address = freshIpv4();
      for (let i = 0; i < 8; i += 1) expect((await app.signIn(account.email, PASSWORD, address)).status, `sign-in ${i + 1}`).toBe(200);
      // And the failed ones before a success stay counted: a right password does not clear them.
      for (let i = 0; i < 4; i += 1) expect((await app.signIn(account.email, WRONG, address)).status).toBe(401);
      expect((await app.signIn(account.email, PASSWORD, address)).status).toBe(200);
      expect((await app.signIn(account.email, WRONG, address)).status).toBe(401);
      await expectLimited(await app.signIn(account.email, WRONG, address));
    });

    it.each([
      ['no address', {}],
      ['two addresses', { 'x-forwarded-for': '203.0.113.7, 198.51.100.1' }],
      ['something that is no address', { 'x-forwarded-for': 'not-an-address' }],
    ])('refuses a sign-in that comes with %s, and checks no password', async (_name, headers) => {
      const account = await app.newAccount();
      const before = await sessions();
      const response = await app.signIn(account.email, PASSWORD, null, headers);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'CLIENT_ADDRESS_MISSING' });
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await sessions()).toBe(before);
    });

    it.each([
      ['a form body', 'application/x-www-form-urlencoded', (email: string) => `email=${encodeURIComponent(email)}&password=${encodeURIComponent(PASSWORD)}`],
      ['a JSON list', 'application/json', (email: string) => JSON.stringify([{ email, password: PASSWORD }])],
      ['an address that is no text', 'application/json', (email: string) => JSON.stringify({ email: [email], password: PASSWORD })],
      ['a password that is no text', 'application/json', (email: string) => JSON.stringify({ email, password: [PASSWORD] })],
      ['no body', 'application/json', () => ''],
    ])('refuses a sign-in with %s before the library: the limit could not have counted it', async (_name, contentType, bodyOf) => {
      const account = await app.newAccount();
      const before = await sessions();
      const response = await fetch(`${app.server.url}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: app.webOrigin, 'x-forwarded-for': freshAddress(), 'content-type': contentType },
        body: bodyOf(account.email),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await sessions()).toBe(before);
    });

    it('has no second door: other spellings of the sign-in path sign nobody in', async () => {
      const account = await app.newAccount();
      const before = await sessions();
      for (const path of ['/api/auth/sign-in/email/', '/api/auth/sign-in/email//', '/api/auth//sign-in/email', '/api/auth/sign-in/EMAIL', '/api/auth/sign-in/email%2F', '/api/auth/sign-in/./email']) {
        const response = await app.post(path, { email: account.email, password: PASSWORD });
        expect(response.status, path).not.toBe(200);
        expect(response.headers.getSetCookie(), path).toEqual([]);
        expect(response.headers.get('set-auth-token'), path).toBeNull();
      }
      expect(await sessions()).toBe(before);
    });

    it('counts wrong current passwords on a password change in the account\'s bucket, and refuses the 6th', async () => {
      const account = await app.newAccount();
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      const change = (currentPassword: string) => app.post('/api/auth/change-password', { currentPassword, newPassword }, account.cookie);
      for (let i = 0; i < 5; i += 1) expect((await change(WRONG)).status, `attempt ${i + 1}`).toBe(400);
      await expectLimited(await change(WRONG));
      await expectLimited(await change(PASSWORD));
      // The password did not change, and the same bucket holds sign-in back too.
      await expectLimited(await app.signIn(account.email, PASSWORD, freshIpv4()));
      const [row] = await app.sql<Array<{ n: number }>>`select count(*)::int as n from account where user_id = ${account.userId} and updated_at > created_at + interval '1 second'`;
      expect(row?.n).toBe(0);
    });

    it('a right current password is not counted, and without a session the change is refused uncounted', async () => {
      const account = await app.newAccount();
      let current = PASSWORD;
      for (let i = 0; i < 7; i += 1) {
        const next = `made-up passphrase number ${i}`;
        app.secrets.push(next);
        expect((await app.post('/api/auth/change-password', { currentPassword: current, newPassword: next }, account.cookie)).status, `change ${i + 1}`).toBe(200);
        current = next;
      }
      for (let i = 0; i < 7; i += 1) expect((await app.post('/api/auth/change-password', { currentPassword: WRONG, newPassword: PASSWORD })).status).toBe(401);
      expect((await app.signIn(account.email, current, freshIpv4())).status).toBe(200);
    });

    it('wrote no address, client address or password to its output', () => {
      const output = app.output();
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      for (const part of ['@example.test', '@EXAMPLE.TEST', WRONG, '198.18.', '198.19.']) expect(output).not.toContain(part);
    });
  });

  describe.skipIf(skipAccountsTests)(`the sign-in limits with Redis down on ${runtime} (T037)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      // Nothing listens there.
      app = await startAccountsServer(runtime, { REDIS_URL: 'redis://127.0.0.1:1' });
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    it('refuses a sign-in it cannot count: 503 UNAVAILABLE, quickly, and no session', async () => {
      // Sign-up has no limit of its own, so the account exists.
      const email = freshEmail('uncounted');
      expect((await app.signUp(signUpBody(email, { handle: freshHandle() }))).status).toBe(200);
      const started = Date.now();
      const response = await app.signIn(email, PASSWORD);
      expect(Date.now() - started).toBeLessThan(4000);
      expect(response.status).toBe(503);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('UNAVAILABLE');
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await app.count('session')).toBe(0);
      // The same answer for an address without an account.
      expect((await app.signIn(freshEmail('nobody'), PASSWORD)).status).toBe(503);
    });
  });
}
