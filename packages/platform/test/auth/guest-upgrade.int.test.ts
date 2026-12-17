import { account, profiles, session, user } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSession, upgradeGuest, useEmailLink, type SessionIdentity, type UpgradeDeps } from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, FIXTURE_SIGN_UP, freshHandle, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T041 (acceptance SC-001): a guest who saves their progress keeps the same identity, and every
// record attached to the guest stays attached. Against PostgreSQL, through the platform's upgrade
// (packages/platform/src/auth/upgrade.ts) with the library's real configuration; the server's
// route around it, `POST /api/me/upgrade`, is apps/server/test/auth/upgrade.int.test.ts (this
// package cannot import the server). Every value here is made up.

let seq = 0;
const address = (label: string) => `${label}-${(seq += 1)}-${Date.now()}@example.test`;

describe.skipIf(skipDatabaseTests)('a guest upgrades in place (T041, SC-001)', () => {
  let fixture: AuthFixture;
  const db = () => fixture.database.db;

  beforeAll(async () => {
    fixture = await createAuthFixture();
    // Stands in for the records of later features (finished matches, ratings): a table whose
    // rows point at `user.id`, made in this test's database only.
    await db().execute(sql`create table test_owned_records (id serial primary key, user_id text not null references "user"(id), note text not null)`);
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  async function sessionOf(browser: Browser): Promise<SessionIdentity> {
    const resolved = await resolveSession(fixture.auth, db(), new Headers({ cookie: browser.header() }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    if (resolved.identity === null) throw new Error('no session');
    return resolved.identity;
  }

  function deps(browser: Browser, overrides: Partial<UpgradeDeps> = {}): UpgradeDeps {
    return {
      db: db(),
      rules: FIXTURE_SIGN_UP,
      mail: fixture.auth.mail,
      setPassword: (password) => fixture.auth.setOwnPassword(new Headers({ cookie: browser.header() }), password),
      startSession: (email, password) => fixture.auth.startSession(new Headers({ 'user-agent': 'made-up-agent/1.0' }), email, password),
      ...overrides,
    };
  }

  const body = (email: string, overrides: Record<string, unknown> = {}) => ({
    email,
    password: FIXTURE_PASSWORD,
    handle: freshHandle(),
    termsVersion: FIXTURE_SIGN_UP.termsVersion,
    privacyVersion: FIXTURE_SIGN_UP.privacyVersion,
    ageConfirmed: true,
    ...overrides,
  });

  const snapshot = async (userId: string) => ({
    user: (await db().select().from(user).where(eq(user.id, userId)))[0],
    profile: (await db().select().from(profiles).where(eq(profiles.userId, userId)))[0],
    accounts: await db().select().from(account).where(eq(account.userId, userId)),
  });

  it('keeps the user id, the profile row and every record attached to the guest, and replaces its session', async () => {
    const guest = await fixture.newGuest();
    const [guestSession] = await db().select({ id: session.id }).from(session).where(eq(session.userId, guest.id));
    // A second session of the same guest, standing in for a copy of its token kept elsewhere.
    await db().execute(
      sql`insert into session (id, token, user_id, expires_at, created_at, updated_at) values (${`copy-${guest.id}`}, ${`made-up-token-${guest.id}`}, ${guest.id}, now() + interval '1 day', now(), now())`,
    );
    await db().execute(sql`insert into test_owned_records (user_id, note) values (${guest.id}, 'first'), (${guest.id}, 'second')`);
    const before = await snapshot(guest.id);
    expect(before.user?.isAnonymous).toBe(true);
    expect(before.profile?.isGuest).toBe(true);

    const email = address('Upgraded');
    const handle = `Up_${freshHandle().slice(0, 12)}`;
    const mailsBefore = fixture.mailer.sent.length;
    const outcome = await upgradeGuest(deps(guest.browser), await sessionOf(guest.browser), body(email, { handle }));
    expect(outcome).toMatchObject({ ok: true, identity: { userId: guest.id, isGuest: false, email: email.toLowerCase(), emailVerified: false } });

    const after = await snapshot(guest.id);
    // The same row, changed in place: the address (in lower case), the flag, the handle as typed.
    expect(after.user).toMatchObject({ id: guest.id, email: email.toLowerCase(), isAnonymous: false, emailVerified: false, name: '', deletedAt: null });
    expect(after.user?.createdAt).toEqual(before.user?.createdAt);
    expect(after.profile).toMatchObject({ userId: guest.id, handle, isGuest: false, avatarSeed: guest.id, termsVersion: 'draft-1', privacyVersion: 'draft-1' });
    // The chosen handle is a first choice, not a change (spec edge case): no 30 days start.
    expect(after.profile?.handleChangedAt).toBeNull();
    expect(after.profile?.termsAcceptedAt).toBeInstanceOf(Date);
    expect(after.profile?.ageConfirmedAt).toBeInstanceOf(Date);
    expect(after.profile?.createdAt).toEqual(before.profile?.createdAt);
    // One sign-in method, the password, for the same user id.
    expect(after.accounts).toHaveLength(1);
    expect(after.accounts[0]).toMatchObject({ providerId: 'credential', accountId: guest.id, userId: guest.id });
    expect(after.accounts[0]?.password).not.toContain(FIXTURE_PASSWORD);
    // Every record still points at the identity, and no second user was made.
    const records = await db().execute(sql`select note from test_owned_records where user_id = ${guest.id} order by id`);
    expect(Array.from(records, (row) => row['note'])).toEqual(['first', 'second']);
    expect((await db().select({ id: user.id }).from(user).where(eq(user.email, email.toLowerCase()))).map((row) => row.id)).toEqual([guest.id]);

    // The session is replaced (review of PR #47, finding 2): every session the guest had has
    // ended, its cookie finds nobody, and the one new session is the account's, as a cookie and
    // as a signed bearer token.
    if (!outcome.ok) throw new Error('not upgraded');
    const left = await db().select({ id: session.id, userAgent: session.userAgent }).from(session).where(eq(session.userId, guest.id));
    expect(left).toEqual([{ id: outcome.identity.sessionId, userAgent: 'made-up-agent/1.0' }]);
    expect(outcome.identity.sessionId).not.toBe(guestSession?.id);
    const old = await resolveSession(fixture.auth, db(), new Headers({ cookie: guest.browser.header() }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    expect(old.identity).toBeNull();
    const renewed = new Browser();
    renewed.take(new Response(null, { headers: outcome.session.headers }));
    expect(await sessionOf(renewed)).toMatchObject({ userId: guest.id, sessionId: outcome.identity.sessionId, isGuest: false, email: email.toLowerCase() });
    const bearerToken = outcome.session.headers.get('set-auth-token');
    expect(bearerToken).toMatch(/^[^.]+\.[^.]+$/);
    const byToken = await resolveSession(fixture.auth, db(), new Headers({ authorization: `Bearer ${bearerToken}` }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    expect(byToken.identity).toMatchObject({ userId: guest.id, sessionId: outcome.identity.sessionId });

    // A verification link went to the new address, after the commit, and it confirms that address.
    const text = await fixture.mailTo(email.toLowerCase(), mailsBefore);
    expect(text).toContain(`Hello ${handle},`);
    const token = /\/verify\/([A-Za-z0-9_-]{43})\b/.exec(text)?.[1];
    expect(await useEmailLink(db(), token, guest.id)).toEqual({ ok: true, kind: 'verify', userId: guest.id });
    expect((await snapshot(guest.id)).user?.emailVerified).toBe(true);

    // And the password signs in to the same identity, from another browser.
    const elsewhere = new Browser();
    const signIn = await fixture.post(elsewhere, '/sign-in/email', { email, password: FIXTURE_PASSWORD });
    expect(signIn.status).toBe(200);
    expect(((await signIn.json()) as { user: { id: string } }).user.id).toBe(guest.id);
  });

  it('rolls everything back when a step after the password fails: the guest is as it was', async () => {
    const guest = await fixture.newGuest();
    const before = await snapshot(guest.id);
    const session = await sessionOf(guest.browser);
    const mailsBefore = fixture.mailer.sent.length;
    // The password is written, then the next step fails.
    const failing = deps(guest.browser, {
      setPassword: async (password) => {
        await fixture.auth.setOwnPassword(new Headers({ cookie: guest.browser.header() }), password);
        throw new Error('made-up failure after the password');
      },
    });
    await expect(upgradeGuest(failing, session, body(address('rolled')))).rejects.toThrow('made-up failure');
    expect(await snapshot(guest.id)).toEqual(before);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.mailer.sent.length).toBe(mailsBefore);
  });

  it('refuses what a sign-up refuses, before anything is written', async () => {
    const guest = await fixture.newGuest();
    const before = await snapshot(guest.id);
    const session = await sessionOf(guest.browser);
    const cases: Array<[Record<string, unknown> | string, string]> = [
      ['not an object', 'BAD_REQUEST'],
      [{ ...body(address('a')), password: undefined }, 'BAD_REQUEST'],
      [body('not-an-address'), 'INVALID_EMAIL'],
      // A placeholder address is "no email" (research.md D5), the guest's own one included.
      [body(before.user?.email ?? ''), 'INVALID_EMAIL'],
      [body(`deleted-someone@placeholder.invalid`), 'INVALID_EMAIL'],
      [body(address('b'), { password: 'x'.repeat(7) }), 'PASSWORD_TOO_SHORT'],
      [body(address('c'), { password: 'x'.repeat(129) }), 'PASSWORD_TOO_LONG'],
      [body(address('d'), { ageConfirmed: false }), 'AGE_NOT_CONFIRMED'],
      [body(address('e'), { termsVersion: 'draft-0' }), 'TERMS_NOT_ACCEPTED'],
      [body(address('f'), { handle: 'ab' }), 'HANDLE_INVALID'],
      [body(address('g'), { handle: 'admin' }), 'HANDLE_INVALID'],
      // The guest's own generated handle: an account can never look like a guest.
      [body(address('h'), { handle: before.profile?.handle }), 'HANDLE_INVALID'],
    ];
    for (const [input, code] of cases) {
      expect(await upgradeGuest(deps(guest.browser), session, input), JSON.stringify(input)).toEqual({ ok: false, code });
    }
    expect(await snapshot(guest.id)).toEqual(before);
  });

  it('refuses a handle another account has in any letter case, and one held for another identity', async () => {
    const owner = await fixture.newAccount();
    const [taken] = await db().select({ handle: profiles.handle }).from(profiles).where(eq(profiles.userId, owner.id));
    const held = freshHandle();
    await db().execute(sql`insert into handle_holds (handle_lower, held_until, reason, released_by) values (${held}, now() + interval '90 days', 'changed', ${owner.id})`);
    const guest = await fixture.newGuest();
    const before = await snapshot(guest.id);
    const session = await sessionOf(guest.browser);
    for (const handle of [taken?.handle.toUpperCase(), held]) {
      expect(await upgradeGuest(deps(guest.browser), session, body(address('t'), { handle }))).toEqual({ ok: false, code: 'HANDLE_TAKEN' });
    }
    expect(await snapshot(guest.id)).toEqual(before);
  });

  it('upgrades once: a second attempt, also one made at the same moment, finds an account', async () => {
    const guest = await fixture.newGuest();
    const session = await sessionOf(guest.browser);
    const [first, second] = await Promise.all([
      upgradeGuest(deps(guest.browser), session, body(address('twice-a'))),
      upgradeGuest(deps(guest.browser), session, body(address('twice-b'))),
    ]);
    const outcomes = [first, second].map((outcome) => (outcome.ok ? 'ok' : outcome.code)).sort();
    expect(outcomes).toEqual(['NOT_A_GUEST', 'ok']);
    expect((await snapshot(guest.id)).accounts).toHaveLength(1);
    // And from the account's new session.
    const upgraded = first.ok ? first : second;
    if (!upgraded.ok) throw new Error('not upgraded');
    expect(await upgradeGuest(deps(guest.browser), upgraded.identity, body(address('again')))).toEqual({ ok: false, code: 'NOT_A_GUEST' });
  });

  it('refuses a guest deleted since its session was read, on the locked row: nothing changes', async () => {
    const guest = await fixture.newGuest();
    const session = await sessionOf(guest.browser);
    // Deleted between the request's session lookup and the upgrade (the tombstone keeps the row).
    await db().update(user).set({ deletedAt: new Date() }).where(eq(user.id, guest.id));
    const before = await snapshot(guest.id);
    const mailsBefore = fixture.mailer.sent.length;
    expect(await upgradeGuest(deps(guest.browser), session, body(address('tombstone')))).toEqual({ ok: false, code: 'NOT_A_GUEST' });
    expect(await snapshot(guest.id)).toEqual(before);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.mailer.sent.length).toBe(mailsBefore);
  });

  it('sends the verification mail after the commit, never from inside the transaction', async () => {
    const guest = await fixture.newGuest();
    const calls: boolean[] = [];
    const mail = {
      ...fixture.auth.mail,
      verification: (message: Parameters<typeof fixture.auth.mail.verification>[0]) => {
        calls.push(fixture.database.inTransaction());
        fixture.auth.mail.verification(message);
      },
    };
    const outcome = await upgradeGuest(deps(guest.browser, { mail }), await sessionOf(guest.browser), body(address('after-commit')));
    expect(outcome.ok).toBe(true);
    expect(calls).toEqual([false]);
  });
});
