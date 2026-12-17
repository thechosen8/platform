import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database } from '@chosen8/db/client';
import { user, verification } from '@chosen8/db/schema';
import { and, eq, notLike, sql } from 'drizzle-orm';
import { VERIFY_LINK_HOURS } from '../mail/templates.ts';

// The links mailed to confirm an address (spec FR-008): on sign-up, on a resend, and to the new
// address on an email change. Each works once, for 24 hours, and a newer link ends the earlier one.
//
// The authentication library's own verification links are signed tokens that are stored nowhere
// (`dist/api/routes/email-verification.mjs`): they work as often as they are opened until they
// expire, a newer one does not end an older one, and they carry the address in clear. So these
// links are the platform's, kept in the library's `verification` table under names of their own:
//
//   c8-email-link:<SHA-256 of the token>   the link: whose it is, what it confirms, until when
//   c8-email-link-of:<user id>             the user's newest link, by the same hash
//
// The token itself is 32 random bytes and is stored nowhere, so a read of the database gives no
// link that works. The library's routes for its own links are closed (`CLOSED_LIBRARY_PATHS`).

/** How long a link works (spec FR-008). The mail's text says the same (`mail/templates.ts`). */
export const EMAIL_LINK_HOURS = VERIFY_LINK_HOURS;

const LINK_PREFIX = 'c8-email-link:';
const NEWEST_PREFIX = 'c8-email-link-of:';

/** `verify`: confirms the address the account has. `change`: replaces it with a new one, confirmed. */
export type EmailLinkKind = 'verify' | 'change';

export interface EmailLink {
  readonly userId: string;
  readonly kind: EmailLinkKind;
  /** The account's address when the link was made; the link is void once that has changed. */
  readonly email: string;
  /** For `change`: the address the link was mailed to. */
  readonly newEmail?: string | undefined;
}

function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current !== null && typeof current === 'object' && depth < 4; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (code === '23505') return true;
    current = cause;
  }
  return false;
}

function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A token as this file makes them: 43 characters of base64url. Anything else is not looked up. */
export function isEmailLinkToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function parseLink(value: string): EmailLink | null {
  try {
    const parsed = JSON.parse(value) as Partial<EmailLink>;
    if (typeof parsed.userId !== 'string' || typeof parsed.email !== 'string') return null;
    if (parsed.kind === 'verify') return { userId: parsed.userId, kind: 'verify', email: parsed.email };
    if (parsed.kind === 'change' && typeof parsed.newEmail === 'string') return { userId: parsed.userId, kind: 'change', email: parsed.email, newEmail: parsed.newEmail };
  } catch {
    // Not one of ours.
  }
  return null;
}

/**
 * Makes a link for the user and ends every earlier one of theirs, in one transaction. The user's
 * row is locked for it, so two requests at the same moment leave one link, not two. Returns the
 * token, which goes into the mail and nowhere else.
 */
export async function issueEmailLink(db: Database, link: EmailLink): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const hash = hashOf(token);
  await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, link.userId)).for('update');
    const earlier = await tx.delete(verification).where(eq(verification.identifier, `${NEWEST_PREFIX}${link.userId}`)).returning({ hash: verification.value });
    for (const row of earlier) await tx.delete(verification).where(eq(verification.identifier, `${LINK_PREFIX}${row.hash}`));
    const expiresAt = sql`now() + make_interval(hours => ${EMAIL_LINK_HOURS})`;
    await tx.insert(verification).values([
      { id: randomUUID(), identifier: `${LINK_PREFIX}${hash}`, value: JSON.stringify(link), expiresAt },
      { id: randomUUID(), identifier: `${NEWEST_PREFIX}${link.userId}`, value: hash, expiresAt },
    ]);
  });
  return token;
}

type Writer = Pick<Database, 'select' | 'delete'>;

/**
 * Ends every email link of the account: the pending verification, and above all a pending change
 * of address. Called when the account's owner takes it back from whoever else may have been in
 * it: a password reset, a password change, and signing the other devices out (review of PR #38,
 * finding 2). Otherwise a change of address started from a stolen session would still go through
 * afterwards, as soon as its link is opened.
 */
export async function endEmailLinks(db: Writer, userId: string): Promise<void> {
  const newest = await db.delete(verification).where(eq(verification.identifier, `${NEWEST_PREFIX}${userId}`)).returning({ hash: verification.value });
  for (const row of newest) await db.delete(verification).where(eq(verification.identifier, `${LINK_PREFIX}${row.hash}`));
}

/**
 * Ends the account's password reset links, all of them or all but the newest.
 *
 * The reset links are the library's: a `verification` row whose value is the user id and whose
 * identifier is a hash of the token (`better-auth` `dist/api/routes/password.mjs`, with
 * `verification.storeIdentifier: 'hashed'`). Nothing else the platform has switched on writes a
 * row with a bare user id as its value, and the platform's own rows are told apart by their
 * prefix, so the account's reset links are found by that value.
 *
 * - All of them when the account's address changes: a link mailed to the old address must not
 *   set the password of an account that address no longer belongs to (finding 3).
 * - All but the newest after a new one was made, so only the newest link works (spec FR-009).
 *   Two requests at the very same moment may each leave the other's; one link works then, too.
 */
export async function endResetLinks(db: Writer, userId: string, keep: 'none' | 'newest' = 'none'): Promise<void> {
  const ofAccount = and(eq(verification.value, userId), notLike(verification.identifier, 'c8-email-link%'));
  if (keep === 'none') {
    await db.delete(verification).where(ofAccount);
    return;
  }
  const rows = await db.select({ id: verification.id, createdAt: verification.createdAt }).from(verification).where(ofAccount);
  const older = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1)).slice(1);
  for (const row of older) await db.delete(verification).where(eq(verification.id, row.id));
}

export type EmailLinkOutcome =
  | { readonly ok: true; readonly kind: EmailLinkKind; readonly userId: string }
  /** Unknown, used, replaced by a newer one, expired, or no longer about the account's address. One answer for all of them. */
  | { readonly ok: false };

/**
 * Uses a link: marks the account's address as confirmed, or puts the confirmed new address in
 * its place. The link is removed whatever comes of it, so it works once.
 *
 * A request that carries a session of another identity than the link's is refused and the link
 * is left as it is: one account's link does nothing in another account's hands, and is not used
 * up by them either.
 */
export async function useEmailLink(db: Database, token: unknown, sessionUserId: string | null): Promise<EmailLinkOutcome> {
  if (!isEmailLinkToken(token)) return { ok: false };
  const identifier = `${LINK_PREFIX}${hashOf(token)}`;
  return db.transaction(async (tx): Promise<EmailLinkOutcome> => {
    const [found] = await tx.select({ value: verification.value }).from(verification).where(eq(verification.identifier, identifier));
    const peeked = found === undefined ? null : parseLink(found.value);
    if (peeked === null) return { ok: false };
    if (sessionUserId !== null && sessionUserId !== peeked.userId) return { ok: false };

    // Locked first, so two uses of one link at the same moment come one after the other.
    const [owner] = await tx
      .select({ email: user.email, isAnonymous: user.isAnonymous, deletedAt: user.deletedAt })
      .from(user)
      .where(eq(user.id, peeked.userId))
      .for('update');
    const [spent] = await tx
      .delete(verification)
      .where(eq(verification.identifier, identifier))
      .returning({ value: verification.value, live: sql<boolean>`${verification.expiresAt} > now()` });
    await tx.delete(verification).where(and(eq(verification.identifier, `${NEWEST_PREFIX}${peeked.userId}`), eq(verification.value, hashOf(token))));
    const link = spent === undefined ? null : parseLink(spent.value);
    if (link === null || spent?.live !== true) return { ok: false };
    if (owner === undefined || owner.deletedAt !== null || owner.isAnonymous === true || owner.email !== link.email) return { ok: false };

    if (link.kind === 'verify') {
      await tx.update(user).set({ emailVerified: true }).where(eq(user.id, link.userId));
      return { ok: true, kind: 'verify', userId: link.userId };
    }
    const newEmail = link.newEmail ?? '';
    // Someone else may have taken the address since the link was mailed. The unique index on
    // `user.email` is what decides; the write is in a savepoint so its refusal ends only itself
    // and the link stays used.
    try {
      await tx.transaction(async (inner) => {
        await inner.update(user).set({ email: newEmail, emailVerified: true }).where(eq(user.id, link.userId));
      });
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: false };
      throw error;
    }
    // A reset link mailed to the old address ends with the old address.
    await endResetLinks(tx, link.userId);
    return { ok: true, kind: 'change', userId: link.userId };
  });
}
