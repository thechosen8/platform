import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshEmail, PASSWORD, RESET_LINK, selectedRuntimes, signUpBody, skipMailTests, startAccountsServer, waitForMails, type AccountsServer } from '../helpers/accounts-server.ts';

// T030: a password reset through the real server and a real mail server (Mailpit). The link works
// once within an hour, and a successful reset ends every session of the account (spec FR-009).
// Every value is made up.

const NEW_PASSWORD = 'another made-up passphrase';

// Each test makes several requests that hash a password or wait out an answer floor.
vi.setConfig({ testTimeout: 30_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipMailTests)(`resetting a password on ${runtime} (T030)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      app.secrets.push(NEW_PASSWORD);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const ask = (email: string) => app.askReset(email);
    const reset = (token: string, newPassword: string = NEW_PASSWORD) => app.post('/api/auth/reset-password', { token, newPassword });
    const me = (cookie: string) => app.request('/api/me', { headers: { cookie } });

    async function expectInvalid(response: Response): Promise<void> {
      expect(response.status).toBe(400);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('INVALID_TOKEN');
    }

    it('mails a link that sets a new password once, and ends every session of the account', async () => {
      const account = await app.newAccount();
      const second = app.sessionOf(await app.signIn(account.email));
      const bystander = await app.newAccount();
      expect((await me(account.cookie)).status).toBe(200);
      expect((await me(second.cookie)).status).toBe(200);

      const asked = await ask(account.email);
      expect(asked.status).toBe(200);
      expect(asked.headers.getSetCookie()).toEqual([]);
      // Two mails by now: the verification mail of the sign-up, and this one.
      const [mail] = await waitForMails(account.email, 2);
      expect(mail?.subject).toMatch(/password/i);
      expect(mail?.text).toContain(`${app.webOrigin}/reset/`);
      const token = await app.resetToken(account.email, 2);

      const done = await reset(token);
      expect(done.status).toBe(200);
      expect(done.headers.getSetCookie()).toEqual([]);
      expect((await me(account.cookie)).status).toBe(401);
      expect((await me(second.cookie)).status).toBe(401);
      expect((await me(bystander.cookie)).status).toBe(200);
      expect(await app.sql`select count(*)::int as n from session where user_id = ${account.userId}`).toEqual([{ n: 0 }]);

      expect((await app.signIn(account.email, PASSWORD)).status).toBe(401);
      expect((await app.signIn(account.email, NEW_PASSWORD)).status).toBe(200);
      expect((await app.signIn(bystander.email, PASSWORD)).status).toBe(200);

      // Once: the same link again changes nothing.
      const third = 'a third made-up passphrase';
      app.secrets.push(third);
      await expectInvalid(await reset(token, third));
      expect((await app.signIn(account.email, third)).status).toBe(401);
      expect((await app.signIn(account.email, NEW_PASSWORD)).status).toBe(200);
    });

    it('refuses a link that is older than an hour', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      const expiries = await app.sql<Array<{ minutes: number }>>`
        select extract(epoch from expires_at - now()) / 60 as minutes from verification where identifier not like 'c8-email-link%'`;
      expect(expiries.length).toBeGreaterThan(0);
      for (const row of expiries) {
        expect(Number(row.minutes)).toBeGreaterThan(55);
        expect(Number(row.minutes)).toBeLessThanOrEqual(60);
      }

      await app.sql`update verification set expires_at = expires_at - interval '1 hour' where identifier not like 'c8-email-link%'`;
      await expectInvalid(await reset(token));
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
      expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);
    });

    it('keeps the token out of the database: what is stored is its hash', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      const rows = await app.sql<Array<{ identifier: string; value: string }>>`select identifier, value from verification`;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(`${row.identifier} ${row.value}`).not.toContain(token);
    });

    it('holds the new password to the same lengths, and leaves the link usable after a refused one', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      for (const length of [7, 129]) {
        const response = await reset(token, 'p'.repeat(length));
        expect(response.status, `${length} characters`).toBe(400);
        expect(String(((await response.json()) as { code: string }).code)).toMatch(/^PASSWORD_TOO_(SHORT|LONG)$/);
      }
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
      expect((await reset(token)).status).toBe(200);
    });

    it('gives an address that never verified a working password too, and sends nothing to an address without an account', async () => {
      const unknown = freshEmail('nobody');
      expect((await ask(unknown)).status).toBe(200);
      const email = freshEmail('unverified');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      expect((await ask(email)).status).toBe(200);
      const token = await app.resetToken(email, 2);
      expect((await reset(token)).status).toBe(200);
      expect((await app.signIn(email, NEW_PASSWORD)).status).toBe(200);
      // The unknown address was asked for first: its mail would be there by now.
      expect(await waitForMails(unknown, 0)).toEqual([]);
    });

    it('is refused from another origin, and a made-up token resets nothing', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      const crossOrigin = await app.post('/api/auth/reset-password', { token, newPassword: NEW_PASSWORD }, undefined, { origin: 'https://elsewhere.example.test' });
      expect(crossOrigin.status).toBe(403);
      const crossAsk = await app.post('/api/auth/request-password-reset', { email: account.email }, undefined, { origin: 'https://elsewhere.example.test' });
      expect(crossAsk.status).toBe(403);
      await expectInvalid(await reset('madeUpTokenThatNobodyWasSent0'));
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
    });

    it('a newer request ends the older link: only the newest works (FR-009)', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const older = await app.resetToken(account.email, 2);
      expect((await ask(account.email)).status).toBe(200);
      const newer = await app.resetToken(account.email, 3);
      expect(newer).not.toBe(older);
      await expectInvalid(await reset(older));
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
      expect((await reset(newer)).status).toBe(200);
      expect((await app.signIn(account.email, NEW_PASSWORD)).status).toBe(200);
    });

    it('a link mailed to the old address ends when the account\'s address changes', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      const newEmail = freshEmail('moved');
      expect((await app.post('/api/auth/change-email', { newEmail, currentPassword: PASSWORD }, account.cookie)).status).toBe(200);
      const link = await app.verifyToken(newEmail);
      // Asking for the change ends nothing; carrying it out does.
      expect(await app.sql`select count(*)::int as n from verification where value = ${account.userId}`).toEqual([{ n: 1 }]);
      expect((await app.post('/api/auth/verify-email', { token: link }, account.cookie)).status).toBe(200);
      expect(await app.sql`select count(*)::int as n from verification where value = ${account.userId}`).toEqual([{ n: 0 }]);
      await expectInvalid(await reset(token));
      expect((await app.signIn(newEmail, PASSWORD)).status).toBe(200);
      expect((await app.signIn(newEmail, NEW_PASSWORD)).status).toBe(401);
    });

    it('ends a change of address that was pending: whoever resets the password has the account back', async () => {
      const account = await app.newAccount();
      const wanted = freshEmail('stolen');
      expect((await app.post('/api/auth/change-email', { newEmail: wanted, currentPassword: PASSWORD }, account.cookie)).status).toBe(200);
      const link = await app.verifyToken(wanted);
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 3);
      expect((await reset(token)).status).toBe(200);
      const used = await app.post('/api/auth/verify-email', { token: link });
      expect(used.status).toBe(400);
      expect(await used.json()).toMatchObject({ code: 'INVALID_TOKEN' });
      expect(await app.sql`select email from "user" where id = ${account.userId}`).toEqual([{ email: account.email }]);
      expect((await app.signIn(wanted, NEW_PASSWORD)).status).toBe(401);
    });

    it('takes the token from the body only, and the library\'s redirect that would put it into an address is closed', async () => {
      const account = await app.newAccount();
      expect((await ask(account.email)).status).toBe(200);
      const token = await app.resetToken(account.email, 2);
      const inQuery = await app.post(`/api/auth/reset-password?token=${token}`, { newPassword: NEW_PASSWORD });
      expect(inQuery.status).toBe(400);
      for (const path of [`/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(`${app.webOrigin}/reset`)}`, `/api/auth/reset-password/${token}`]) {
        const redirect = await app.request(path, { headers: { origin: app.webOrigin } });
        expect(redirect.status, 'the redirect route').toBe(404);
        expect(redirect.headers.get('location')).toBeNull();
        expect(await redirect.json()).toMatchObject({ code: 'NOT_FOUND' });
      }
      const asForm = await fetch(`${app.server.url}/api/auth/reset-password`, {
        method: 'POST',
        headers: { origin: app.webOrigin, 'content-type': 'application/x-www-form-urlencoded' },
        body: `token=${token}&newPassword=${encodeURIComponent(NEW_PASSWORD)}`,
      });
      expect(asForm.status).toBe(400);
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
      expect((await reset(token)).status).toBe(200);
    });

    it('wrote no address, password or link to its output', () => {
      const output = app.output();
      expect(app.secrets.length).toBeGreaterThan(4);
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      expect(output).not.toContain('@example.test');
      expect(output).not.toMatch(RESET_LINK);
    });
  });
}
