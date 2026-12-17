import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshEmail, freshHandle, PASSWORD, selectedRuntimes, signUpBody, skipAccountsTests, startAccountsServer, TERMS, type AccountsServer } from '../helpers/accounts-server.ts';

// T028: sign-up with email and password through the real server process (spec FR-006, FR-007,
// FR-030). The platform's side, with the cases one process cannot show (two sign-ups at the same
// moment, held handles), is packages/platform/test/auth/signup.int.test.ts. Every value is made up.

const MIN_AGE = '18';

// Each test makes several requests that hash a password or wait out an answer floor.
vi.setConfig({ testTimeout: 30_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`sign-up on ${runtime} (T028)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime, { MIN_ACCOUNT_AGE: MIN_AGE });
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const created = async () => ({ users: await app.count('user'), profiles: await app.count('profiles'), sessions: await app.count('session') });

    async function expectRefused(response: Response, status: number, code: string): Promise<Record<string, unknown>> {
      expect(response.status).toBe(status);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe(code);
      expect(response.headers.getSetCookie()).toEqual([]);
      return body;
    }

    it('creates the account and its profile, with what was accepted and when, and signs nobody in', async () => {
      const email = freshEmail('signup');
      const handle = freshHandle();
      const before = await created();
      const response = await app.signUp(signUpBody(email, { handle }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: true });
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get('set-auth-token')).toBeNull();
      expect(await created()).toEqual({ users: before.users + 1, profiles: before.profiles + 1, sessions: before.sessions });

      const [row] = await app.sql<Array<Record<string, unknown>>>`
        select u.name, u.image, u.email_verified, u.is_anonymous, p.handle, p.is_guest, p.avatar_seed = u.id as seeded,
               p.terms_version, p.privacy_version,
               abs(extract(epoch from now() - p.terms_accepted_at)) < 60 as terms_now,
               abs(extract(epoch from now() - p.age_confirmed_at)) < 60 as age_now
        from "user" u join profiles p on p.user_id = u.id where u.email = ${email}`;
      expect(row).toEqual({
        name: '',
        image: null,
        email_verified: false,
        is_anonymous: false,
        handle,
        is_guest: false,
        seeded: true,
        terms_version: TERMS.termsVersion,
        privacy_version: TERMS.privacyVersion,
        terms_now: true,
        age_now: true,
      });

      const signIn = await app.signIn(email);
      expect(signIn.status).toBe(200);
      const me = await app.request('/api/me', { headers: { cookie: app.sessionOf(signIn).cookie } });
      expect(await me.json()).toMatchObject({ handle, isGuest: false, emailVerified: false });
    });

    it('tells the form what to ask for', async () => {
      const response = await app.request('/api/auth/sign-up/requirements');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ minAge: Number(MIN_AGE), ...TERMS });
    });

    it.each([
      ['no age confirmation', { ageConfirmed: undefined }, 422, 'AGE_NOT_CONFIRMED'],
      ['an age confirmation that is not a yes or a no', { ageConfirmed: 'yes' }, 400, 'BAD_REQUEST'],
      ['a refused age confirmation', { ageConfirmed: false }, 422, 'AGE_NOT_CONFIRMED'],
      ['no terms version', { termsVersion: undefined }, 400, 'BAD_REQUEST'],
      ['an empty terms version', { termsVersion: '' }, 422, 'TERMS_NOT_ACCEPTED'],
      ['an older terms version', { termsVersion: 'draft-0' }, 422, 'TERMS_NOT_ACCEPTED'],
      ['no privacy version', { privacyVersion: undefined }, 400, 'BAD_REQUEST'],
      ['another privacy version', { privacyVersion: 'draft-2' }, 422, 'TERMS_NOT_ACCEPTED'],
      ['a password of 7 characters', { password: 'a'.repeat(7) }, 400, 'PASSWORD_TOO_SHORT'],
      ['a password of 129 characters', { password: 'a'.repeat(129) }, 400, 'PASSWORD_TOO_LONG'],
      ['no handle', { handle: undefined }, 400, 'BAD_REQUEST'],
      ['an empty handle', { handle: '' }, 422, 'HANDLE_INVALID'],
      ['a handle with a space', { handle: 'two words' }, 422, 'HANDLE_INVALID'],
      ['an address at the placeholder domain', { email: 'deleted-abc@placeholder.invalid' }, 400, 'INVALID_EMAIL'],
      ['no address', { email: undefined }, 400, 'BAD_REQUEST'],
      ['something that is no address', { email: 'not an address' }, 400, 'INVALID_EMAIL'],
    ])('refuses %s, and creates nothing', async (_name, overrides, status, code) => {
      const before = await created();
      const email = freshEmail('refused');
      const body = await expectRefused(await app.signUp(signUpBody(email, overrides)), status, code);
      expect(await created()).toEqual(before);
      if (code === 'AGE_NOT_CONFIRMED') expect(String(body['message'])).toContain(MIN_AGE);
      expect(JSON.stringify(body)).not.toContain(email);
    });

    it('takes passwords of exactly 8 and exactly 128 characters, and they sign in', async () => {
      for (const length of [8, 128]) {
        const email = freshEmail(`length-${length}`);
        const password = 'k'.repeat(length);
        app.secrets.push(password);
        expect((await app.signUp(signUpBody(email, { password }))).status, `${length} characters`).toBe(200);
        expect((await app.signIn(email, password)).status, `${length} characters`).toBe(200);
      }
    });

    it('refuses a handle that is taken, in any letter case', async () => {
      const handle = freshHandle();
      expect((await app.signUp(signUpBody(freshEmail('first'), { handle }))).status).toBe(200);
      const before = await created();
      await expectRefused(await app.signUp(signUpBody(freshEmail('second'), { handle: handle.toUpperCase() })), 409, 'HANDLE_TAKEN');
      expect(await created()).toEqual(before);
    });

    it('ignores a name, a picture and a role sent with the sign-up', async () => {
      const email = freshEmail('extras');
      const response = await app.signUp(signUpBody(email, { name: 'Chosen Name', image: 'https://example.test/a.png', isAnonymous: true, emailVerified: true, role: 'admin' }));
      expect(response.status).toBe(200);
      expect(await app.sql`select name, image, is_anonymous, email_verified from "user" where email = ${email}`).toEqual([
        { name: '', image: null, is_anonymous: false, email_verified: false },
      ]);
    });

    it('is refused from another origin, and from a guest session (saving a guest\'s progress is its own route)', async () => {
      const before = await created();
      const crossOrigin = await app.request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { origin: 'https://elsewhere.example.test', 'x-forwarded-for': '203.0.113.20' },
        body: signUpBody(freshEmail('cross')),
      });
      expect(crossOrigin.status).toBe(403);
      expect(await created()).toEqual(before);

      const guest = await app.newGuest();
      const afterGuest = await created();
      await expectRefused(await app.post('/api/auth/sign-up/email', signUpBody(freshEmail('guest')), guest.cookie), 403, 'GUEST_USE_UPGRADE');
      expect(await created()).toEqual(afterGuest);
    });

    it('wrote no address, password or handle to its output', () => {
      const output = app.output();
      for (const secret of app.secrets) expect(output).not.toContain(secret);
      expect(output).not.toContain('@example.test');
      expect(output).not.toContain(PASSWORD);
    });
  });
}
