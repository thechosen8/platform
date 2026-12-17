import type { Database } from '@chosen8/db/client';
import { account, handleHolds, profiles, session, user, verification } from '@chosen8/db/schema';
import { and, eq, like, lt, sql } from 'drizzle-orm';
import { endEmailLinks, endResetLinks } from '../auth/email-links.ts';
import { placeholderEmail } from '../auth/placeholder.ts';
import { isGuestHandle } from '../handles/guest.ts';
import { createHandleHold } from '../handles/holds.ts';
import type { DeletionHooks, DeletionReason } from './hooks.ts';

// Deleting an identity (spec FR-005, FR-027, FR-028; tasks T062; research R7, D3).
//
// The `user` row stays, as a tombstone: other features' records (finished matches, ratings) refer
// to its id, and must stay intact (constitution V). Everything personal goes, in one transaction:
//
// - every session, so every device is signed out at once;
// - every sign-in method (`account`), the password hash and the provider links with it;
// - every pending link in `verification`: the platform's email links and the library's reset links;
// - on `user`: the address becomes `deleted-<user id in lower case>@placeholder.invalid` (unique,
//   lower case as the column requires, and "no email" everywhere, research.md D5), the name an
//   empty string, the picture null, `email_verified` false, and `deleted_at` is set. The real
//   address is free for a new sign-up at once;
// - the `profiles` row, so the profile is "not found";
// - the handle is held for everyone for 90 days (`handle_holds`, reason `deleted`, FR-021). A guest
//   handle is not held: no account can take a `guest-` handle, so the hold would keep nobody out;
// - the identity's earlier handles, held because it changed them, stay held for everyone until
//   their date, but no longer name it (`reason = 'deleted'`, `released_by` null).
//
// The library's own delete route is not used: it removes the row (research A3, D3).
//
// The tombstone's id is never shown again: any later view that names the identity (a profile,
// match history, a leaderboard) shows a deleted player (ruling on PR #47, 2026-12-17). Callbacks
// registered with `onUserDeleted` (./hooks.ts) run before the transaction, so a feature that holds
// the identity somewhere live (a seat in a running match) lets go of it first.

/** How long a guest may go unused before it is deleted (spec FR-005). */
export const GUEST_UNUSED_DAYS = 90;

/** A deletion asks for a sign-in at most this old (spec FR-027). */
export const REAUTH_WINDOW_MS = 5 * 60 * 1000;

/**
 * True when the session was made within the last 5 minutes (spec FR-027, research.md D3).
 * Entering the password again, or going through the provider again, signs in and makes a new
 * session, so one rule covers every sign-in method. A refresh does not change when a session was
 * made, so a session in use for longer is not "recent".
 */
export function isRecentSignIn(sessionCreatedAt: Date, nowMs: number): boolean {
  return nowMs - sessionCreatedAt.getTime() <= REAUTH_WINDOW_MS;
}

/** Which identities a deletion may remove: any, or only a guest still unused for 90 days. */
export type DeletionGuard = 'none' | 'unusedGuest';

export type DeletionOutcome =
  | {
      readonly ok: true;
      /** The handle now held for 90 days, or null (a guest, or an identity without a profile). */
      readonly heldHandle: string | null;
    }
  /**
   * `GONE`: no such identity, or it is deleted already. `NOT_ELIGIBLE`: the guard refused (the
   * guest was used again, or is an account by now). Nothing was changed, and no callback ran.
   */
  | { readonly ok: false; readonly code: 'GONE' | 'NOT_ELIGIBLE' };

export interface DeletionDeps {
  /** The handle of `@chosen8/db/client`; the deletion opens its own transaction on it. */
  readonly db: Database;
  readonly hooks: DeletionHooks;
}

/** A refusal carried out of the transaction, so that it rolls back. */
class Refused {
  readonly code: 'GONE' | 'NOT_ELIGIBLE';
  constructor(code: 'GONE' | 'NOT_ELIGIBLE') {
    this.code = code;
  }
}

/** The database's time when the identity may be deleted under `guard`, else why not; locked with `lock`. */
async function eligible(db: Database, userId: string, guard: DeletionGuard, lock: boolean): Promise<Date | 'GONE' | 'NOT_ELIGIBLE'> {
  const query = db
    .select({
      deletedAt: user.deletedAt,
      isAnonymous: user.isAnonymous,
      unused: sql<boolean | null>`${profiles.lastSeenAt} < now() - make_interval(days => ${GUEST_UNUSED_DAYS})`,
      now: sql<Date>`now()`.mapWith((value: unknown) => new Date(value as string)),
    })
    .from(user)
    .leftJoin(profiles, eq(profiles.userId, user.id))
    .where(eq(user.id, userId));
  const [row] = lock ? await query.for('update', { of: user }) : await query;
  if (row === undefined || row.deletedAt !== null) return 'GONE';
  if (guard === 'unusedGuest' && (row.isAnonymous !== true || row.unused !== true)) return 'NOT_ELIGIBLE';
  return row.now;
}

/**
 * Deletes the identity `userId` (see the top of this file). The callbacks run first; when one
 * fails, a `DeletionHookError` is thrown and nothing is deleted. An identity that is gone already,
 * or that `guard` does not allow, is answered without running a callback.
 */
export async function deleteIdentity(deps: DeletionDeps, userId: string, reason: DeletionReason, guard: DeletionGuard = 'none'): Promise<DeletionOutcome> {
  const { db } = deps;
  const before = await eligible(db, userId, guard, false);
  if (!(before instanceof Date)) return { ok: false, code: before };

  await deps.hooks.run({ userId, reason });

  try {
    return await db.transaction(async () => {
      // Locked first: an upgrade, an email link or a second deletion of the same identity waits,
      // and so does a session being made for it (the library's session hook takes a share lock on
      // this row and refuses a tombstone, packages/platform/src/auth/index.ts).
      const releasedAt = await eligible(db, userId, guard, true);
      if (!(releasedAt instanceof Date)) throw new Refused(releasedAt);

      await db.delete(session).where(eq(session.userId, userId));
      await db.delete(account).where(eq(account.userId, userId));
      await endEmailLinks(db, userId);
      await endResetLinks(db, userId);
      // Any email link of the identity the pointer no longer names (none should be left; this
      // makes sure no row with its id or address stays behind).
      await db
        .delete(verification)
        .where(and(like(verification.identifier, 'c8-email-link:%'), sql`position(${`"userId":${JSON.stringify(userId)}`} in ${verification.value}) > 0`));

      const [profile] = await db.delete(profiles).where(eq(profiles.userId, userId)).returning({ handle: profiles.handle });

      await db
        .update(user)
        .set({ email: placeholderEmail('deleted', userId), name: '', image: null, emailVerified: false, deletedAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(user.id, userId));

      // Handles it gave up by changing them stay held for everyone until their date.
      await db.update(handleHolds).set({ reason: 'deleted', releasedBy: null }).where(eq(handleHolds.releasedBy, userId));

      let heldHandle: string | null = null;
      if (profile !== undefined && !isGuestHandle(profile.handle)) {
        const hold = createHandleHold(profile.handle, { reason: 'deleted' }, releasedAt);
        await db
          .insert(handleHolds)
          .values(hold)
          .onConflictDoUpdate({ target: handleHolds.handleLower, set: { heldUntil: hold.heldUntil, reason: hold.reason, releasedBy: hold.releasedBy } });
        heldHandle = profile.handle;
      }
      return { ok: true as const, heldHandle };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code };
    throw error;
  }
}

/**
 * The guests unused for 90 days (spec FR-005), oldest first, at most `limit`: a guest identity
 * (`user.is_anonymous`), not deleted, whose `profiles.last_seen_at` is more than 90 days old on
 * the database's clock. A guest who signed in to an existing account instead of upgrading is one
 * of them once its own identity has gone unused that long (research.md D1).
 */
export async function findUnusedGuests(db: Database, limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .innerJoin(profiles, eq(profiles.userId, user.id))
    .where(
      and(
        eq(user.isAnonymous, true),
        sql`${user.deletedAt} is null`,
        lt(profiles.lastSeenAt, sql`now() - make_interval(days => ${GUEST_UNUSED_DAYS})`),
      ),
    )
    .orderBy(profiles.lastSeenAt)
    .limit(limit);
  return rows.map((row) => row.id);
}
