import { connect, createServer, type Socket } from 'node:net';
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

/**
 * A relay to the Redis at `target` on a loopback port of its own. Closing it ends every connection
 * through it and takes no new one: for the server that uses it, Redis has gone away.
 */
async function relayTo(target: string): Promise<{ url: string; close(): Promise<void> }> {
  const { hostname, port } = new URL(target);
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(port || 6379), hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    client.pipe(upstream);
    upstream.pipe(client);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (typeof address !== 'object' || address === null) throw new Error('no port for the relay');
  let closed = false;
  return {
    url: `redis://127.0.0.1:${address.port}`,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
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
    const askReset = (email: string) => app.askReset(email);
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

    it.skipIf(skipMailTests)('sign-up mails the owner of a known address one notice an hour, with no link that does anything (finding 7)', async () => {
      const account = await app.newAccount();
      await waitForMails(account.email);
      const first = await seen(await app.signUp(signUpBody(account.email)));
      const [notice] = await waitForMails(account.email, 2);
      expect(notice?.subject).toMatch(/already have/i);
      expect(notice?.text).toContain(`Hello ${account.handle},`);
      expect(notice?.text.match(/https?:\/\/\S+/g)).toEqual([`${app.webOrigin}/signin`, `${app.webOrigin}/reset`]);
      expect(`${notice?.text}${notice?.html}`).not.toMatch(/\/verify\/|\/reset\/[A-Za-z0-9]/);

      // Again within the hour, in another spelling and from another address: the same answer, no second notice.
      const second = await seen(await app.signUp(signUpBody(account.email.toUpperCase())));
      const third = await seen(await app.signUp(signUpBody(account.email)));
      expect(second).toEqual(first);
      expect(third).toEqual(first);
      // A new address was asked for last: by the time its mail is there, another notice would be too.
      const email = freshEmail('new');
      expect(await seen(await app.signUp(signUpBody(email)))).toEqual(first);
      await waitForMails(email);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await mailsTo(account.email)).toHaveLength(2);
      // The owner's account is as it was.
      expect((await app.signIn(account.email)).status).toBe(200);
    });

    it('two sign-ups for one new address at the same moment are answered alike, and make one account (finding 10)', async () => {
      for (let round = 0; round < 3; round += 1) {
        const email = freshEmail('twice');
        const before = await created();
        const answers = await Promise.all([app.signUp(signUpBody(email)), app.signUp(signUpBody(email)), app.signUp(signUpBody(email))]);
        const [one, two, three] = await Promise.all(answers.map(seen));
        expect(one?.status).toBe(200);
        expect(one?.body).toEqual({ status: true });
        expect(two).toEqual(one);
        expect(three).toEqual(one);
        expect(await created()).toEqual({ users: before.users + 1, profiles: before.profiles + 1, sessions: before.sessions });
        expect((await app.signIn(email)).status).toBe(200);
      }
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

      // An account is mailed at most three reset links an hour, so each timed request asks for a fresh one.
      await takeAsLong(
        async () => {
          const { email } = await app.newAccount();
          return timed(() => askReset(email));
        },
        () => timed(() => askReset(freshEmail('nobody'))),
      );
    });

    it('a change of address answers the same and takes as long for an address another account has (finding 5)', async () => {
      const taken = await app.newAccount();
      // One mail a minute per account, so every request comes from an account of its own.
      const change = async (newEmail: string) => {
        const { cookie } = await app.newAccount();
        return { send: () => app.post('/api/auth/change-email', { newEmail, currentPassword: PASSWORD }, cookie) };
      };
      const forTaken = await seen(await (await change(taken.email)).send());
      const forFree = await seen(await (await change(freshEmail('free'))).send());
      expect(forTaken.status).toBe(200);
      expect(forFree).toEqual(forTaken);
      await takeAsLong(
        async () => timed((await change(taken.email)).send),
        async () => timed((await change(freshEmail('free'))).send),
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
      // One text that is a JSON object and a form at once: read as JSON it names a decoy, read as
      // a form it names the account (review of PR #38, finding 1).
      [
        'a body that is JSON and a form at once',
        'application/x-www-form-urlencoded',
        (email: string) => JSON.stringify({ email: 'decoy@example.test', password: 'x', z: `&email=${encodeURIComponent(email)}&password=${encodeURIComponent(PASSWORD)}&y=` }),
      ],
      [
        'the same with a charset',
        'application/x-www-form-urlencoded; charset=utf-8',
        (email: string) => JSON.stringify({ email: 'decoy@example.test', password: 'x', z: `&email=${encodeURIComponent(email)}&password=${encodeURIComponent(PASSWORD)}&y=` }),
      ],
      ['JSON sent as plain text', 'text/plain', (email: string) => JSON.stringify({ email, password: PASSWORD })],
      ['JSON sent as a multipart form', 'multipart/form-data; boundary=x', (email: string) => JSON.stringify({ email, password: PASSWORD })],
      ['JSON sent without a type', '', (email: string) => JSON.stringify({ email, password: PASSWORD })],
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

    it('a body that is JSON and a form at once cannot try an account\'s password past its limit', async () => {
      const account = await app.newAccount();
      const before = await sessions();
      const smuggled = (password: string) =>
        fetch(`${app.server.url}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { origin: app.webOrigin, 'x-forwarded-for': freshIpv4(), 'content-type': 'application/x-www-form-urlencoded' },
          body: JSON.stringify({ email: freshEmail('decoy'), password: 'x', z: `&email=${encodeURIComponent(account.email)}&password=${encodeURIComponent(password)}&y=` }),
        });
      // Twelve guesses, each with a decoy of its own and from an address of its own, and the right password last.
      for (let i = 0; i < 12; i += 1) expect((await smuggled(WRONG)).status, `guess ${i + 1}`).toBe(400);
      const right = await smuggled(PASSWORD);
      expect(right.status).toBe(400);
      expect(right.headers.getSetCookie()).toEqual([]);
      expect(right.headers.get('set-auth-token')).toBeNull();
      expect(await sessions()).toBe(before);
      // None of them was a checked attempt on the account: its bucket is untouched.
      for (let i = 0; i < 5; i += 1) expect((await app.signIn(account.email, WRONG, freshIpv4())).status).toBe(401);
      await expectLimited(await app.signIn(account.email, PASSWORD, freshIpv4()));
    });

    it('hands the library the address and the password that were counted, and nothing else of the body', async () => {
      const account = await app.newAccount();
      // `rememberMe: false` would make the library's cookie end with the browser session.
      const response = await app.post(
        '/api/auth/sign-in/email?callbackURL=https%3A%2F%2Felsewhere.example.test',
        { email: account.email, password: PASSWORD, rememberMe: false, callbackURL: 'https://elsewhere.example.test/x' },
        undefined,
        { 'x-forwarded-for': freshIpv4() },
      );
      expect(response.status).toBe(200);
      expect(app.sessionOf(response).cookieLine).toMatch(/Max-Age=\d+/i);
      expect(response.headers.get('location')).toBeNull();
      expect(JSON.stringify(await response.json())).not.toContain('elsewhere');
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
      // Every change ends the other sessions and hands this one a new cookie.
      let cookie = account.cookie;
      for (let i = 0; i < 7; i += 1) {
        const next = `made-up passphrase number ${i}`;
        app.secrets.push(next);
        const changed = await app.post('/api/auth/change-password', { currentPassword: current, newPassword: next }, cookie);
        expect(changed.status, `change ${i + 1}`).toBe(200);
        cookie = app.sessionOf(changed).cookie;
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

  describe.skipIf(skipAccountsTests)(`the sign-up and reset limits on ${runtime} (review of PR #38, finding 4)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    async function expectLimited(response: Response): Promise<void> {
      expect(response.status).toBe(429);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('RATE_LIMITED');
      const retryAfter = Number(response.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(3600);
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    const from = (address: string) => ({ 'x-forwarded-for': address });

    it('refuses the 6th sign-up from one address within the hour, whatever the addresses asked for, and creates nothing then', async () => {
      const address = freshIpv4();
      const known = await app.newAccount();
      // Refused sign-ups hash nothing and mail nothing: they are not counted.
      for (let i = 0; i < 7; i += 1) expect((await app.signUp(signUpBody(freshEmail('refused'), { handle: 'ab' }), from(address))).status).toBe(422);
      expect((await app.signUp(signUpBody(freshEmail('refused'), { handle: known.handle }), from(address))).status).toBe(409);
      // Accepted ones are, for a new address and for a known one alike.
      for (let i = 0; i < 4; i += 1) expect((await app.signUp(signUpBody(freshEmail(`counted-${i}`)), from(address))).status, `sign-up ${i + 1}`).toBe(200);
      expect((await app.signUp(signUpBody(known.email), from(address))).status).toBe(200);

      const users = await app.count('user');
      const sixth = freshEmail('sixth');
      await expectLimited(await app.signUp(signUpBody(sixth), from(address)));
      await expectLimited(await app.signUp(signUpBody(known.email), from(address)));
      // A refused field is not looked at any more either: the limit answers first.
      await expectLimited(await app.signUp(signUpBody(freshEmail('refused'), { handle: 'ab' }), from(address)));
      expect(await app.count('user')).toBe(users);
      expect((await app.signIn(sixth)).status).toBe(401);
      // Another address is not held back.
      expect((await app.signUp(signUpBody(sixth), from(freshIpv4()))).status).toBe(200);
    });

    it('counts sign-ups made at the same moment: of 9 at once from one address, 5 make an account', async () => {
      const address = freshIpv4();
      const users = await app.count('user');
      const answers = await Promise.all(Array.from({ length: 9 }, (_, i) => app.signUp(signUpBody(freshEmail(`burst-${i}`)), from(address))));
      const statuses = answers.map((response) => response.status);
      expect(statuses.filter((status) => status === 200)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(4);
      expect(await app.count('user')).toBe(users + 5);
    });

    it.each([
      ['no address', {}],
      ['two addresses', { 'x-forwarded-for': '203.0.113.7, 198.51.100.1' }],
      ['something that is no address', { 'x-forwarded-for': 'not-an-address' }],
    ])('refuses a sign-up and a reset request that come with %s, and does nothing for them', async (_name, headers) => {
      const account = await app.newAccount();
      const users = await app.count('user');
      const signUp = await app.post('/api/auth/sign-up/email', signUpBody(freshEmail('unplaced')), undefined, headers);
      expect(signUp.status).toBe(400);
      expect(await signUp.json()).toMatchObject({ code: 'CLIENT_ADDRESS_MISSING' });
      const reset = await app.post('/api/auth/request-password-reset', { email: account.email }, undefined, headers);
      expect(reset.status).toBe(400);
      expect(await reset.json()).toMatchObject({ code: 'CLIENT_ADDRESS_MISSING' });
      expect(await app.count('user')).toBe(users);
      expect(await app.sql`select count(*)::int as n from verification where value = ${account.userId}`).toEqual([{ n: 0 }]);
    });

    it('refuses the 6th reset request from one address within the hour, whichever accounts it asked for', async () => {
      const address = freshIpv4();
      const untouched = await app.newAccount();
      for (let i = 0; i < 5; i += 1) expect((await app.askReset(freshEmail(`asked-${i}`), address)).status, `request ${i + 1}`).toBe(200);
      await expectLimited(await app.askReset(freshEmail('asked-6'), address));
      await expectLimited(await app.askReset(untouched.email, address));
      expect(await app.sql`select count(*)::int as n from verification where value = ${untouched.userId}`).toEqual([{ n: 0 }]);
      // From another address the account is still mailed its link.
      expect((await app.askReset(untouched.email, freshIpv4())).status).toBe(200);
      expect(await app.sql`select count(*)::int as n from verification where value = ${untouched.userId}`).toEqual([{ n: 1 }]);
    });

    it.each([
      ['a form', 'application/x-www-form-urlencoded', (email: string) => `email=${encodeURIComponent(email)}`],
      ['a body that is JSON and a form at once', 'application/x-www-form-urlencoded', (email: string) => JSON.stringify({ email: 'decoy@example.test', z: `&email=${encodeURIComponent(email)}&y=` })],
      ['JSON sent as plain text', 'text/plain', (email: string) => JSON.stringify({ email })],
      ['an address that is no text', 'application/json', (email: string) => JSON.stringify({ email: [email] })],
      ['no body', 'application/json', () => ''],
    ])('refuses a reset request sent as %s before the library: the limit could not have counted it', async (_name, contentType, bodyOf) => {
      const account = await app.newAccount();
      const response = await fetch(`${app.server.url}/api/auth/request-password-reset`, {
        method: 'POST',
        headers: { origin: app.webOrigin, 'x-forwarded-for': freshAddress(), 'content-type': contentType },
        body: bodyOf(account.email),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
      expect(await app.sql`select count(*)::int as n from verification where value = ${account.userId}`).toEqual([{ n: 0 }]);
    });

    it.each([
      ['a form', 'application/x-www-form-urlencoded'],
      ['plain text', 'text/plain'],
    ])('refuses a sign-up sent as %s, and gives its token back', async (_name, contentType) => {
      const address = freshIpv4();
      const users = await app.count('user');
      for (let i = 0; i < 7; i += 1) {
        const response = await fetch(`${app.server.url}/api/auth/sign-up/email`, {
          method: 'POST',
          headers: { origin: app.webOrigin, 'x-forwarded-for': address, 'content-type': contentType },
          body: JSON.stringify(signUpBody(freshEmail('typed'))),
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
      }
      expect(await app.count('user')).toBe(users);
      expect((await app.signUp(signUpBody(freshEmail('typed')), from(address))).status).toBe(200);
    });

    it.skipIf(skipMailTests)('mails an account three reset links an hour; a 4th request gets the same answer after the same wait, and nothing is mailed or ended', async () => {
      const account = await app.newAccount();
      const first = await seen(await app.askReset(account.email));
      expect(first.status).toBe(200);
      // Another spelling of the address is the same account.
      expect(await seen(await app.askReset(account.email.toUpperCase()))).toEqual(first);
      expect(await seen(await app.askReset(account.email))).toEqual(first);
      // The sign-up's mail and three reset mails.
      const newest = await app.resetToken(account.email, 4);

      const started = performance.now();
      const fourth = await seen(await app.askReset(account.email));
      expect(performance.now() - started).toBeGreaterThan(380);
      expect(fourth).toEqual(first);
      expect(await seen(await app.askReset(account.email.toUpperCase()))).toEqual(first);
      // An address without an account is limited the same way and answered the same.
      const nobody = freshEmail('nobody');
      for (let i = 0; i < 5; i += 1) expect(await seen(await app.askReset(nobody))).toEqual(first);

      // Another account was asked for last: by the time its mail is there, a 5th to the first would be too.
      const other = await app.newAccount();
      expect((await app.askReset(other.email)).status).toBe(200);
      await waitForMails(other.email, 2);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await mailsTo(account.email)).toHaveLength(4);
      expect(await mailsTo(nobody)).toEqual([]);
      // The requests past the limit ended nothing: the newest link that was mailed still works.
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      expect((await app.post('/api/auth/reset-password', { token: newest, newPassword })).status).toBe(200);
      expect((await app.signIn(account.email, newPassword)).status).toBe(200);
    });

    it('wrote no address, client address or password to its output', () => {
      const output = app.output();
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      for (const part of ['@example.test', '@EXAMPLE.TEST', '198.18.', '198.19.']) expect(output).not.toContain(part);
    });
  });

  describe.skipIf(skipAccountsTests)(`an account's own routes when Redis goes away on ${runtime} (review of PR #38, round 2, finding 2)`, () => {
    let app: AccountsServer;
    let redis: { url: string; close(): Promise<void> };

    beforeAll(async () => {
      // The server reaches Redis through a relay in this process, which the test can close.
      redis = await relayTo(process.env['REDIS_URL'] ?? '');
      app = await startAccountsServer(runtime, { REDIS_URL: redis.url });
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
      await redis?.close();
    }, 30_000);

    it('refuses an email change, a password change and a resend it cannot count: 503, and nothing changes', async () => {
      // Made while Redis answers.
      const account = await app.newAccount();
      const newPassword = 'another made-up passphrase';
      app.secrets.push(newPassword);
      const wanted = freshEmail('wanted');
      const state = async () => ({
        user: await app.sql`select email, email_verified from "user" where id = ${account.userId}`,
        password: await app.sql`select password from account where user_id = ${account.userId}`,
        links: await app.sql`select identifier, value from verification order by identifier`,
        sessions: await app.sql`select id from session where user_id = ${account.userId} order by id`,
      });
      const before = await state();
      expect(before.links.length).toBe(2);

      await redis.close();
      const routes: Array<[string, unknown]> = [
        ['/api/auth/change-email', { newEmail: wanted, currentPassword: PASSWORD }],
        ['/api/auth/change-email', { newEmail: wanted, currentPassword: WRONG }],
        ['/api/auth/change-password', { currentPassword: PASSWORD, newPassword }],
        ['/api/auth/change-password', { currentPassword: WRONG, newPassword }],
        ['/api/auth/send-verification-email', {}],
      ];
      for (const [path, body] of routes) {
        const started = Date.now();
        const response = await app.post(path, body, account.cookie);
        expect(Date.now() - started, path).toBeLessThan(4000);
        expect(response.status, path).toBe(503);
        const answer = (await response.json()) as Record<string, unknown>;
        expect(Object.keys(answer).sort(), path).toEqual(['code', 'message']);
        expect(answer['code'], path).toBe('UNAVAILABLE');
        expect(response.headers.getSetCookie(), path).toEqual([]);
      }
      // The same address, the same password hash, the same link, the same session, which still works.
      expect(await state()).toEqual(before);
      expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);
      if (!skipMailTests) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await mailsTo(wanted)).toEqual([]);
        expect(await mailsTo(account.email)).toHaveLength(1);
      }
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

    it('refuses a sign-up and a reset request it cannot count, and creates and mails nothing', async () => {
      for (const send of [() => app.signUp(signUpBody(freshEmail('uncounted'), { handle: freshHandle() })), () => app.askReset(freshEmail('uncounted'))]) {
        const started = Date.now();
        const response = await send();
        expect(Date.now() - started).toBeLessThan(4000);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ code: 'UNAVAILABLE' });
      }
      expect(await app.count('user')).toBe(0);
      expect(await app.sql`select count(*)::int as n from verification`).toEqual([{ n: 0 }]);
    });

    it('refuses a sign-in it cannot count: 503 UNAVAILABLE, quickly, and no session', async () => {
      // No account can be made while the limiter is away; the answer does not depend on one.
      const email = freshEmail('uncounted');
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
