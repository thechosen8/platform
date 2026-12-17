import { account, profiles, session, user, verification } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, SIGN_UP_FLOOR_MS, useEmailLink } from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, freshHandle, signUpBody, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T035, T036: an account with email and password is one transaction with its profile, is refused
// before the library when a platform rule fails, and is answered the same whether the address
// was free or taken. Against PostgreSQL, through the wrapped request handler of `createAuth`.
// The server's side of the same story is apps/server/test/auth/signup.int.test.ts.

let seq = 0;
const address = (label: string) => `${label}-${(seq += 1)}-${Date.now()}@example.test`;

describe.skipIf(skipDatabaseTests)('sign-up with email and password (T035, T036)', () => {
  let fixture: AuthFixture;
  /** What the server's limit of one notice an hour per address would answer; asked with the address. */
  let allowNotice: (email: string) => Promise<boolean> = async () => true;
  const noticeAsked: string[] = [];

  beforeAll(async () => {
    fixture = await createAuthFixture({
      allowSignUpNotice: async (email) => {
        noticeAsked.push(email);
        return allowNotice(email);
      },
    });
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  });

  const db = () => fixture.database.db;
  const counts = async () => ({
    users: (await db().select({ id: user.id }).from(user)).length,
    accounts: (await db().select({ id: account.id }).from(account)).length,
    profiles: (await db().select({ id: profiles.userId }).from(profiles)).length,
    sessions: (await db().select({ id: session.id }).from(session)).length,
    links: (await db().select({ id: verification.id }).from(verification)).length,
  });
  const signUp = (body: unknown, browser = new Browser()) => fixture.post(browser, '/sign-up/email', body);

  it('writes the user, the password and the profile, signs nobody in, and mails one verification link', async () => {
    const email = address('new');
    const handle = freshHandle();
    const browser = new Browser();
    const mailsBefore = fixture.mailer.sent.length;
    const before = Date.now();
    const response = await signUp(signUpBody(email, { handle }), browser);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true });
    // No session: the answer must not differ from the one for an address that has an account.
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.get('set-auth-token')).toBeNull();
    expect(browser.header()).toBe('');

    const [created] = await db().select().from(user).where(eq(user.email, email));
    expect(created).toMatchObject({ email, emailVerified: false, name: '', image: null, isAnonymous: false, deletedAt: null });
    const id = created?.id ?? '';
    const [profile] = await db().select().from(profiles).where(eq(profiles.userId, id));
    expect(profile).toMatchObject({ handle, isGuest: false, avatarSeed: id, displayName: null, handleChangedAt: null, termsVersion: 'draft-1', privacyVersion: 'draft-1' });
    for (const at of [profile?.termsAcceptedAt, profile?.ageConfirmedAt, profile?.lastSeenAt, profile?.createdAt]) {
      expect(at?.getTime() ?? 0).toBeGreaterThan(before - 60_000);
      expect(at?.getTime() ?? 0).toBeLessThan(Date.now() + 60_000);
    }
    const credentials = await db().select().from(account).where(eq(account.userId, id));
    expect(credentials).toHaveLength(1);
    expect(credentials[0]).toMatchObject({ providerId: 'credential', accountId: id });
    expect(credentials[0]?.password).not.toContain(FIXTURE_PASSWORD);
    expect(await db().select().from(session).where(eq(session.userId, id))).toHaveLength(0);

    const text = await fixture.mailTo(email, mailsBefore);
    const link = /http:\/\/127\.0\.0\.1:3000\/verify\/([A-Za-z0-9_-]{43})\b/.exec(text);
    expect(link).not.toBeNull();
    expect(text).toContain(`Hello ${handle},`);
    expect(fixture.mailer.sent.slice(mailsBefore)).toHaveLength(1);
    // The link is stored as a hash only: the token is in the mail and nowhere in the database.
    const stored = JSON.stringify(await db().select().from(verification));
    expect(stored).not.toContain(link?.[1] ?? '-');
    expect(await useEmailLink(db(), link?.[1], null)).toEqual({ ok: true, kind: 'verify', userId: id });
    expect((await db().select().from(user).where(eq(user.id, id)))[0]?.emailVerified).toBe(true);

    // And the account signs in with the password it chose.
    const signIn = await fixture.post(browser, '/sign-in/email', { email, password: FIXTURE_PASSWORD });
    expect(signIn.status).toBe(200);
  });

  it('answers a known address exactly as a new one, writes nothing for it, and mails its owner a notice without a link that does anything', async () => {
    const taken = address('Taken');
    expect((await signUp(signUpBody(taken))).status).toBe(200);
    await fixture.mailTo(taken.toLowerCase());
    const [owner] = await db().select().from(user).where(eq(user.email, taken.toLowerCase()));
    const [credential] = await db().select().from(account).where(eq(account.userId, owner?.id ?? ''));

    const before = await counts();
    const mailsBefore = fixture.mailer.sent.length;
    const fresh = await signUp(signUpBody(address('fresh')));
    // The same address in another letter case, with another password and handle.
    const again = await signUp(signUpBody(taken.toUpperCase(), { password: 'another-password-2' }));

    expect(again.status).toBe(fresh.status);
    expect(await again.text()).toBe(await fresh.text());
    expect([...again.headers.keys()].sort()).toEqual([...fresh.headers.keys()].sort());
    expect(again.headers.getSetCookie()).toEqual([]);

    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = await counts();
    // Only the fresh address added rows: one user, one password, one profile, its link (two rows).
    expect(after).toEqual({ users: before.users + 1, accounts: before.accounts + 1, profiles: before.profiles + 1, sessions: before.sessions, links: before.links + 2 });
    const sent = fixture.mailer.sent.slice(mailsBefore);
    expect(sent.map((message) => message.to).sort()).toEqual([expect.stringMatching(/^fresh-/), taken.toLowerCase()].sort());
    const notice = sent.find((message) => message.to === taken.toLowerCase());
    expect(notice?.subject).toMatch(/already have/i);
    expect(notice?.text.match(/https?:\/\/\S+/g)).toEqual(['http://127.0.0.1:3000/signin', 'http://127.0.0.1:3000/reset']);
    // The limit is asked with the address as stored, whatever its spelling in the request.
    expect(noticeAsked.at(-1)).toBe(taken.toLowerCase());
    // The owner's password is still the owner's.
    expect((await db().select().from(account).where(eq(account.userId, owner?.id ?? '')))[0]?.password).toBe(credential?.password);
    expect((await fixture.post(new Browser(), '/sign-in/email', { email: taken, password: 'another-password-2' })).status).toBe(401);
  });

  it.each([
    ['no body fields', {}, 400, 'BAD_REQUEST'],
    ['an address that is none', { email: 'not-an-address' }, 400, 'INVALID_EMAIL'],
    ['two addresses', { email: 'a@example.test, b@example.test' }, 400, 'INVALID_EMAIL'],
    ['a placeholder address', { email: 'deleted-abc@placeholder.invalid' }, 400, 'INVALID_EMAIL'],
    ['a password of 7 characters', { password: 'p'.repeat(PASSWORD_MIN_LENGTH - 1) }, 400, 'PASSWORD_TOO_SHORT'],
    ['a password of 129 characters', { password: 'p'.repeat(PASSWORD_MAX_LENGTH + 1) }, 400, 'PASSWORD_TOO_LONG'],
    ['no age confirmation', { ageConfirmed: undefined }, 422, 'AGE_NOT_CONFIRMED'],
    ['age confirmation refused', { ageConfirmed: false }, 422, 'AGE_NOT_CONFIRMED'],
    ['age confirmation as text', { ageConfirmed: 'true' }, 400, 'BAD_REQUEST'],
    ['no terms version', { termsVersion: undefined }, 400, 'BAD_REQUEST'],
    ['an older terms version', { termsVersion: 'draft-0' }, 422, 'TERMS_NOT_ACCEPTED'],
    ['an older privacy version', { privacyVersion: 'draft-0' }, 422, 'TERMS_NOT_ACCEPTED'],
    ['a handle that is too short', { handle: 'ab' }, 422, 'HANDLE_INVALID'],
    ['a handle that starts with a digit', { handle: '9lives' }, 422, 'HANDLE_INVALID'],
    ['a reserved handle', { handle: 'Admin' }, 422, 'HANDLE_INVALID'],
    ['a handle that looks like a guest\'s', { handle: 'guest-abc234' }, 422, 'HANDLE_INVALID'],
  ] as Array<[string, Record<string, unknown>, number, string]>)('refuses %s and writes nothing', async (name, overrides, status, code) => {
    const before = await counts();
    const mailsBefore = fixture.mailer.sent.length;
    const body = name === 'no body fields' ? {} : signUpBody(address('refused'), overrides);
    const response = await signUp(body);
    expect(response.status).toBe(status);
    const answer = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(answer).sort()).toEqual(['code', 'message']);
    expect(answer['code']).toBe(code);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await counts()).toEqual(before);
    expect(fixture.mailer.sent.length).toBe(mailsBefore);
  });

  it('names the configured minimum age when the confirmation is missing', async () => {
    const strict = await createAuthFixture({ signUp: { termsVersion: 'v2', privacyVersion: 'v3', minAccountAge: 18 } });
    try {
      const refused = await strict.post(new Browser(), '/sign-up/email', signUpBody(address('age'), { ageConfirmed: false, termsVersion: 'v2', privacyVersion: 'v3' }));
      expect(((await refused.json()) as { message: string }).message).toContain('18');
      // The versions are the configuration's, not fixed ones.
      expect((await strict.post(new Browser(), '/sign-up/email', signUpBody(address('age')))).status).toBe(422);
      const email = address('age');
      expect((await strict.post(new Browser(), '/sign-up/email', signUpBody(email, { termsVersion: 'v2', privacyVersion: 'v3' }))).status).toBe(200);
      const [created] = await strict.database.db.select().from(user).where(eq(user.email, email));
      const [profile] = await strict.database.db.select().from(profiles).where(eq(profiles.userId, created?.id ?? ''));
      expect(profile).toMatchObject({ termsVersion: 'v2', privacyVersion: 'v3' });
    } finally {
      await strict.close();
    }
  });

  it('takes passwords of exactly 8 and exactly 128 characters', async () => {
    for (const length of [PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]) {
      const email = address(`length${length}`);
      const password = 'p'.repeat(length);
      expect((await signUp(signUpBody(email, { password }))).status, `${length} characters`).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email, password })).status).toBe(200);
    }
  });

  it('refuses a handle another profile has, in any letter case, and a guest\'s handle too', async () => {
    const handle = freshHandle();
    expect((await signUp(signUpBody(address('first'), { handle }))).status).toBe(200);
    const guest = await fixture.newGuest();
    const [guestProfile] = await db().select().from(profiles).where(eq(profiles.userId, guest.id));
    const before = await counts();
    for (const wanted of [handle, handle.toUpperCase(), guestProfile?.handle ?? '']) {
      const response = await signUp(signUpBody(address('second'), { handle: wanted }));
      // A guest's handle is refused as a reserved form before it is looked up.
      expect([409, 422]).toContain(response.status);
      expect(['HANDLE_TAKEN', 'HANDLE_INVALID']).toContain(((await response.json()) as { code: string }).code);
    }
    const sameCase = await signUp(signUpBody(address('second'), { handle: handle.toUpperCase() }));
    expect(sameCase.status).toBe(409);
    expect(((await sameCase.json()) as { code: string }).code).toBe('HANDLE_TAKEN');
    expect(await counts()).toEqual(before);
  });

  it('gives one handle to one of two sign-ups made at the same moment, and leaves nothing of the other', async () => {
    const handle = freshHandle();
    const before = await counts();
    const [a, b] = await Promise.all([signUp(signUpBody(address('race-a'), { handle })), signUp(signUpBody(address('race-b'), { handle: handle.toUpperCase() }))]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const after = await counts();
    expect(after).toEqual({ users: before.users + 1, accounts: before.accounts + 1, profiles: before.profiles + 1, sessions: before.sessions, links: before.links + 2 });
  });

  it('refuses a held handle to everyone until the hold ends', async () => {
    const handle = freshHandle();
    await db().execute(`insert into handle_holds (handle_lower, held_until, reason, released_by) values ('${handle}', now() + interval '1 day', 'deleted', null)`);
    const held = await signUp(signUpBody(address('held'), { handle }));
    expect(held.status).toBe(409);
    expect(((await held.json()) as { code: string }).code).toBe('HANDLE_TAKEN');
    await db().execute(`update handle_holds set held_until = now() - interval '1 second' where handle_lower = '${handle}'`);
    expect((await signUp(signUpBody(address('held'), { handle }))).status).toBe(200);
  });

  it('mails the owner of a known address nothing when the limit says no or cannot count, and answers the same', async () => {
    const taken = address('quiet');
    expect((await signUp(signUpBody(taken))).status).toBe(200);
    await fixture.mailTo(taken);
    const mailsBefore = fixture.mailer.sent.length;
    const logsBefore = fixture.logs.length;
    try {
      allowNotice = async () => false;
      const refused = await signUp(signUpBody(taken));
      allowNotice = async () => {
        throw new Error(`made-up failure for ${taken}`);
      };
      const failed = await signUp(signUpBody(taken));
      for (const response of [refused, failed]) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: true });
      }
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 100));
      allowNotice = async () => true;
    }
    expect(fixture.mailer.sent.length).toBe(mailsBefore);
    // The failure is logged by its name only.
    const logged = fixture.logs.slice(logsBefore).join('\n');
    expect(logged).toContain('sign_up_notice_not_sent');
    expect(logged).not.toContain(taken);
    expect(logged).not.toContain('made-up failure');
  });

  it('asks for no notice for a new address, nor for a sign-up that is refused', async () => {
    const taken = address('asked');
    expect((await signUp(signUpBody(taken))).status).toBe(200);
    const asked = noticeAsked.length;
    expect((await signUp(signUpBody(address('other')))).status).toBe(200);
    expect((await signUp(signUpBody(taken, { handle: 'ab' }))).status).toBe(422);
    expect((await signUp(signUpBody(taken, { ageConfirmed: false }))).status).toBe(422);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(noticeAsked.length).toBe(asked);
  });

  it('answers two sign-ups for one new address at the same moment alike: one account, one mail, no notice', async () => {
    for (let round = 0; round < 3; round += 1) {
      const email = address('twice');
      const before = await counts();
      const mailsBefore = fixture.mailer.sent.length;
      const asked = noticeAsked.length;
      const answers = await Promise.all([signUp(signUpBody(email)), signUp(signUpBody(email)), signUp(signUpBody(email.toUpperCase()))]);
      const seen = await Promise.all(answers.map(async (response) => ({ status: response.status, body: await response.text(), headers: [...response.headers.keys()].sort() })));
      expect(seen[0]).toMatchObject({ status: 200, body: JSON.stringify({ status: true }) });
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[2]).toEqual(seen[0]);
      await fixture.mailTo(email, mailsBefore);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await counts()).toEqual({ users: before.users + 1, accounts: before.accounts + 1, profiles: before.profiles + 1, sessions: before.sessions, links: before.links + 2 });
      // One verification mail. A sign-up that found the account already there (it came a moment
      // later) may have asked for the notice; one that lost the race at the index did not.
      const sent = fixture.mailer.sent.slice(mailsBefore);
      expect(sent.filter((message) => /confirm/i.test(message.subject))).toHaveLength(1);
      expect(noticeAsked.length - asked).toBeLessThanOrEqual(2);
    }
  });

  it.each([
    ['a form', 'application/x-www-form-urlencoded'],
    ['plain text', 'text/plain'],
    ['no type', ''],
  ])('reads a body sent as %s not at all: 400 BAD_REQUEST, nothing written', async (_name, contentType) => {
    const before = await counts();
    const response = await fixture.post(new Browser(), '/sign-up/email', signUpBody(address('typed')), { 'content-type': contentType });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe('BAD_REQUEST');
    expect(await counts()).toEqual(before);
  });

  it('refuses the library\'s sign-up when it is reached without the wrapper, and creates nothing', async () => {
    const before = await counts();
    await expect(fixture.auth.api.signUpEmail({ body: { name: '', email: address('direct'), password: FIXTURE_PASSWORD } })).rejects.toBeInstanceOf(Error);
    expect(await counts()).toEqual(before);
  });

  it('holds its answer back to the floor, for a new and for a known address alike', async () => {
    expect(SIGN_UP_FLOOR_MS).toBeGreaterThanOrEqual(300);
    const floored = await createAuthFixture({ answerFloorMs: 300 });
    try {
      const email = address('floor');
      const timed = async (body: unknown) => {
        const started = Date.now();
        expect((await floored.post(new Browser(), '/sign-up/email', body)).status).toBe(200);
        return Date.now() - started;
      };
      const fresh = await timed(signUpBody(email));
      const known = await timed(signUpBody(email));
      for (const took of [fresh, known]) {
        expect(took).toBeGreaterThanOrEqual(295);
        expect(took).toBeLessThan(600);
      }
      // A request that fails a check before the library is not held back.
      const started = Date.now();
      expect((await floored.post(new Browser(), '/sign-up/email', signUpBody(email, { handle: 'ab' }))).status).toBe(422);
      expect(Date.now() - started).toBeLessThan(250);
    } finally {
      await floored.close();
    }
  });

  it('logged no address, password or link', () => {
    const logged = fixture.logs.join('\n');
    expect(logged).not.toContain('@example.test');
    expect(logged).not.toContain(FIXTURE_PASSWORD);
    expect(logged).not.toContain('/verify/');
  });
});
