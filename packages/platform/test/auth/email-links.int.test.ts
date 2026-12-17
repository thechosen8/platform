import { session, user, verification } from '@chosen8/db/schema';
import { eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EMAIL_CHANGE_FLOOR_MS,
  EMAIL_LINK_HOURS,
  endEmailLinks,
  endResetLinks,
  isEmailLinkToken,
  issueEmailLink,
  requestEmailChange,
  resendVerification,
  resolveSession,
  useEmailLink,
  type SessionIdentity,
} from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, signUpBody, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T035 (spec FR-008, FR-009 and the edge cases about verification and email change): the
// platform's own verification links, the two things an account may ask about its address, and
// the reset link of the library as it is configured. Against PostgreSQL.

let seq = 0;
const address = (label: string) => `${label}-${(seq += 1)}-${Date.now()}@example.test`;
const LINK = /\/verify\/([A-Za-z0-9_-]{43})\b/;
const RESET = /\/reset\/([A-Za-z0-9]+)\b/;

describe.skipIf(skipDatabaseTests)('verification, email change and reset links (T035)', () => {
  let fixture: AuthFixture;

  beforeAll(async () => {
    fixture = await createAuthFixture();
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  });

  const db = () => fixture.database.db;
  const row = async (id: string) => (await db().select().from(user).where(eq(user.id, id)))[0];
  const deps = () => ({ db: db(), mail: fixture.auth.mail, emailChangeFloorMs: 0 });

  /** A new account, signed in, with the token of the verification link its sign-up mailed. */
  async function newAccount(label = 'owner') {
    const email = address(label);
    const from = fixture.mailer.sent.length;
    expect((await fixture.post(new Browser(), '/sign-up/email', signUpBody(email))).status).toBe(200);
    const token = LINK.exec(await fixture.mailTo(email, from))?.[1] ?? '';
    const browser = new Browser();
    const signIn = await fixture.post(browser, '/sign-in/email', { email, password: FIXTURE_PASSWORD });
    const id = ((await signIn.json()) as { user: { id: string } }).user.id;
    return { id, email, token, browser };
  }

  async function identityOf(browser: Browser): Promise<SessionIdentity> {
    const resolved = await resolveSession(fixture.auth, db(), new Headers({ cookie: browser.header() }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    if (resolved.identity === null) throw new Error('no session');
    return resolved.identity;
  }

  describe('a verification link', () => {
    it('is 24 hours long, as the mail says', () => {
      expect(EMAIL_LINK_HOURS).toBe(24);
    });

    it('verifies once: the second use is refused and changes nothing', async () => {
      const owner = await newAccount();
      expect(isEmailLinkToken(owner.token)).toBe(true);
      expect((await row(owner.id))?.emailVerified).toBe(false);
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: true, kind: 'verify', userId: owner.id });
      expect((await row(owner.id))?.emailVerified).toBe(true);
      await db().update(user).set({ emailVerified: false }).where(eq(user.id, owner.id));
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.emailVerified).toBe(false);
      // Nothing of the link is left behind.
      expect(await db().select().from(verification).where(like(verification.identifier, 'c8-email-link%'))).not.toContainEqual(expect.objectContaining({ value: expect.stringContaining(owner.id) }));
    });

    it('is used once when it is used twice at the same moment', async () => {
      const owner = await newAccount();
      const outcomes = await Promise.all([useEmailLink(db(), owner.token, null), useEmailLink(db(), owner.token, null), useEmailLink(db(), owner.token, null)]);
      expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    });

    it('is refused after 24 hours, and just before that still works', async () => {
      const late = await newAccount();
      await db().update(verification).set({ expiresAt: sql`now() - interval '1 second'` }).where(like(verification.identifier, 'c8-email-link%'));
      expect(await useEmailLink(db(), late.token, null)).toEqual({ ok: false });
      expect((await row(late.id))?.emailVerified).toBe(false);

      const early = await newAccount();
      const [stored] = await db().select().from(verification).where(eq(verification.identifier, `c8-email-link-of:${early.id}`));
      const lifetimeMs = (stored?.expiresAt.getTime() ?? 0) - Date.now();
      expect(lifetimeMs).toBeGreaterThan(24 * 3_600_000 - 60_000);
      expect(lifetimeMs).toBeLessThanOrEqual(24 * 3_600_000 + 60_000);
      await db().update(verification).set({ expiresAt: sql`now() + interval '5 seconds'` }).where(like(verification.identifier, 'c8-email-link%'));
      expect((await useEmailLink(db(), early.token, null)).ok).toBe(true);
    });

    it('is ended by a newer one: only the newest link works', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      expect(await resendVerification(deps(), await identityOf(owner.browser))).toEqual({ ok: true });
      const newer = LINK.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      expect(newer).not.toBe(owner.token);
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.emailVerified).toBe(false);
      expect(await useEmailLink(db(), newer, null)).toEqual({ ok: true, kind: 'verify', userId: owner.id });
    });

    it('does nothing in the hands of another account, and is not used up by it', async () => {
      const owner = await newAccount();
      const other = await newAccount('other');
      expect(await useEmailLink(db(), owner.token, other.id)).toEqual({ ok: false });
      expect((await row(owner.id))?.emailVerified).toBe(false);
      expect((await row(other.id))?.emailVerified).toBe(false);
      // The owner's own session, or no session, still uses it.
      expect(await useEmailLink(db(), owner.token, owner.id)).toEqual({ ok: true, kind: 'verify', userId: owner.id });
      expect((await row(other.id))?.emailVerified).toBe(false);
    });

    it.each([
      ['nothing', undefined],
      ['a number', 42],
      ['an empty text', ''],
      ['a made-up token of the right form', 'A'.repeat(43)],
      ['a token with a path in it', `../${'A'.repeat(40)}`],
      ['a long text', 'A'.repeat(5000)],
    ])('refuses %s', async (_name, token) => {
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: false });
    });

    it('is void once the account\'s address is no longer the one it was made for', async () => {
      const owner = await newAccount();
      await db().update(user).set({ email: address('moved') }).where(eq(user.id, owner.id));
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.emailVerified).toBe(false);
    });

    it('is void for a deleted identity', async () => {
      const owner = await newAccount();
      await db().update(user).set({ deletedAt: new Date() }).where(eq(user.id, owner.id));
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.emailVerified).toBe(false);
    });
  });

  describe('asking for a new verification link', () => {
    it('is refused for a guest, and for an account that is verified already; nothing is mailed', async () => {
      const guest = await fixture.newGuest();
      const from = fixture.mailer.sent.length;
      expect(await resendVerification(deps(), await identityOf(guest.browser))).toEqual({ ok: false, reason: 'guest' });
      const owner = await newAccount();
      await useEmailLink(db(), owner.token, null);
      expect(await resendVerification(deps(), await identityOf(owner.browser))).toEqual({ ok: false, reason: 'already-verified' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fixture.mailer.sent.slice(from).filter((message) => message.to !== owner.email)).toEqual([]);
      expect(fixture.mailer.sent.slice(from)).toHaveLength(1);
    });
  });

  describe('an email change', () => {
    it('mails a link to the new address and a notice to the old one, and changes the address only when the link is used', async () => {
      const owner = await newAccount();
      await useEmailLink(db(), owner.token, null);
      const next = address('Next');
      const from = fixture.mailer.sent.length;
      expect(await requestEmailChange(deps(), await identityOf(owner.browser), next)).toEqual({ ok: true });

      const notice = await fixture.mailTo(owner.email, from);
      // The notice names the new address in full, as stored, and carries no link.
      expect(notice).toContain(next.toLowerCase());
      expect(notice).not.toMatch(/https?:\/\//);
      const token = LINK.exec(await fixture.mailTo(next.toLowerCase(), from))?.[1] ?? '';
      expect(fixture.mailer.sent.slice(from)).toHaveLength(2);

      // Until the link is used the old address stays, and signs in.
      expect((await row(owner.id))?.email).toBe(owner.email);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: next, password: FIXTURE_PASSWORD })).status).toBe(401);

      expect(await useEmailLink(db(), token, null)).toEqual({ ok: true, kind: 'change', userId: owner.id });
      expect(await row(owner.id)).toMatchObject({ email: next.toLowerCase(), emailVerified: true });
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: next, password: FIXTURE_PASSWORD })).status).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(401);
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: false });
    });

    it.each([
      ['a placeholder address', 'someone@placeholder.invalid'],
      ['a guest\'s placeholder', 'abc@anonymous.placeholder.invalid'],
      ['a tombstone\'s placeholder in capitals', 'Deleted-ABC@PLACEHOLDER.invalid'],
      ['no address', 'not-an-address'],
      ['two addresses', 'a@example.test,b@example.test'],
      ['an address with a display name', 'Someone <a@example.test>'],
      ['a number', 7],
    ])('refuses %s, mails nothing and changes nothing', async (_name, wanted) => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      const links = (await db().select().from(verification)).length;
      expect(await requestEmailChange(deps(), await identityOf(owner.browser), wanted)).toEqual({ ok: false, reason: 'invalid-address' });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(fixture.mailer.sent.length).toBe(from);
      expect((await db().select().from(verification)).length).toBe(links);
      expect((await row(owner.id))?.email).toBe(owner.email);
    });

    it('refuses the address the account already has, in any letter case, and a guest', async () => {
      const owner = await newAccount();
      expect(await requestEmailChange(deps(), await identityOf(owner.browser), owner.email.toUpperCase())).toEqual({ ok: false, reason: 'unchanged' });
      const guest = await fixture.newGuest();
      expect(await requestEmailChange(deps(), await identityOf(guest.browser), address('guest'))).toEqual({ ok: false, reason: 'guest' });
      expect((await row(guest.id))?.email).toBe(guest.email);
    });

    it('answers the same for an address another account has: the notice goes out, no link does, and the other account is untouched', async () => {
      const owner = await newAccount();
      const other = await newAccount('other');
      const from = fixture.mailer.sent.length;
      const links = (await db().select().from(verification)).length;
      expect(await requestEmailChange(deps(), await identityOf(owner.browser), other.email.toUpperCase())).toEqual({ ok: true });
      expect(await fixture.mailTo(owner.email, from)).toContain(other.email);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fixture.mailer.sent.slice(from).map((message) => message.to)).toEqual([owner.email]);
      expect((await db().select().from(verification)).length).toBe(links);
      expect((await row(other.id))?.email).toBe(other.email);
      expect((await row(owner.id))?.email).toBe(owner.email);
    });

    it('does not take an address that someone else got between the request and the link', async () => {
      const owner = await newAccount();
      const wanted = address('wanted');
      const from = fixture.mailer.sent.length;
      await requestEmailChange(deps(), await identityOf(owner.browser), wanted);
      const token = LINK.exec(await fixture.mailTo(wanted, from))?.[1] ?? '';
      // Another person signs up with it first.
      expect((await fixture.post(new Browser(), '/sign-up/email', signUpBody(wanted))).status).toBe(200);
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.email).toBe(owner.email);
      // The link is used up all the same.
      expect(await db().select().from(verification).where(eq(verification.identifier, `c8-email-link-of:${owner.id}`))).toHaveLength(0);
    });

    it('ends an earlier link of the account, whatever it was for', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      const wanted = address('wanted');
      await requestEmailChange(deps(), await identityOf(owner.browser), wanted);
      await fixture.mailTo(wanted, from);
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: false });
    });
  });

  describe('an email change is answered no sooner for a taken address than for a free one (review of PR #38, finding 5)', () => {
    it('holds every accepted request back to the floor, and a refused one not at all', async () => {
      expect(EMAIL_CHANGE_FLOOR_MS).toBeGreaterThanOrEqual(300);
      const owner = await newAccount();
      const other = await newAccount('other');
      const identity = await identityOf(owner.browser);
      const floored = { db: db(), mail: fixture.auth.mail, emailChangeFloorMs: 300 };
      const timed = async (wanted: string, expected: unknown) => {
        const started = Date.now();
        expect(await requestEmailChange(floored, identity, wanted)).toEqual(expected);
        return Date.now() - started;
      };
      for (const took of [await timed(other.email, { ok: true }), await timed(address('free'), { ok: true })]) {
        expect(took).toBeGreaterThanOrEqual(295);
        expect(took).toBeLessThan(600);
      }
      expect(await timed('not-an-address', { ok: false, reason: 'invalid-address' })).toBeLessThan(250);
    });
  });

  describe('ending an account\'s links (review of PR #38, findings 2 and 3)', () => {
    const emailLinkRows = async (id: string) =>
      (await db().select().from(verification).where(like(verification.identifier, 'c8-email-link%'))).filter((entry) => entry.identifier.endsWith(id) || entry.value.includes(id));
    const resetRows = async (id: string) => (await db().select().from(verification).where(eq(verification.value, id))).length;
    const requestReset = (email: string) => fixture.post(new Browser(), '/request-password-reset', { email });
    const resetWith = (token: string, newPassword = 'a-new-password-3') => fixture.post(new Browser(), '/reset-password', { token, newPassword });

    /** An account with a change of address pending: the token mailed to the new address. */
    async function withPendingChange() {
      const owner = await newAccount();
      const wanted = address('wanted');
      const from = fixture.mailer.sent.length;
      expect(await requestEmailChange(deps(), await identityOf(owner.browser), wanted)).toEqual({ ok: true });
      const token = LINK.exec(await fixture.mailTo(wanted, from))?.[1] ?? '';
      expect(await emailLinkRows(owner.id)).toHaveLength(2);
      return { owner, wanted, token };
    }

    it('endEmailLinks ends the account\'s pending link and nobody else\'s', async () => {
      const { owner, token } = await withPendingChange();
      const bystander = await newAccount('bystander');
      await endEmailLinks(db(), owner.id);
      expect(await emailLinkRows(owner.id)).toHaveLength(0);
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.email).toBe(owner.email);
      expect(await useEmailLink(db(), bystander.token, null)).toEqual({ ok: true, kind: 'verify', userId: bystander.id });
      // With nothing to end it does nothing.
      await endEmailLinks(db(), owner.id);
    });

    it('a password reset ends a pending change of address', async () => {
      const { owner, token } = await withPendingChange();
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const reset = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      // Asking for the reset ends nothing yet: anybody can ask.
      expect(await emailLinkRows(owner.id)).toHaveLength(2);
      expect((await resetWith(reset)).status).toBe(200);
      expect(await emailLinkRows(owner.id)).toHaveLength(0);
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: false });
      expect((await row(owner.id))?.email).toBe(owner.email);
    });

    it('a newer reset request ends the older link: only the newest works', async () => {
      const owner = await newAccount();
      const bystander = await newAccount('bystander');
      let from = fixture.mailer.sent.length;
      await requestReset(bystander.email);
      const others = RESET.exec(await fixture.mailTo(bystander.email, from))?.[1] ?? '';
      const tokens: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        from = fixture.mailer.sent.length;
        await requestReset(owner.email);
        tokens.push(RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '');
        expect(await resetRows(owner.id)).toBe(1);
      }
      expect(new Set(tokens).size).toBe(3);
      for (const older of tokens.slice(0, 2)) {
        const refused = await resetWith(older);
        expect(refused.status).toBe(400);
        expect(((await refused.json()) as { code: string }).code).toBe('INVALID_TOKEN');
      }
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(200);
      expect((await resetWith(tokens[2] ?? '')).status).toBe(200);
      // Another account's link is its own.
      expect((await resetWith(others, 'yet-another-password-4')).status).toBe(200);
    });

    it('a reset link mailed to the old address ends when the address changes', async () => {
      const { owner, wanted, token } = await withPendingChange();
      const bystander = await newAccount('bystander');
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const reset = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      await requestReset(bystander.email);
      const others = RESET.exec(await fixture.mailTo(bystander.email, from))?.[1] ?? '';
      expect(await resetRows(owner.id)).toBe(1);

      expect(await useEmailLink(db(), token, null)).toEqual({ ok: true, kind: 'change', userId: owner.id });
      expect(await resetRows(owner.id)).toBe(0);
      const late = await resetWith(reset);
      expect(late.status).toBe(400);
      expect(((await late.json()) as { code: string }).code).toBe('INVALID_TOKEN');
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: wanted, password: FIXTURE_PASSWORD })).status).toBe(200);
      expect((await resetWith(others)).status).toBe(200);
    });

    it('a verification of the address the account has leaves its reset link alone', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const reset = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      expect(await useEmailLink(db(), owner.token, null)).toEqual({ ok: true, kind: 'verify', userId: owner.id });
      expect((await resetWith(reset)).status).toBe(200);
    });

    it('endResetLinks leaves the platform\'s own links and other accounts\' reset links', async () => {
      const { owner, token } = await withPendingChange();
      const bystander = await newAccount('bystander');
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      await requestReset(bystander.email);
      const others = RESET.exec(await fixture.mailTo(bystander.email, from))?.[1] ?? '';
      await endResetLinks(db(), owner.id);
      expect(await resetRows(owner.id)).toBe(0);
      expect(await emailLinkRows(owner.id)).toHaveLength(2);
      expect((await resetWith(others)).status).toBe(200);
      expect(await useEmailLink(db(), token, null)).toEqual({ ok: true, kind: 'change', userId: owner.id });
    });

    it('the library\'s redirect for a reset link is closed: a token is never put into an address', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const reset = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      for (const path of [`/reset-password/${reset}?callbackURL=${encodeURIComponent('http://127.0.0.1:3000/reset')}`, `/reset-password/${reset}`, '/reset-password/made-up?callbackURL=%2Freset']) {
        const response = await fixture.get(new Browser(), path);
        expect(response.status, path).toBe(404);
        expect(response.headers.get('location'), path).toBeNull();
      }
      // The link itself still works where it belongs.
      expect((await resetWith(reset)).status).toBe(200);
    });
  });

  describe('two links for one account made at the same moment', () => {
    it('leave one that works', async () => {
      const owner = await newAccount();
      const tokens = await Promise.all(Array.from({ length: 4 }, () => issueEmailLink(db(), { userId: owner.id, kind: 'verify', email: owner.email })));
      const outcomes = [];
      for (const token of tokens) outcomes.push(await useEmailLink(db(), token, null));
      expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    });
  });

  describe('a password reset', () => {
    async function requestReset(email: string): Promise<Response> {
      return fixture.post(new Browser(), '/request-password-reset', { email });
    }

    it('mails a link that works once, within the hour, and ends every session of the account', async () => {
      const owner = await newAccount();
      const second = new Browser();
      await fixture.post(second, '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD });
      expect(await db().select().from(session).where(eq(session.userId, owner.id))).toHaveLength(2);

      const from = fixture.mailer.sent.length;
      const asked = await requestReset(owner.email.toUpperCase());
      expect(asked.status).toBe(200);
      const text = await fixture.mailTo(owner.email, from);
      const token = RESET.exec(text)?.[1] ?? '';
      expect(token.length).toBeGreaterThanOrEqual(24);
      expect(text).toContain(`http://127.0.0.1:3000/reset/${token}`);
      // Stored as a hash, for an hour.
      const rows = await db().select().from(verification);
      expect(JSON.stringify(rows)).not.toContain(token);
      const stored = rows.filter((entry) => entry.value === owner.id);
      expect(stored).toHaveLength(1);
      const lifetimeMs = (stored[0]?.expiresAt.getTime() ?? 0) - Date.now();
      expect(lifetimeMs).toBeGreaterThan(3_600_000 - 60_000);
      expect(lifetimeMs).toBeLessThanOrEqual(3_600_000 + 5000);

      const reset = await fixture.post(new Browser(), '/reset-password', { token, newPassword: 'a-new-password-3' });
      expect(reset.status).toBe(200);
      expect(reset.headers.getSetCookie()).toEqual([]);
      expect(await db().select().from(session).where(eq(session.userId, owner.id))).toHaveLength(0);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: 'a-new-password-3' })).status).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(401);

      const again = await fixture.post(new Browser(), '/reset-password', { token, newPassword: 'yet-another-password-4' });
      expect(again.status).toBe(400);
      expect(((await again.json()) as { code: string }).code).toBe('INVALID_TOKEN');
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: 'a-new-password-3' })).status).toBe(200);
    });

    it('refuses a link older than an hour, and a new password outside 8 to 128 characters', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const token = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      for (const newPassword of ['p'.repeat(7), 'p'.repeat(129)]) {
        expect((await fixture.post(new Browser(), '/reset-password', { token, newPassword })).status).toBe(400);
      }
      await db().update(verification).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(verification.value, owner.id));
      const late = await fixture.post(new Browser(), '/reset-password', { token, newPassword: 'a-new-password-3' });
      expect(late.status).toBe(400);
      expect(((await late.json()) as { code: string }).code).toBe('INVALID_TOKEN');
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: FIXTURE_PASSWORD })).status).toBe(200);
    });

    it('answers an unknown address exactly as a known one, and mails nothing for it', async () => {
      const owner = await newAccount();
      const from = fixture.mailer.sent.length;
      const known = await requestReset(owner.email);
      const unknown = await requestReset(address('nobody'));
      expect(unknown.status).toBe(known.status);
      expect(await unknown.text()).toBe(await known.text());
      expect([...unknown.headers.keys()].sort()).toEqual([...known.headers.keys()].sort());
      await fixture.mailTo(owner.email, from);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fixture.mailer.sent.slice(from).map((message) => message.to)).toEqual([owner.email]);
    });

    it('mails nothing to a placeholder address: a guest cannot get a password this way', async () => {
      const guest = await fixture.newGuest();
      const from = fixture.mailer.sent.length;
      expect((await requestReset(guest.email)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fixture.mailer.sent.length).toBe(from);
    });

    it('one account\'s reset link sets no other account\'s password', async () => {
      const owner = await newAccount();
      const other = await newAccount('other');
      const from = fixture.mailer.sent.length;
      await requestReset(owner.email);
      const token = RESET.exec(await fixture.mailTo(owner.email, from))?.[1] ?? '';
      // Signed in as the other account while using the owner's link.
      const reset = await fixture.post(other.browser, '/reset-password', { token, newPassword: 'a-new-password-3' });
      expect(reset.status).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: other.email, password: FIXTURE_PASSWORD })).status).toBe(200);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: other.email, password: 'a-new-password-3' })).status).toBe(401);
      expect((await fixture.post(new Browser(), '/sign-in/email', { email: owner.email, password: 'a-new-password-3' })).status).toBe(200);
      // The other account's session is still there: only the owner's were ended.
      expect((await db().select().from(session).where(eq(session.userId, other.id))).length).toBeGreaterThan(0);
    });
  });

  describe('the library\'s own verification routes', () => {
    it.each([
      ['GET', '/verify-email?token=made-up'],
      ['POST', '/send-verification-email'],
      ['POST', '/change-email'],
    ])('%s %s is closed', async (method, path) => {
      const owner = await newAccount();
      const response = method === 'GET' ? await fixture.get(owner.browser, path) : await fixture.post(owner.browser, path, { email: owner.email, newEmail: address('x') });
      expect(response.status).toBe(404);
      expect((await row(owner.id))?.email).toBe(owner.email);
    });
  });

  it('logged no address, password, link or token', () => {
    const logged = fixture.logs.join('\n');
    for (const part of ['@example.test', FIXTURE_PASSWORD, '/verify/', '/reset/']) expect(logged).not.toContain(part);
  });
});
