import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshEmail, mailsTo, PASSWORD, selectedRuntimes, skipMailTests, startAccountsServer, waitForMails, type AccountsServer } from '../helpers/accounts-server.ts';

// T032: changing the address of an account, through the real server and a real mail server
// (Mailpit). The new address gets a link, the old one a notice, and the address changes only when
// the link is used (spec FR-008 and its edge case). Every address is made up.

// Each test makes several requests that hash a password or wait out an answer floor.
vi.setConfig({ testTimeout: 30_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipMailTests)(`changing the address on ${runtime} (T032)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      app.secrets.push('not the made-up password', 'another made-up passphrase');
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const change = (newEmail: unknown, cookie?: string, headers?: Record<string, string>, currentPassword: unknown = PASSWORD) =>
      app.post('/api/auth/change-email', { newEmail, currentPassword }, cookie, headers);
    const pendingLinks = async (userId: string) =>
      (await app.sql<Array<{ n: number }>>`select count(*)::int as n from verification where identifier = ${`c8-email-link-of:${userId}`}`)[0]?.n;
    const verify = (token: string, cookie?: string) => app.post('/api/auth/verify-email', { token }, cookie);
    const ownAccount = async (cookie: string) => (await (await app.request('/api/me/account', { headers: { cookie } })).json()) as { email: string | null; emailVerified: boolean };
    const stored = async (userId: string) => (await app.sql<Array<{ email: string; email_verified: boolean }>>`select email, email_verified from "user" where id = ${userId}`)[0];

    async function expectRefused(response: Response, status: number, code: string): Promise<void> {
      expect(response.status).toBe(status);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe(code);
    }

    it('mails a link to the new address and a notice to the old one, and changes the address only when the link is used', async () => {
      const account = await app.newAccount();
      const newEmail = freshEmail('moved');
      const asked = await change(newEmail, account.cookie);
      expect(asked.status).toBe(200);
      expect(await asked.json()).toEqual({ status: true });
      expect(asked.headers.get('cache-control')).toBe('no-store');

      const [link, ...moreLinks] = await waitForMails(newEmail);
      expect(moreLinks).toEqual([]);
      expect(link?.text).toContain(`${app.webOrigin}/verify/`);
      // The old address: the verification mail of the sign-up, then the notice, which names the new address and carries no link.
      const [notice] = await waitForMails(account.email, 2);
      expect(notice?.text).toContain(newEmail);
      expect(notice?.text).not.toContain('/verify/');
      expect(notice?.html).not.toContain('/verify/');

      // Nothing changed yet.
      expect(await stored(account.userId)).toEqual({ email: account.email, email_verified: false });
      expect(await ownAccount(account.cookie)).toEqual({ email: account.email, emailVerified: false });
      expect((await app.signIn(newEmail)).status).toBe(401);

      const token = await app.verifyToken(newEmail);
      const used = await verify(token, account.cookie);
      expect(used.status).toBe(200);
      expect(await used.json()).toEqual({ status: true, kind: 'change' });
      // The link proved the new address, so it is verified with the change.
      expect(await stored(account.userId)).toEqual({ email: newEmail, email_verified: true });
      expect(await ownAccount(account.cookie)).toEqual({ email: newEmail, emailVerified: true });
      expect((await app.signIn(newEmail)).status).toBe(200);
      expect((await app.signIn(account.email)).status).toBe(401);

      expect((await verify(token, account.cookie)).status).toBe(400);
      expect(await stored(account.userId)).toEqual({ email: newEmail, email_verified: true });
    });

    it('stores the new address in lower case, as sign-up does', async () => {
      const account = await app.newAccount();
      const newEmail = freshEmail('cased');
      expect((await change(newEmail.replace('cased', 'CaSeD'), account.cookie)).status).toBe(200);
      const token = await app.verifyToken(newEmail);
      expect((await verify(token)).status).toBe(200);
      expect((await stored(account.userId))?.email).toBe(newEmail);
    });

    it('answers the same for an address another account has, mails that address nothing, and changes nothing', async () => {
      const account = await app.newAccount();
      const taken = await app.newAccount();
      await waitForMails(taken.email);
      const free = freshEmail('free');

      const forTaken = await change(taken.email, account.cookie);
      expect(forTaken.status).toBe(200);
      expect(await forTaken.json()).toEqual({ status: true });
      // The notice still goes to the asker's own address.
      await waitForMails(account.email, 2);

      const other = await app.newAccount();
      const forFree = await change(free, other.cookie);
      expect(forFree.status).toBe(forTaken.status);
      expect(await forFree.json()).toEqual({ status: true });
      expect(forFree.headers.get('content-type')).toBe(forTaken.headers.get('content-type'));
      expect(forFree.headers.getSetCookie()).toEqual(forTaken.headers.getSetCookie());
      // The free address has its link by now; the taken one got nothing since its own sign-up mail.
      await waitForMails(free);
      expect(await mailsTo(taken.email)).toHaveLength(1);
      expect(await stored(account.userId)).toEqual({ email: account.email, email_verified: false });
      expect(await stored(taken.userId)).toEqual({ email: taken.email, email_verified: false });
    });

    it('does not change the address when it was taken between the request and the link', async () => {
      const account = await app.newAccount();
      const wanted = freshEmail('raced');
      expect((await change(wanted, account.cookie)).status).toBe(200);
      const token = await app.verifyToken(wanted);
      // Someone else gets the address first (written directly: sign-up would mail the same address).
      const squatter = await app.newAccount();
      await app.sql`update "user" set email = ${wanted} where id = ${squatter.userId}`;
      await expectRefused(await verify(token, account.cookie), 400, 'INVALID_TOKEN');
      expect((await stored(account.userId))?.email).toBe(account.email);
      expect((await stored(squatter.userId))?.email).toBe(wanted);
    });

    it('refuses a second change within the minute, sends nothing for it, and the first link still works', async () => {
      const account = await app.newAccount();
      const first = freshEmail('first');
      const second = freshEmail('second');
      expect((await change(first, account.cookie)).status).toBe(200);
      const earlier = await app.verifyToken(first);
      // One verification mail a minute per account, whichever route asks for it.
      await expectRefused(await change(second, account.cookie), 429, 'RATE_LIMITED');
      expect(await mailsTo(second)).toEqual([]);
      expect((await stored(account.userId))?.email).toBe(account.email);
      expect((await verify(earlier)).status).toBe(200);
      expect((await stored(account.userId))?.email).toBe(first);
    });

    it('lets nobody but the account use the link: another session makes it do nothing', async () => {
      const account = await app.newAccount();
      const other = await app.newAccount();
      const newEmail = freshEmail('mine');
      expect((await change(newEmail, account.cookie)).status).toBe(200);
      const token = await app.verifyToken(newEmail);
      await expectRefused(await verify(token, other.cookie), 400, 'INVALID_TOKEN');
      expect((await stored(account.userId))?.email).toBe(account.email);
      expect((await stored(other.userId))?.email).toBe(other.email);
      expect((await verify(token, account.cookie)).status).toBe(200);
      expect((await stored(account.userId))?.email).toBe(newEmail);
      expect((await stored(other.userId))?.email).toBe(other.email);
    });

    it('refuses what cannot be an account\'s address, and sends nothing for it', async () => {
      const account = await app.newAccount();
      await waitForMails(account.email);
      await expectRefused(await change('deleted-abc@placeholder.invalid', account.cookie), 400, 'INVALID_EMAIL');
      await expectRefused(await change('Deleted-ABC@Placeholder.Invalid', account.cookie), 400, 'INVALID_EMAIL');
      await expectRefused(await change('not an address', account.cookie), 400, 'INVALID_EMAIL');
      await expectRefused(await change(12, account.cookie), 400, 'INVALID_EMAIL');
      await expectRefused(await change(undefined, account.cookie), 400, 'INVALID_EMAIL');
      await expectRefused(await change(account.email, account.cookie), 400, 'EMAIL_UNCHANGED');
      await expectRefused(await change(account.email.toUpperCase(), account.cookie), 400, 'EMAIL_UNCHANGED');
      // None of these spent the one mail a minute: a real change still goes through.
      const newEmail = freshEmail('after');
      expect((await change(newEmail, account.cookie)).status).toBe(200);
      await waitForMails(newEmail);
      expect(await mailsTo(account.email)).toHaveLength(2);
      expect(await stored(account.userId)).toEqual({ email: account.email, email_verified: false });
    });

    it('asks for the password again: without it, or with a wrong one, nothing is mailed and nothing is pending (finding 8)', async () => {
      const account = await app.newAccount();
      await waitForMails(account.email);
      const newEmail = freshEmail('wanted');
      for (const password of ['not the made-up password', '', null, 12, 'p'.repeat(129)]) {
        await expectRefused(await change(newEmail, account.cookie, undefined, password), 400, 'INVALID_PASSWORD');
      }
      // Five wrong ones in a minute: the account's bucket is full, as after five wrong sign-ins.
      await expectRefused(await change(newEmail, account.cookie), 429, 'RATE_LIMITED');
      await expectRefused(await app.signIn(account.email, PASSWORD), 429, 'RATE_LIMITED');
      expect(await mailsTo(newEmail)).toEqual([]);
      expect(await mailsTo(account.email)).toHaveLength(1);
      expect(await pendingLinks(account.userId)).toBe(1);
      expect(await stored(account.userId)).toEqual({ email: account.email, email_verified: false });
    });

    it('an account without a password cannot change its address, whatever is sent as the password (round 2, finding 1)', async () => {
      // As an account made with a sign-in provider is: no credential row, or one without a password.
      for (const strip of ['no credential row', 'a credential row without a password'] as const) {
        const account = await app.newAccount();
        await waitForMails(account.email);
        if (strip === 'no credential row') await app.sql`delete from account where user_id = ${account.userId}`;
        else await app.sql`update account set password = null where user_id = ${account.userId}`;
        expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);
        const newEmail = freshEmail('wanted');
        for (const password of [PASSWORD, 'not the made-up password', '', null]) {
          await expectRefused(await change(newEmail, account.cookie, undefined, password), 400, 'INVALID_PASSWORD');
        }
        expect(await mailsTo(newEmail), strip).toEqual([]);
        expect(await mailsTo(account.email), strip).toHaveLength(1);
        expect(await pendingLinks(account.userId), strip).toBe(1);
        expect(await stored(account.userId), strip).toEqual({ email: account.email, email_verified: false });
      }
    });

    it('counts only the wrong passwords: a right one between them is given back', async () => {
      const account = await app.newAccount();
      const wrong = () => change(freshEmail('wanted'), account.cookie, undefined, 'not the made-up password');
      for (let i = 0; i < 4; i += 1) await expectRefused(await wrong(), 400, 'INVALID_PASSWORD');
      expect((await change(freshEmail('wanted'), account.cookie)).status).toBe(200);
      // An address that is none costs no attempt either.
      await expectRefused(await change('not an address', account.cookie, undefined, 'not the made-up password'), 400, 'INVALID_EMAIL');
      await expectRefused(await wrong(), 400, 'INVALID_PASSWORD');
      await expectRefused(await wrong(), 429, 'RATE_LIMITED');
    });

    it('a pending change ends when the other devices are signed out, and when the password is changed (finding 2)', async () => {
      for (const takeBack of ['revoke-other-sessions', 'revoke-sessions', 'change-password'] as const) {
        const account = await app.newAccount();
        const bystander = await app.newAccount();
        const wanted = freshEmail('stolen');
        expect((await change(wanted, account.cookie)).status).toBe(200);
        const token = await app.verifyToken(wanted);
        const others = freshEmail('fine');
        expect((await change(others, bystander.cookie)).status).toBe(200);
        const othersToken = await app.verifyToken(others);

        // A refused one ends nothing.
        expect((await app.post(`/api/auth/${takeBack}`, { currentPassword: 'not the made-up password', newPassword: 'another made-up passphrase' }, account.cookie, { origin: 'https://elsewhere.example.test' })).status).toBe(403);
        if (takeBack === 'change-password') expect((await app.post('/api/auth/change-password', { currentPassword: 'not the made-up password', newPassword: 'another made-up passphrase' }, account.cookie)).status).toBe(400);
        expect(await pendingLinks(account.userId), takeBack).toBe(1);

        const body = takeBack === 'change-password' ? { currentPassword: PASSWORD, newPassword: 'another made-up passphrase' } : {};
        const done = await app.post(`/api/auth/${takeBack}`, body, account.cookie);
        expect(done.status, takeBack).toBe(200);
        expect(await pendingLinks(account.userId), takeBack).toBe(0);
        await expectRefused(await verify(token), 400, 'INVALID_TOKEN');
        expect((await stored(account.userId))?.email, takeBack).toBe(account.email);
        // Somebody else's pending change is theirs.
        expect((await verify(othersToken)).status, takeBack).toBe(200);
        expect((await stored(bystander.userId))?.email).toBe(others);
      }
    });

    it('is for a signed-in account only: not a guest, not a signed-out cookie, not another origin', async () => {
      const newEmail = freshEmail('nobody');
      await expectRefused(await change(newEmail), 401, 'UNAUTHENTICATED');
      const guest = await app.newGuest();
      await expectRefused(await change(newEmail, guest.cookie), 403, 'GUEST_USE_UPGRADE');

      const account = await app.newAccount();
      await expectRefused(await change(newEmail, account.cookie, { origin: 'https://elsewhere.example.test' }), 403, 'ORIGIN_NOT_ALLOWED');
      // A body that does not say it is JSON is not read: no address is found in it.
      const asText = await fetch(`${app.server.url}/api/auth/change-email`, {
        method: 'POST',
        headers: { origin: app.webOrigin, cookie: account.cookie, 'content-type': 'text/plain' },
        body: JSON.stringify({ newEmail, currentPassword: PASSWORD }),
      });
      await expectRefused(asText, 400, 'INVALID_EMAIL');

      expect((await app.post('/api/auth/sign-out', {}, account.cookie)).status).toBe(200);
      await expectRefused(await change(newEmail, account.cookie), 401, 'UNAUTHENTICATED');
      expect(await mailsTo(newEmail)).toEqual([]);
      expect((await app.signIn(account.email, PASSWORD)).status).toBe(200);
    });

    it('wrote no address and no link to its output', () => {
      const output = app.output();
      expect(app.secrets.length).toBeGreaterThan(4);
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      expect(output).not.toContain('@example.test');
    });
  });
}
