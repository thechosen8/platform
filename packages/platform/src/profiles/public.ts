import type { Database } from '@chosen8/db/client';
import { profiles, user } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { handleKey, isHandleFormat } from '../handles/format.ts';

// What anyone on the web may read about a player (spec FR-022, FR-023; contracts/http-api.md
// section 2, `GET /api/profiles/:handle`).
//
// The answer is built field by field from an allow-list. Nothing else of the `profiles` or the
// `user` row is read into it: never the address, the sessions, the guest flag, the terms or age
// fields, `last_seen_at`, or the user id. A guest, a deleted identity and a handle nobody has are
// one answer, "not found", so the profile route cannot tell them apart.

/** The public face of an account. Later features add their parts under `sections` (FR-025). */
export interface PublicProfile {
  /** As the player chose it; the address of the page uses this form. */
  readonly handle: string;
  readonly displayName: string | null;
  readonly avatarSeed: string;
  /** The join date. */
  readonly createdAt: Date;
  /** What rated play asks for (spec FR-017): an account whose address is confirmed, or which a provider vouched for. */
  readonly verified: boolean;
}

/**
 * The public profile of the account that holds `handle` in any letter case, or null when there
 * is none to show: a value that is not a handle, a handle nobody has, a guest's, or a deleted
 * identity's.
 */
export async function readPublicProfile(db: Database, handle: string): Promise<PublicProfile | null> {
  if (!isHandleFormat(handle)) return null;
  const [row] = await db
    .select({
      handle: profiles.handle,
      displayName: profiles.displayName,
      avatarSeed: profiles.avatarSeed,
      createdAt: profiles.createdAt,
      emailVerified: user.emailVerified,
      // Read to decide whether there is a profile to show; never part of the answer.
      isGuest: profiles.isGuest,
      isAnonymous: user.isAnonymous,
      deletedAt: user.deletedAt,
    })
    .from(profiles)
    .innerJoin(user, eq(user.id, profiles.userId))
    .where(sql`lower(${profiles.handle}) = ${handleKey(handle)}`);
  if (row === undefined || row.isGuest || row.isAnonymous === true || row.deletedAt !== null) return null;
  return {
    handle: row.handle,
    displayName: row.displayName,
    avatarSeed: row.avatarSeed,
    createdAt: row.createdAt,
    verified: row.emailVerified,
  };
}
