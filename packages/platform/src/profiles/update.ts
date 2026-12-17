import type { Database } from '@chosen8/db/client';
import { handleHolds, profiles, user } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { checkHandleClaim, isHandleCollision } from '../auth/handle-claim.ts';
import { HANDLE_CHANGE_INTERVAL_MS } from '../auth/identity.ts';
import { handleKey } from '../handles/format.ts';
import { isGuestHandle } from '../handles/guest.ts';
import { createHandleHold } from '../handles/holds.ts';
import { checkDisplayName } from './display-name.ts';

// An account changes its own handle and display name (spec FR-020, FR-021, FR-022; tasks T049;
// contracts/http-api.md section 2, `PATCH /api/me/profile`).
//
// - Only the profile of the identity the caller names is read or written, and the server names
//   the one its session middleware found; nothing of a request's body can name another.
// - Everything is checked before anything is written, and one transaction writes it all. The
//   profile row is locked first, so two changes of one account at the same moment come one after
//   the other and the second sees the first's date: the 30 days cannot be got round by asking
//   twice at once.
// - A handle may change once every 30 days, counted on the database's clock from the last change.
//   The handle an account chooses in place of its generated guest handle (a guest upgraded by a
//   provider, sent to `/welcome`) is a first choice, not a change (spec edge case): it starts no
//   30 days and holds nothing.
// - The handle given up is held for 90 days in `handle_holds`, naming the identity that gave it up:
//   that identity may take it back, nobody else may (FR-021). A change of letter case only gives
//   nothing up and holds nothing, but counts as a change.
// - Two accounts claiming one handle at the same moment: the unique index on `lower(handle)`
//   decides, and the loser is told it is taken.

export interface ProfileChange {
  /** The new handle, exactly as typed. Left out, the handle stays. */
  readonly handle?: unknown;
  /** The new display name; null clears it. Left out, it stays. */
  readonly displayName?: unknown;
}

export interface OwnProfile {
  readonly handle: string;
  readonly displayName: string | null;
  readonly handleChangedAt: Date | null;
  /** Null when the handle has never been changed. */
  readonly handleChangeAllowedAt: Date | null;
}

export type ProfileChangeOutcome =
  | { readonly ok: true; readonly profile: OwnProfile }
  | { readonly ok: false; readonly code: 'NO_PROFILE' | 'HANDLE_INVALID' | 'HANDLE_TAKEN' | 'DISPLAY_NAME_INVALID' }
  | { readonly ok: false; readonly code: 'HANDLE_CHANGE_TOO_SOON'; readonly allowedAt: Date };

/** A refusal carried out of the transaction, so that nothing of it stays. */
class Refused {
  readonly outcome: ProfileChangeOutcome;
  constructor(outcome: ProfileChangeOutcome) {
    this.outcome = outcome;
  }
}

/**
 * Changes the handle and the display name of `userId`'s own profile. Only an account's: the
 * caller refuses a guest before it gets here, and a guest's row is refused here as well.
 */
export async function changeOwnProfile(db: Database, userId: string, change: ProfileChange): Promise<ProfileChangeOutcome> {
  // The display name is checked before anything is read.
  let displayName: { readonly value: string | null } | null = null;
  if (change.displayName !== undefined) {
    if (change.displayName === null) displayName = { value: null };
    else {
      const checked = checkDisplayName(change.displayName);
      if (!checked.ok) return { ok: false, code: 'DISPLAY_NAME_INVALID' };
      displayName = { value: checked.displayName };
    }
  }
  if (change.handle !== undefined && typeof change.handle !== 'string') return { ok: false, code: 'HANDLE_INVALID' };
  const wantedHandle = change.handle as string | undefined;

  try {
    return await db.transaction(async () => {
      const [current] = await db
        .select({
          handle: profiles.handle,
          displayName: profiles.displayName,
          isGuest: profiles.isGuest,
          handleChangedAt: profiles.handleChangedAt,
          isAnonymous: user.isAnonymous,
          deletedAt: user.deletedAt,
          now: sql<Date>`now()`.mapWith((value: unknown) => new Date(value as string)),
        })
        .from(profiles)
        .innerJoin(user, eq(user.id, profiles.userId))
        .where(eq(profiles.userId, userId))
        .for('update', { of: profiles });
      if (current === undefined || current.isGuest || current.isAnonymous === true || current.deletedAt !== null) {
        throw new Refused({ ok: false, code: 'NO_PROFILE' });
      }
      const now = current.now;

      const changes: { handle?: string; handleChangedAt?: Date; displayName?: string | null } = {};
      let released: string | null = null;
      if (wantedHandle !== undefined && wantedHandle !== current.handle) {
        const firstChoice = isGuestHandle(current.handle);
        if (!firstChoice && current.handleChangedAt !== null) {
          const allowedAt = new Date(current.handleChangedAt.getTime() + HANDLE_CHANGE_INTERVAL_MS);
          if (now.getTime() < allowedAt.getTime()) throw new Refused({ ok: false, code: 'HANDLE_CHANGE_TOO_SOON', allowedAt });
        }
        const claim = await checkHandleClaim(db, wantedHandle, userId);
        if (!claim.ok) throw new Refused({ ok: false, code: claim.reason === 'invalid' || claim.reason === 'reserved' ? 'HANDLE_INVALID' : 'HANDLE_TAKEN' });
        changes.handle = claim.handle;
        if (!firstChoice) {
          changes.handleChangedAt = now;
          if (handleKey(current.handle) !== claim.handleLower) released = current.handle;
        }
      }
      if (displayName !== null) changes.displayName = displayName.value;

      if (Object.keys(changes).length > 0) {
        try {
          // In a savepoint, so a handle taken at this moment ends only this write.
          await db.transaction(async () => {
            await db.update(profiles).set(changes).where(eq(profiles.userId, userId));
          });
        } catch (error) {
          if (isHandleCollision(error)) throw new Refused({ ok: false, code: 'HANDLE_TAKEN' });
          throw error;
        }
      }
      if (changes.handle !== undefined) {
        // The handle now taken needs no hold: being taken keeps it from others. An old hold on it
        // (the owner taking back their own, or one run out) goes.
        await db.delete(handleHolds).where(eq(handleHolds.handleLower, handleKey(changes.handle)));
      }
      if (released !== null) {
        const hold = createHandleHold(released, { reason: 'changed', releasedBy: userId }, now);
        await db
          .insert(handleHolds)
          .values(hold)
          .onConflictDoUpdate({ target: handleHolds.handleLower, set: { heldUntil: hold.heldUntil, reason: hold.reason, releasedBy: hold.releasedBy } });
      }

      const handleChangedAt = changes.handleChangedAt ?? current.handleChangedAt;
      return {
        ok: true as const,
        profile: {
          handle: changes.handle ?? current.handle,
          displayName: displayName === null ? current.displayName : displayName.value,
          handleChangedAt,
          handleChangeAllowedAt: handleChangedAt === null ? null : new Date(handleChangedAt.getTime() + HANDLE_CHANGE_INTERVAL_MS),
        },
      };
    });
  } catch (error) {
    if (error instanceof Refused) return error.outcome;
    throw error;
  }
}
