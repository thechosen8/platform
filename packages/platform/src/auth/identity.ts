import type { Database } from '@chosen8/db/client';
import { profiles, session as sessionTable, user } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { isPlaceholderEmail, realEmailOrNull } from './placeholder.ts';
import { ACCOUNT_SESSION_IDLE_MS, type SessionIdentity } from './session.ts';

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

/** What an identity may know about its own account, for its settings page. */
export interface OwnAccount {
  /** The account's address; null for a guest and for an account without one (research.md D5). */
  readonly email: string | null;
  readonly emailVerified: boolean;
}

/** The address of the session's own account, for that session's own eyes. A placeholder is never returned. */
export function readOwnAccount(session: SessionIdentity): OwnAccount {
  const email = realEmailOrNull(session.email);
  return { email, emailVerified: email !== null && session.emailVerified };
}

/** One signed-in device, as its owner may see it. Never the session's token or its id. */
export interface OwnSession {
  /** True for the session that asked. */
  readonly current: boolean;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
  /** The client address the session was made from, in the stored form (an IPv6 address as its /64). */
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

/**
 * The live sessions of the identity that asks (spec FR-015): the one that asked first, then the
 * most recently used. Read by the user id the session was resolved to and by nothing else. A
 * session that has run out, or an account's that has gone unused for 30 days (research.md D6),
 * is not listed: it no longer signs anyone in.
 */
export async function listOwnSessions(db: Database, session: SessionIdentity, now: number = Date.now()): Promise<OwnSession[]> {
  const rows = await db
    .select({
      id: sessionTable.id,
      createdAt: sessionTable.createdAt,
      updatedAt: sessionTable.updatedAt,
      expiresAt: sessionTable.expiresAt,
      ipAddress: sessionTable.ipAddress,
      userAgent: sessionTable.userAgent,
    })
    .from(sessionTable)
    .where(eq(sessionTable.userId, session.userId));
  return rows
    .filter((row) => row.expiresAt.getTime() > now && (session.isGuest || now - row.updatedAt.getTime() <= ACCOUNT_SESSION_IDLE_MS))
    .map((row) => ({
      current: row.id === session.sessionId,
      createdAt: row.createdAt,
      lastUsedAt: row.updatedAt,
      ipAddress: row.ipAddress === null || row.ipAddress === '' ? null : row.ipAddress,
      userAgent: row.userAgent === null || row.userAgent === '' ? null : row.userAgent,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
}

/**
 * The name under which failed sign-in attempts on an account are counted (tasks T037): the
 * user id when the address has an account, the address in lower case when it has none, never the
 * address as typed, so `Victim@x` and `victim@x` are one bucket. Both cases cost one lookup, and
 * the caller treats them alike, so the limit says nothing about which it was. Null for a value
 * that cannot be an address; such an attempt is counted by client address only.
 */
export async function signInLimitSubject(db: Database, email: unknown): Promise<string | null> {
  if (typeof email !== 'string' || email.length === 0 || email.length > 320) return null;
  const lower = email.toLowerCase();
  const [found] = await db.select({ id: user.id }).from(user).where(eq(user.email, lower));
  return found === undefined ? `email:${lower}` : `user:${found.id}`;
}
