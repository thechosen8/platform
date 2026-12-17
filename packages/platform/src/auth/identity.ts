import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { isPlaceholderEmail } from './placeholder.ts';
import type { SessionIdentity } from './session.ts';

/** A handle may change again this long after its last change (spec FR-021); the change itself is T049. */
export const HANDLE_CHANGE_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

/** What an identity may know about itself (contracts/http-api.md section 2, `GET /api/me`). Never an address. */
export interface OwnIdentity {
  readonly userId: string;
  /** Null for an identity without a profile yet: an account between a provider sign-up and choosing its handle. */
  readonly handle: string | null;
  readonly displayName: string | null;
  readonly isGuest: boolean;
  /** False while the address is a placeholder, which means "no email" (research.md D5). */
  readonly emailVerified: boolean;
  /** What rated play asks for (spec FR-017): an account, not a guest, whose address is verified or which a provider vouched for. */
  readonly verified: boolean;
  readonly avatarSeed: string;
  /** The join date: the profile's, or the user's while there is no profile. */
  readonly createdAt: Date;
  /** Null when the handle has never been changed. */
  readonly handleChangeAllowedAt: Date | null;
}

/**
 * The identity of a session, for that session's own eyes. The profile is read by the user id the
 * session was resolved to and by nothing else, so no input of a request can name another identity.
 */
export async function readOwnIdentity(db: Database, session: SessionIdentity): Promise<OwnIdentity> {
  const [profile] = await db
    .select({
      handle: profiles.handle,
      displayName: profiles.displayName,
      avatarSeed: profiles.avatarSeed,
      handleChangedAt: profiles.handleChangedAt,
      createdAt: profiles.createdAt,
    })
    .from(profiles)
    .where(eq(profiles.userId, session.userId));
  const changedAt = profile?.handleChangedAt ?? null;
  return {
    userId: session.userId,
    handle: profile?.handle ?? null,
    displayName: profile?.displayName ?? null,
    isGuest: session.isGuest,
    emailVerified: session.emailVerified && !isPlaceholderEmail(session.email),
    verified: !session.isGuest && session.emailVerified,
    avatarSeed: profile?.avatarSeed ?? session.userId,
    createdAt: profile?.createdAt ?? session.userCreatedAt,
    handleChangeAllowedAt: changedAt === null ? null : new Date(changedAt.getTime() + HANDLE_CHANGE_INTERVAL_MS),
  };
}
