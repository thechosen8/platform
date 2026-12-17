import { account, profiles, session, user } from '@chosen8/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSession, upgradeGuest, type SessionIdentity, type UpgradeDeps } from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, FIXTURE_SIGN_UP, freshHandle, signUpBody, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T042 (spec FR-019; research.md D1): an upgrade with an address that belongs to another account
// is refused and neither identity changes; nothing in a guest session creates a second user; a
// guest who signs in to an existing account leaves the guest as it was and attaches nothing of it
// to the account. The limit of 5 upgrade attempts a minute is the server's and is tested there
// (apps/server/test/auth/upgrade.int.test.ts). Every value here is made up.

const GOOGLE = { clientId: 'fixture-google-client-id', clientSecret: 'fixture-google-client-secret' };

describe.skipIf(skipDatabaseTests)('an upgrade never takes or merges another identity (T042, FR-019)', () => {
  let fixture: AuthFixture;
  const db = () => fixture.database.db;

  beforeAll(async () => {
    fixture = await createAuthFixture({ google: GOOGLE });
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  async function sessionOf(browser: Browser): Promise<SessionIdentity> {
    const resolved = await resolveSession(fixture.auth, db(), new Headers({ cookie: browser.header() }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    if (resolved.identity === null) throw new Error('no session');
    return resolved.identity;
  }

  const deps = (browser: Browser): UpgradeDeps => ({
    db: db(),
    rules: FIXTURE_SIGN_UP,
    mail: fixture.auth.mail,
    setPassword: (password) => fixture.auth.setOwnPassword(new Headers({ cookie: browser.header() }), password),
    startSession: (email, password) => fixture.auth.startSession(new Headers(), email, password),
  });

  const body = (email: string) => ({
    email,
    password: 'another-password-9',
    handle: freshHandle(),
    termsVersion: FIXTURE_SIGN_UP.termsVersion,
    privacyVersion: FIXTURE_SIGN_UP.privacyVersion,
    ageConfirmed: true,
  });

  /** Every row of both identities that an upgrade or a merge could touch. */
  const rowsOf = async (...ids: string[]) => ({
    users: await db().select().from(user).where(inArray(user.id, ids)).orderBy(user.id),
    profiles: await db().select().from(profiles).where(inArray(profiles.userId, ids)).orderBy(profiles.userId),
    accounts: await db().select().from(account).where(inArray(account.userId, ids)).orderBy(account.id),
    sessions: await db().select().from(session).where(inArray(session.userId, ids)).orderBy(session.id),
  });
  const userCount = async () => (await db().select({ id: user.id }).from(user)).length;

  it('refuses an address another account has, in any letter case, and changes neither identity', async () => {
    const owner = await fixture.newAccount();
    const guest = await fixture.newGuest();
    const before = await rowsOf(owner.id, guest.id);
    const users = await userCount();
    const mailsBefore = fixture.mailer.sent.length;

    for (const email of [owner.email, owner.email.toUpperCase(), ` ${owner.email}`.trim()]) {
      expect(await upgradeGuest(deps(guest.browser), await sessionOf(guest.browser), body(email))).toEqual({ ok: false, code: 'UPGRADE_CONFLICT' });
    }

    expect(await rowsOf(owner.id, guest.id)).toEqual(before);
    expect(await userCount()).toBe(users);
    // The owner keeps the password, and the guest got none.
    expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(200);
    expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: 'another-password-9' })).status).toBe(401);
    // Nobody was mailed: not the owner, not the address.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.mailer.sent.length).toBe(mailsBefore);
  });

  it('refuses an address taken by another guest\'s upgrade at the same moment: one wins, the other changes nothing', async () => {
    const first = await fixture.newGuest();
    const second = await fixture.newGuest();
    const email = `race-${Date.now()}@example.test`;
    const before = await rowsOf(first.id, second.id);
    const outcomes = await Promise.all([
      upgradeGuest(deps(first.browser), await sessionOf(first.browser), body(email)),
      upgradeGuest(deps(second.browser), await sessionOf(second.browser), body(email)),
    ]);
    expect(outcomes.map((outcome) => (outcome.ok ? 'ok' : outcome.code)).sort()).toEqual(['UPGRADE_CONFLICT', 'ok']);
    const loser = outcomes[0]?.ok === true ? second : first;
    const after = await rowsOf(loser.id);
    const loserBefore = {
      users: before.users.filter((row) => row.id === loser.id),
      profiles: before.profiles.filter((row) => row.userId === loser.id),
      accounts: before.accounts.filter((row) => row.userId === loser.id),
      sessions: before.sessions.filter((row) => row.userId === loser.id),
    };
    expect(after).toEqual(loserBefore);
    expect((await db().select({ id: user.id }).from(user).where(eq(user.email, email))).length).toBe(1);
  });

  it('refuses sign-up with email in a guest session (GUEST_USE_UPGRADE) and makes no user', async () => {
    const guest = await fixture.newGuest();
    const before = await rowsOf(guest.id);
    const users = await userCount();
    const response = await fixture.post(guest.browser, '/sign-up/email', signUpBody(`guest-signup-${Date.now()}@example.test`));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
    expect(await userCount()).toBe(users);
    expect(await rowsOf(guest.id)).toEqual(before);
  });

  it('refuses a provider sign-in that asks for a new account in a guest session, and makes no user', async () => {
    const guest = await fixture.newGuest();
    const users = await userCount();
    const response = await fixture.post(guest.browser, '/sign-in/social', { provider: 'google', requestSignUp: true, disableRedirect: true });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('GUEST_USE_UPGRADE');
    expect(await userCount()).toBe(users);
  });

  it('lets a guest sign in to an existing account: the guest is left as it was, and nothing of it is attached to the account', async () => {
    const owner = await fixture.newAccount();
    const guest = await fixture.newGuest();
    const guestBefore = await rowsOf(guest.id);
    const ownerBefore = await rowsOf(owner.id);

    const signIn = await fixture.post(guest.browser, '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD });
    expect(signIn.status).toBe(200);
    // The browser is the account's now.
    expect(await sessionOf(guest.browser)).toMatchObject({ userId: owner.id, isGuest: false });

    const guestAfter = await rowsOf(guest.id);
    // The guest's own rows are unchanged; its session is still in the table (it ends by expiry).
    expect({ users: guestAfter.users, profiles: guestAfter.profiles, accounts: guestAfter.accounts }).toEqual({
      users: guestBefore.users,
      profiles: guestBefore.profiles,
      accounts: guestBefore.accounts,
    });
    const ownerAfter = await rowsOf(owner.id);
    expect({ users: ownerAfter.users, profiles: ownerAfter.profiles, accounts: ownerAfter.accounts }).toEqual({
      users: ownerBefore.users,
      profiles: ownerBefore.profiles,
      accounts: ownerBefore.accounts,
    });
    // The account gained one session (this sign-in) and nothing that was the guest's.
    expect(ownerAfter.sessions.length).toBe(ownerBefore.sessions.length + 1);
    expect(ownerAfter.sessions.map((row) => row.id)).not.toEqual(expect.arrayContaining(guestBefore.sessions.map((row) => row.id)));
  });
});
