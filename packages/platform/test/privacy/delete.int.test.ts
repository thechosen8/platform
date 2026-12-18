import { handleHolds, profiles, session, user } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSessionGate, resolveSession } from '../../src/auth/index.ts';
import { createDeletionHooks, deleteIdentity, DeletionHookError, findUnusedGuests, isRecentSignIn, REAUTH_WINDOW_MS } from '../../src/privacy/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, skipDatabaseTests, type AuthFixture } from '../auth/helpers.ts';

// T062 and T066 against PostgreSQL, below the server: the deletion's callbacks run before its
// transaction and a failing one deletes nothing; the guard of the guest expiry; and a session
// made for a tombstone is refused. The route and the full check of what is left are
// apps/server/test/privacy/deletion.int.test.ts. Every value is made up.

describe.skipIf(skipDatabaseTests)('deleting an identity (T062, T066)', () => {
  let fixture: AuthFixture;
  const db = () => fixture.database.db;

  beforeAll(async () => {
    fixture = await createAuthFixture();
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  const userRow = async (id: string) => (await db().select().from(user).where(eq(user.id, id)))[0];
  const profileRow = async (id: string) => (await db().select().from(profiles).where(eq(profiles.userId, id)))[0];

  it('runs the callbacks before the transaction, while the identity is still whole', async () => {
    const account = await fixture.newAccount();
    const hooks = createDeletionHooks();
    const seenInCallback: Array<{ profile: boolean; deletedAt: Date | null | undefined }> = [];
    hooks.onUserDeleted('probe', async ({ userId, reason }) => {
      expect(userId).toBe(account.id);
      expect(reason).toBe('requested');
      seenInCallback.push({ profile: (await profileRow(userId)) !== undefined, deletedAt: (await userRow(userId))?.deletedAt });
    });
    const outcome = await deleteIdentity({ db: db(), hooks }, account.id, 'requested');
    expect(outcome.ok).toBe(true);
    expect(seenInCallback).toEqual([{ profile: true, deletedAt: null }]);
    expect((await userRow(account.id))?.deletedAt).toBeInstanceOf(Date);
    expect(await profileRow(account.id)).toBeUndefined();
  });

  it('deletes nothing when a callback fails, and can be asked again', async () => {
    const account = await fixture.newAccount();
    const before = await userRow(account.id);
    const hooks = createDeletionHooks();
    let fail = true;
    hooks.onUserDeleted('flaky', () => {
      if (fail) throw new Error('made-up failure');
    });
    const failure = await deleteIdentity({ db: db(), hooks }, account.id, 'requested').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DeletionHookError);
    expect(await userRow(account.id)).toEqual(before);
    expect(await profileRow(account.id)).toBeDefined();
    expect((await db().select().from(session).where(eq(session.userId, account.id))).length).toBe(1);

    fail = false;
    expect((await deleteIdentity({ db: db(), hooks }, account.id, 'requested')).ok).toBe(true);
  });

  it('answers GONE for an unknown or a deleted identity, without running a callback', async () => {
    const account = await fixture.newAccount();
    const hooks = createDeletionHooks();
    expect((await deleteIdentity({ db: db(), hooks }, account.id, 'requested')).ok).toBe(true);
    let ran = 0;
    hooks.onUserDeleted('counter', () => {
      ran += 1;
    });
    expect(await deleteIdentity({ db: db(), hooks }, account.id, 'requested')).toEqual({ ok: false, code: 'GONE' });
    expect(await deleteIdentity({ db: db(), hooks }, 'made-up-unknown-id', 'requested')).toEqual({ ok: false, code: 'GONE' });
    expect(ran).toBe(0);
  });

  it('two deletions of one identity at the same moment: one deletes, the other finds it gone', async () => {
    const account = await fixture.newAccount();
    const hooks = createDeletionHooks();
    const outcomes = await Promise.all([deleteIdentity({ db: db(), hooks }, account.id, 'requested'), deleteIdentity({ db: db(), hooks }, account.id, 'requested')]);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([{ ok: false, code: 'GONE' }]);
    const holds = await db().select().from(handleHolds).where(eq(handleHolds.releasedBy, account.id));
    expect(holds).toEqual([]);
  });

  it('the guest guard takes only a guest unused for more than 90 days, and checks again inside the transaction', async () => {
    const hooks = createDeletionHooks();
    const old = await fixture.newGuest();
    const recent = await fixture.newGuest();
    const account = await fixture.newAccount();
    await db().update(profiles).set({ lastSeenAt: sql`now() - interval '91 days'` }).where(eq(profiles.userId, old.id));
    await db().update(profiles).set({ lastSeenAt: sql`now() - interval '89 days'` }).where(eq(profiles.userId, recent.id));
    await db().update(profiles).set({ lastSeenAt: sql`now() - interval '200 days'` }).where(eq(profiles.userId, account.id));

    const found = await findUnusedGuests(db(), 1000);
    expect(found).toContain(old.id);
    expect(found).not.toContain(recent.id);
    expect(found).not.toContain(account.id);

    expect(await deleteIdentity({ db: db(), hooks }, recent.id, 'guestExpired', 'unusedGuest')).toEqual({ ok: false, code: 'NOT_ELIGIBLE' });
    expect(await deleteIdentity({ db: db(), hooks }, account.id, 'guestExpired', 'unusedGuest')).toEqual({ ok: false, code: 'NOT_ELIGIBLE' });

    // Used again between the look and the deletion: a callback stands in for that moment.
    const touched = await fixture.newGuest();
    await db().update(profiles).set({ lastSeenAt: sql`now() - interval '91 days'` }).where(eq(profiles.userId, touched.id));
    const racing = createDeletionHooks();
    racing.onUserDeleted('touch', async ({ userId }) => {
      await db().update(profiles).set({ lastSeenAt: sql`now()` }).where(eq(profiles.userId, userId));
    });
    expect(await deleteIdentity({ db: db(), hooks: racing }, touched.id, 'guestExpired', 'unusedGuest')).toEqual({ ok: false, code: 'NOT_ELIGIBLE' });
    expect((await userRow(touched.id))?.deletedAt).toBeNull();

    const outcome = await deleteIdentity({ db: db(), hooks }, old.id, 'guestExpired', 'unusedGuest');
    // A guest handle is not held: no account can take one.
    expect(outcome).toEqual({ ok: true, heldHandle: null });
    expect((await userRow(old.id))?.deletedAt).toBeInstanceOf(Date);
  });

  it('a session of a tombstone, made at the moment of the deletion, is ended on its first use', async () => {
    const account = await fixture.newAccount();
    const [row] = await db().select().from(session).where(eq(session.userId, account.id));
    expect((await deleteIdentity({ db: db(), hooks: createDeletionHooks() }, account.id, 'requested')).ok).toBe(true);
    // The row a sign-in racing the deletion could have written, put back as it was.
    if (row === undefined) throw new Error('no session');
    await db().insert(session).values(row);
    const resolved = await resolveSession(fixture.auth, db(), new Headers({ cookie: account.browser.header() }), { refreshAfterMs: Number.POSITIVE_INFINITY });
    expect(resolved).toMatchObject({ identity: null, ended: true });
    expect(await db().select().from(session).where(eq(session.userId, account.id))).toEqual([]);
  });

  /** Waits until some statement on the scratch database waits for a row lock. */
  const someoneWaitsForALock = async () => {
    for (let waited = 0; waited < 20_000; waited += 25) {
      const [row] = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if ((row?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('nobody waited for the lock');
  };

  it('a password sign-in that overlaps a deletion leaves no session row for the tombstone (review of PR #50, finding 2)', async () => {
    const account = await fixture.newAccount();
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let go!: () => void;
    const mayGo = new Promise<void>((resolve) => {
      go = resolve;
    });
    // The deletion holds the row from before the sign-in writes its session until it commits.
    const deletion = db().transaction(async () => {
      await db().select({ id: user.id }).from(user).where(eq(user.id, account.id)).for('update');
      locked();
      await mayGo;
      expect((await deleteIdentity({ db: db(), hooks: createDeletionHooks() }, account.id, 'requested')).ok).toBe(true);
    });
    await isLocked;
    const signIn = fixture.post(new Browser(), '/sign-in/email', { email: account.email, password: FIXTURE_PASSWORD });
    await someoneWaitsForALock();
    go();
    await deletion;
    const answer = await signIn;
    expect(answer.status).toBe(401);
    expect(answer.headers.getSetCookie().filter((line) => !/max-age=0/i.test(line))).toEqual([]);
    expect(await db().select().from(session).where(eq(session.userId, account.id))).toEqual([]);
  });

  it('the session hooks refuse a tombstone before the insert, and remove a session written for one after it', async () => {
    const gate = createSessionGate(db());
    const live = await fixture.newAccount();
    expect(await gate.before({ userId: live.id })).toBeUndefined();
    expect(await gate.before({ userId: 'made-up-unknown-id' })).toBe(false);
    expect(await gate.before({})).toBe(false);

    const gone = await fixture.newAccount();
    const [row] = await db().select().from(session).where(eq(session.userId, gone.id));
    if (row === undefined) throw new Error('no session');
    expect((await deleteIdentity({ db: db(), hooks: createDeletionHooks() }, gone.id, 'requested')).ok).toBe(true);
    expect(await gate.before({ userId: gone.id })).toBe(false);

    // A session written between the first look and a deletion's commit, as the insert would leave it.
    await db().insert(session).values(row);
    await gate.after({ id: row.id, userId: gone.id });
    expect(await db().select().from(session).where(eq(session.userId, gone.id))).toEqual([]);

    // A live identity's session stays.
    const [kept] = await db().select().from(session).where(eq(session.userId, live.id));
    if (kept === undefined) throw new Error('no session');
    await gate.after({ id: kept.id, userId: live.id });
    expect(await db().select().from(session).where(eq(session.userId, live.id))).toHaveLength(1);
  });

  it('counts a sign-in as recent for 5 minutes', () => {
    const now = Date.UTC(2026, 11, 17, 12, 0, 0);
    expect(REAUTH_WINDOW_MS).toBe(300_000);
    expect(isRecentSignIn(new Date(now), now)).toBe(true);
    expect(isRecentSignIn(new Date(now - 300_000), now)).toBe(true);
    expect(isRecentSignIn(new Date(now - 300_001), now)).toBe(false);
    expect(isRecentSignIn(new Date(now - 24 * 3_600_000), now)).toBe(false);
  });
});
