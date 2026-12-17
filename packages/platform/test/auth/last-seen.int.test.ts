import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLastSeenTracker, LAST_SEEN_INTERVAL_MS } from '../../src/auth/index.ts';
import { createAuthFixture, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// T025: `profiles.last_seen_at` is written at most once an hour per session, proven by counting
// the statements the tracker sends and the writes the row receives. The clock is the test's.

const MINUTE = 60_000;

describe.skipIf(skipDatabaseTests)('last seen (T025)', () => {
  let fixture: AuthFixture;
  let db: Database;
  /** Update statements sent through `counted`. */
  let statements = 0;
  let counted: Database;

  beforeAll(async () => {
    fixture = await createAuthFixture();
    db = fixture.database.db;
    counted = new Proxy(db, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === 'update') {
          return (...args: unknown[]) => {
            statements += 1;
            return (value as (...inner: unknown[]) => unknown).apply(target, args);
          };
        }
        return typeof value === 'function' ? (value as (...inner: unknown[]) => unknown).bind(target) : value;
      },
    });
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  /** The transaction that last wrote the row, and the stored time. A write of any kind changes `xmin`. */
  async function rowOf(userId: string): Promise<{ xmin: string; lastSeenAt: Date }> {
    const [row] = await db.select({ xmin: sql<string>`xmin::text`, lastSeenAt: profiles.lastSeenAt }).from(profiles).where(eq(profiles.userId, userId));
    if (row === undefined) throw new Error('no profile');
    return row;
  }

  const backdate = (userId: string, minutes: number) =>
    db.update(profiles).set({ lastSeenAt: sql`now() - make_interval(secs => ${minutes * 60})` }).where(eq(profiles.userId, userId));

  it('is one hour', () => {
    expect(LAST_SEEN_INTERVAL_MS).toBe(60 * MINUTE);
  });

  it('a request inside the hour does no write, and after the first look not even a statement', async () => {
    const guest = await fixture.newGuest();
    let clock = 1_000_000;
    const tracker = createLastSeenTracker({ db: counted, now: () => clock });
    const before = await rowOf(guest.id);
    statements = 0;

    // The first look of this process: one statement, which finds the row fresh and writes nothing.
    expect(await tracker.touch('session-1', guest.id)).toBe(false);
    expect(statements).toBe(1);
    for (let i = 0; i < 50; i += 1) {
      clock += MINUTE;
      expect(await tracker.touch('session-1', guest.id)).toBe(false);
    }
    expect(clock - 1_000_000).toBeLessThan(LAST_SEEN_INTERVAL_MS);
    expect(statements).toBe(1);
    expect(await rowOf(guest.id)).toEqual(before);
  });

  it('writes at most once an hour for a session in steady use: 2 writes in 3 hours of requests every minute', async () => {
    const guest = await fixture.newGuest();
    let clock = 5_000_000;
    const tracker = createLastSeenTracker({ db: counted, now: () => clock });
    statements = 0;
    const writesAt: number[] = [];
    let lastWriteMinute = 0;
    for (let minute = 1; minute <= 180; minute += 1) {
      clock += MINUTE;
      // The database's clock does not move with the test's, so the row is aged by hand to what
      // it would hold: the time since the last write (half a minute more, to stay off the edge).
      // One round trip a minute: the statement that ages the row also tells which transaction
      // wrote it last.
      const [aged] = await backdate(guest.id, minute - lastWriteMinute + 0.5).returning({ xmin: sql<string>`xmin::text` });
      const sent = statements;
      const wrote = await tracker.touch('session-steady', guest.id);
      // Without a statement nothing can have been written, so the row is read only after one.
      if (statements === sent) {
        expect(wrote).toBe(false);
        continue;
      }
      expect((await rowOf(guest.id)).xmin !== aged?.xmin).toBe(wrote);
      if (wrote) {
        writesAt.push(minute);
        lastWriteMinute = minute;
      }
    }
    // Looked at minute 1 (fresh, no write), then once an hour.
    expect(writesAt).toEqual([61, 121]);
    expect(statements).toBe(3);
  }, 60_000);

  it('a write that was started before a transaction opened is not part of it', async () => {
    // The server starts the write without waiting for it and goes on to the route (review of
    // PR #35, finding 6). A route that then opens a transaction and rolls it back must not take
    // the write with it, even though the write is still on its way when the transaction opens.
    const guest = await fixture.newGuest();
    await backdate(guest.id, 120);
    const stale = await rowOf(guest.id);
    // The handle that follows an open transaction, as the server's tracker has it.
    const tracker = createLastSeenTracker({ db, now: () => 1 });
    const pending = tracker.touch('session-before-transaction', guest.id);
    await expect(
      fixture.database.transaction(async () => {
        expect(fixture.database.inTransaction()).toBe(true);
        expect(await pending).toBe(true);
        throw new Error('rolled back in a test');
      }),
    ).rejects.toThrow('rolled back in a test');
    const written = await rowOf(guest.id);
    expect(written.xmin).not.toBe(stale.xmin);
    expect(Math.abs(Date.now() - written.lastSeenAt.getTime())).toBeLessThan(MINUTE);
  });

  it('looks again once the hour has passed, and writes when the stored time is more than an hour old', async () => {
    const guest = await fixture.newGuest();
    let clock = 9_000_000;
    const tracker = createLastSeenTracker({ db: counted, now: () => clock });
    expect(await tracker.touch('session-2', guest.id)).toBe(false);

    await backdate(guest.id, 61);
    const stale = await rowOf(guest.id);
    statements = 0;
    // Still inside this process's hour for the session: nothing is sent.
    clock += 59 * MINUTE;
    expect(await tracker.touch('session-2', guest.id)).toBe(false);
    expect(statements).toBe(0);
    expect(await rowOf(guest.id)).toEqual(stale);

    clock += 2 * MINUTE;
    expect(await tracker.touch('session-2', guest.id)).toBe(true);
    expect(statements).toBe(1);
    const written = await rowOf(guest.id);
    expect(written.xmin).not.toBe(stale.xmin);
    expect(Math.abs(Date.now() - written.lastSeenAt.getTime())).toBeLessThan(MINUTE);

    for (let i = 0; i < 20; i += 1) {
      clock += MINUTE;
      expect(await tracker.touch('session-2', guest.id)).toBe(false);
    }
    expect(statements).toBe(1);
    expect(await rowOf(guest.id)).toEqual(written);
  });

  it('two sessions of one identity, and two server processes, write the row once between them', async () => {
    const guest = await fixture.newGuest();
    await backdate(guest.id, 120);
    const stale = await rowOf(guest.id);
    const first = createLastSeenTracker({ db: counted, now: () => 1 });
    const second = createLastSeenTracker({ db: counted, now: () => 1 });
    statements = 0;

    const results = await Promise.all([
      first.touch('session-a', guest.id),
      first.touch('session-b', guest.id),
      second.touch('session-a', guest.id),
      second.touch('session-b', guest.id),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(statements).toBe(4);
    const written = await rowOf(guest.id);
    expect(written.xmin).not.toBe(stale.xmin);

    expect(await first.touch('session-a', guest.id)).toBe(false);
    expect(await second.touch('session-b', guest.id)).toBe(false);
    expect(statements).toBe(4);
    expect(await rowOf(guest.id)).toEqual(written);
  });

  it('requests of one session that arrive together send one statement', async () => {
    const guest = await fixture.newGuest();
    await backdate(guest.id, 120);
    const tracker = createLastSeenTracker({ db: counted, now: () => 1 });
    statements = 0;
    const results = await Promise.all(Array.from({ length: 8 }, () => tracker.touch('session-burst', guest.id)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(statements).toBe(1);
  });

  it('touches only the identity it is given', async () => {
    const guest = await fixture.newGuest();
    const other = await fixture.newGuest();
    await backdate(guest.id, 120);
    await backdate(other.id, 120);
    const otherBefore = await rowOf(other.id);
    expect(await createLastSeenTracker({ db: counted, now: () => 1 }).touch('session-own', guest.id)).toBe(true);
    expect(await rowOf(other.id)).toEqual(otherBefore);
  });

  it('writes nothing for an identity without a profile', async () => {
    // An account between a provider sign-up and choosing its handle has none; here it is taken away.
    const account = await fixture.newAccount();
    await db.delete(profiles).where(eq(profiles.userId, account.id));
    expect(await createLastSeenTracker({ db: counted, now: () => 1 }).touch('session-none', account.id)).toBe(false);
    expect(await db.select().from(profiles).where(eq(profiles.userId, account.id))).toHaveLength(0);
  });

  it('remembers a bounded number of sessions, forgetting the oldest', async () => {
    const guest = await fixture.newGuest();
    const tracker = createLastSeenTracker({ db: counted, now: () => 1, maxSessions: 2 });
    statements = 0;
    await tracker.touch('s1', guest.id);
    await tracker.touch('s2', guest.id);
    await tracker.touch('s3', guest.id);
    expect(statements).toBe(3);
    // s2 and s3 are remembered; s1 was forgotten and is looked at again, which still writes nothing.
    await tracker.touch('s3', guest.id);
    await tracker.touch('s2', guest.id);
    expect(statements).toBe(3);
    const before = await rowOf(guest.id);
    expect(await tracker.touch('s1', guest.id)).toBe(false);
    expect(statements).toBe(4);
    expect(await rowOf(guest.id)).toEqual(before);
  });

  it('tries again on the next request when the statement failed', async () => {
    const guest = await fixture.newGuest();
    await backdate(guest.id, 120);
    let fail = true;
    const flaky = new Proxy(db, {
      get(target, property) {
        if (property === 'update' && fail) {
          return () => {
            throw new Error('made-up failure');
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...inner: unknown[]) => unknown).bind(target) : value;
      },
    });
    const tracker = createLastSeenTracker({ db: flaky, now: () => 1 });
    await expect(tracker.touch('session-flaky', guest.id)).rejects.toThrow();
    fail = false;
    expect(await tracker.touch('session-flaky', guest.id)).toBe(true);
  });
});
