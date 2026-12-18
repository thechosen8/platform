import type { Database } from '@chosen8/db/client';
import { session, user } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';

// No session for a tombstone (spec SC-008, research.md D3; review of PR #50, finding 2).
//
// A sign-in reads the user and checks the password before it writes the session, so a deletion
// can commit in between. The deletion locks the `user` row `for update` first
// (../privacy/delete.ts), and these two hooks of the library's session insert close the gap:
//
// - before the insert, the user row is read under a share lock: a deletion in progress is waited
//   for, and a tombstone (or a user that is gone) is refused, so no row is written;
// - after the insert, the row is read again under a share lock: a deletion that committed between
//   the first read and the insert is seen there, and the session just written is removed. The
//   insert itself waits for a deletion in progress (its foreign key takes a key-share lock on the
//   same row), so the second read never misses one.
//
// `resolveSession` also ends any session of a tombstone on its first use (./session.ts).

async function isLiveUser(db: Database, userId: string): Promise<boolean> {
  const [row] = await db.select({ deletedAt: user.deletedAt }).from(user).where(eq(user.id, userId)).for('share');
  return row !== undefined && row.deletedAt === null;
}

export interface SessionGate {
  /** `databaseHooks.session.create.before`: false refuses the session, and nothing is written. */
  before(candidate: Record<string, unknown>): Promise<false | undefined>;
  /** `databaseHooks.session.create.after`: removes a session written for a tombstone. */
  after(created: Record<string, unknown> | null): Promise<void>;
}

export function createSessionGate(db: Database): SessionGate {
  return {
    async before(candidate) {
      const userId = candidate['userId'];
      if (typeof userId !== 'string') return false;
      return (await isLiveUser(db, userId)) ? undefined : false;
    },
    async after(created) {
      const userId = created?.['userId'];
      const id = created?.['id'];
      if (typeof userId !== 'string' || typeof id !== 'string') return;
      if (await isLiveUser(db, userId)) return;
      await db.delete(session).where(eq(session.id, id));
    },
  };
}
