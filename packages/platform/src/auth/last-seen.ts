import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { and, eq, lt, sql } from 'drizzle-orm';

/** `profiles.last_seen_at` is written at most this often (tasks T025). */
export const LAST_SEEN_INTERVAL_MS = 60 * 60 * 1000;
/** Sessions this process remembers having looked at; the oldest are forgotten beyond it. */
export const LAST_SEEN_MAX_SESSIONS = 10_000;

export interface LastSeenOptions {
  readonly db: Database;
  readonly now?: (() => number) | undefined;
  readonly intervalMs?: number | undefined;
  readonly maxSessions?: number | undefined;
}

export interface LastSeenTracker {
  /**
   * Notes that the session's identity was seen now. Resolves true when it wrote
   * `profiles.last_seen_at`, false when it did not.
   */
  touch(sessionId: string, userId: string): Promise<boolean>;
}

/**
 * Keeps `profiles.last_seen_at` (which drives the removal of guests unused for 90 days, spec
 * FR-005) without a write on every request:
 *
 * - this process remembers when it last looked for each session, and inside the hour after that
 *   it does nothing at all for that session, not even a query;
 * - when it does look, the update carries the condition that the stored time is more than an hour
 *   old, so several sessions of one identity, several server processes and a restart together
 *   still write the row at most once an hour.
 *
 * The stored time can therefore be up to two hours behind the last request, which the 90 days do
 * not notice. The comparison runs on the database's clock, the one that wrote the row.
 */
export function createLastSeenTracker(options: LastSeenOptions): LastSeenTracker {
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? LAST_SEEN_INTERVAL_MS;
  const maxSessions = options.maxSessions ?? LAST_SEEN_MAX_SESSIONS;
  /** Session id to the time this process last looked; in the order the entries were written. */
  const looked = new Map<string, number>();

  return {
    async touch(sessionId, userId) {
      const at = now();
      const last = looked.get(sessionId);
      if (last !== undefined && at - last < intervalMs) return false;
      // Noted before the query: requests of one session arriving together make one query, not many.
      looked.delete(sessionId);
      looked.set(sessionId, at);
      while (looked.size > maxSessions) {
        const oldest = looked.keys().next();
        if (oldest.done === true) break;
        looked.delete(oldest.value);
      }
      try {
        const written = await options.db
          .update(profiles)
          .set({ lastSeenAt: sql`now()` })
          .where(and(eq(profiles.userId, userId), lt(profiles.lastSeenAt, sql`now() - make_interval(secs => ${intervalMs / 1000})`)))
          .returning({ userId: profiles.userId });
        return written.length > 0;
      } catch (error) {
        // Not noted after all, so the next request tries again.
        if (looked.get(sessionId) === at) looked.delete(sessionId);
        throw error;
      }
    },
  };
}
