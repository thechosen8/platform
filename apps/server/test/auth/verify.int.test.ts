import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshEmail, mailsTo, selectedRuntimes, signUpBody, skipMailTests, startAccountsServer, VERIFY_LINK, waitForMails, type AccountsServer } from '../helpers/accounts-server.ts';

// T029: the verification mail and its link, through the real server and a real mail server
// (Mailpit). The link verifies once, for 24 hours, and a newer one ends it (spec FR-008). The mail
// is read back over Mailpit's API; every address is made up.

// Each test makes several requests that hash a password or wait out an answer floor.
vi.setConfig({ testTimeout: 30_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipMailTests)(`verifying an address on ${runtime} (T029)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const verify = (token: unknown, cookie?: string) => app.post('/api/auth/verify-email', { token }, cookie);
    const verified = async (email: string) => (await app.sql<Array<{ email_verified: boolean }>>`select email_verified from "user" where email = ${email}`)[0]?.email_verified;
    const linkExpiries = (userId: string) =>
      app.sql<Array<{ hours: number }>>`
        select extract(epoch from expires_at - now()) / 3600 as hours from verification
        where identifier = ${`c8-email-link-of:${userId}`}`;

    async function expectInvalid(response: Response): Promise<void> {
      expect(response.status).toBe(400);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('INVALID_TOKEN');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }

    it('mails one link on sign-up, which verifies once and is refused when used again', async () => {
      const email = freshEmail('verify');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const [mail, ...more] = await waitForMails(email);
      expect(more).toEqual([]);
      expect(mail?.subject).toMatch(/confirm|verify/i);
      // The link opens the web page, which asks before it uses the token (a mail scanner must not).
      expect(mail?.text).toContain(`${app.webOrigin}/verify/`);
      expect(mail?.html).toContain(`${app.webOrigin}/verify/`);
      const token = await app.verifyToken(email);
      expect(await verified(email)).toBe(false);

      const first = await verify(token);
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ status: true, kind: 'verify' });
      expect(first.headers.get('cache-control')).toBe('no-store');
      expect(first.headers.getSetCookie()).toEqual([]);
      expect(await verified(email)).toBe(true);

      await expectInvalid(await verify(token));
      expect(await verified(email)).toBe(true);
      const me = await app.request('/api/me', { headers: { cookie: app.sessionOf(await app.signIn(email)).cookie } });
      expect(await me.json()).toMatchObject({ emailVerified: true });
    });

    it('keeps the token out of the database: what is stored is its hash', async () => {
      const email = freshEmail('stored');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const token = await app.verifyToken(email);
      const rows = await app.sql<Array<{ identifier: string; value: string }>>`select identifier, value from verification`;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(`${row.identifier} ${row.value}`).not.toContain(token);
    });

    it('refuses a link that is 24 hours old', async () => {
      const email = freshEmail('old');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const token = await app.verifyToken(email);
      const [user] = await app.sql<Array<{ id: string }>>`select id from "user" where email = ${email}`;
      const [expiry] = await linkExpiries(user?.id ?? '');
      expect(Number(expiry?.hours)).toBeGreaterThan(23.9);
      expect(Number(expiry?.hours)).toBeLessThanOrEqual(24);

      await app.sql`update verification set expires_at = expires_at - interval '24 hours' where identifier like 'c8-email-link%'`;
      await expectInvalid(await verify(token));
      expect(await verified(email)).toBe(false);
    });

    it('refuses an earlier link once a newer one was sent, and a second resend within the minute', async () => {
      const email = freshEmail('resend');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const earlier = await app.verifyToken(email);
      const session = app.sessionOf(await app.signIn(email));

      const resend = await app.post('/api/auth/send-verification-email', {}, session.cookie);
      expect(resend.status).toBe(200);
      expect(await resend.json()).toEqual({ status: true });
      const newer = await app.verifyToken(email, 2);
      expect(newer).not.toBe(earlier);

      const again = await app.post('/api/auth/send-verification-email', {}, session.cookie);
      expect(again.status).toBe(429);
      expect(await again.json()).toMatchObject({ code: 'RATE_LIMITED' });
      const retryAfter = Number(again.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
      // The same limit from another device of the same account: it counts per account.
      const elsewhere = app.sessionOf(await app.signIn(email));
      expect((await app.post('/api/auth/send-verification-email', {}, elsewhere.cookie)).status).toBe(429);

      await expectInvalid(await verify(earlier));
      expect(await verified(email)).toBe(false);
      expect((await verify(newer)).status).toBe(200);
      expect(await verified(email)).toBe(true);
      // The refused resends sent nothing.
      expect(await mailsTo(email)).toHaveLength(2);

      const done = await app.post('/api/auth/send-verification-email', {}, session.cookie);
      expect(done.status).toBe(400);
      expect(await done.json()).toMatchObject({ code: 'EMAIL_ALREADY_VERIFIED' });
    });

    it('does nothing for a link opened in another account\'s session, and leaves the link for its owner', async () => {
      const email = freshEmail('owner');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const token = await app.verifyToken(email);
      const other = await app.newAccount();
      const guest = await app.newGuest();

      await expectInvalid(await verify(token, other.cookie));
      await expectInvalid(await verify(token, guest.cookie));
      expect(await verified(email)).toBe(false);
      expect(await verified(other.email)).toBe(false);

      expect((await verify(token)).status).toBe(200);
      expect(await verified(email)).toBe(true);
      expect(await verified(other.email)).toBe(false);
    });

    it.each([['nothing', undefined], ['a number', 12], ['an empty text', ''], ['a made-up token', 'A'.repeat(43)], ['a list', ['a']], ['a long text', 'A'.repeat(5000)]])(
      'refuses %s as a token',
      async (_name, token) => {
        await expectInvalid(await verify(token));
      },
    );

    it('is not used by opening an address: the library\'s own link route is closed', async () => {
      const email = freshEmail('scanner');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const token = await app.verifyToken(email);
      const opened = await app.request(`/api/auth/verify-email?token=${token}`);
      expect(opened.status).toBe(404);
      expect(await verified(email)).toBe(false);
    });

    it('resends only for a signed-in account, and never from another origin', async () => {
      const signedOut = await app.post('/api/auth/send-verification-email', {});
      expect(signedOut.status).toBe(401);
      expect(await signedOut.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

      const guest = await app.newGuest();
      const asGuest = await app.post('/api/auth/send-verification-email', {}, guest.cookie);
      expect(asGuest.status).toBe(403);
      expect(await asGuest.json()).toMatchObject({ code: 'GUEST_USE_UPGRADE' });

      const account = await app.newAccount();
      await waitForMails(account.email);
      for (const path of ['/api/auth/send-verification-email', '/api/auth/verify-email']) {
        const crossOrigin = await app.post(path, { token: 'A'.repeat(43) }, account.cookie, { origin: 'https://elsewhere.example.test' });
        expect(crossOrigin.status, path).toBe(403);
      }
      expect(await mailsTo(account.email)).toHaveLength(1);
    });

    it('wrote no address and no link to its output', async () => {
      const output = app.output();
      expect(app.secrets.length).toBeGreaterThan(4);
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      expect(output).not.toContain('@example.test');
      expect(output).not.toMatch(VERIFY_LINK);
    });
  });
}
