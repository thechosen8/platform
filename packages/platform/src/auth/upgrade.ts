import type { Database } from '@chosen8/db/client';
import { profiles, session as sessionTable, user } from '@chosen8/db/schema';
import { and, eq, ne, sql } from 'drizzle-orm';
import * as z from 'zod';
import type { AccountMail } from './account-mail.ts';
import { storableAddress } from './email-flows.ts';
import { issueEmailLink } from './email-links.ts';
import { checkHandleClaim, isHandleCollision } from './handle-claim.ts';
import type { SessionIdentity } from './session.ts';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type SignUpRules } from './signup.ts';

// A guest saves their progress by becoming an account with email and password (spec Story 3,
// FR-018, FR-019; tasks T043; research.md D1, proven by the T007 spike).
//
// The guest's own rows are changed in place, so the identity keeps its `user.id` and everything
// that points at it, without moving a record (SC-001):
//
// 1. Everything a request can get wrong is checked first, in a fixed order that does not look at
//    whether the address has an account: the body, the address, the password's length, the age,
//    the terms, the handle.
// 2. One transaction, with the guest's `user` row locked: the address must belong to nobody else,
//    or the upgrade is refused with `UPGRADE_CONFLICT` and nothing of either identity changes
//    (FR-019); then the address replaces the placeholder and `is_anonymous` is cleared, the
//    library's server-side `setPassword` makes the credential account for the same user id, and
//    the `profiles` row gets the chosen handle, the terms fields and `is_guest = false`.
//    `handle_changed_at` stays unset: a handle chosen at the upgrade is a first choice (spec edge
//    case). The verification link is written in the same transaction.
//    Last, the session is replaced (review of PR #47, finding 2): the library's own sign-in, with
//    the new address and password, makes a new session for the same user id, and every other
//    session of that user, the guest's among them, is ended. A guest cookie planted in someone's
//    browser, or a guest token that leaked, never becomes an account's session. All of it is one
//    transaction: an upgrade that commits has no guest session left.
// 3. The verification mail is started after the commit, and not waited for (review of PR #33,
//    L14): the library's own after-hooks would run before the outer commit.
//
// Two upgrades of one guest at the same moment come one after the other on the row lock, and the
// second finds an account. An address or a handle taken by someone else at the same moment is
// refused by the unique indexes, and the whole upgrade rolls back.
//
// A refused upgrade tells a guest that an address has an account, which FR-010 does not allow a
// sign-up to tell. Story 3 scenario 3 asks for the refusal and the owner has not ruled yet
// (research.md D8); until then the server limits upgrade attempts like sign-in attempts.

/** The body of `POST /api/me/upgrade` (contracts/http-api.md section 2): the fields of a sign-up. */
const upgradeBody = z.object({
  email: z.string(),
  password: z.string(),
  handle: z.string(),
  termsVersion: z.string(),
  privacyVersion: z.string(),
  ageConfirmed: z.boolean().optional(),
});

export type UpgradeRefusal =
  | 'BAD_REQUEST'
  | 'NOT_A_GUEST'
  | 'INVALID_EMAIL'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'AGE_NOT_CONFIRMED'
  | 'TERMS_NOT_ACCEPTED'
  | 'HANDLE_INVALID'
  | 'HANDLE_TAKEN'
  | 'UPGRADE_CONFLICT';

/** A session the library started: its token, to find its row, and the library's answer headers. */
export interface StartedSession {
  readonly token: string;
  /** The signed session cookie (`set-cookie`) and the signed bearer token (`set-auth-token`). */
  readonly headers: Headers;
}

export type UpgradeOutcome =
  | {
      readonly ok: true;
      /** The account, on its new session. */
      readonly identity: SessionIdentity;
      /** Hands the new session to the client: a cookie or a token, as the request carried. */
      readonly session: StartedSession;
    }
  | { readonly ok: false; readonly code: UpgradeRefusal };

export interface UpgradeDeps {
  readonly db: Database;
  readonly rules: SignUpRules;
  readonly mail: AccountMail;
  /**
   * Makes the credential account of the session's own user, with the library's server-side
   * `setPassword` (`better-auth/api`). It runs inside the upgrade's transaction, through the
   * database handle the library was given (research.md, the spike on D1).
   */
  readonly setPassword: (newPassword: string) => Promise<void>;
  /**
   * Signs in with the new address and password through the library (`auth.startSession`), inside
   * the upgrade's transaction, so the new session is written with the rest or not at all.
   */
  readonly startSession: (email: string, password: string) => Promise<StartedSession>;
}

/** A refusal carried out of the transaction, so that it rolls back. */
class Refused {
  readonly code: UpgradeRefusal;
  constructor(code: UpgradeRefusal) {
    this.code = code;
  }
}

/** The unique index that keeps one address to one user. */
const EMAIL_INDEX = 'user_email_unique';

function isEmailCollision(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current !== null && typeof current === 'object' && depth < 4; depth += 1) {
    const { code, constraint_name: constraint, cause } = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (code === '23505') return constraint === EMAIL_INDEX;
    current = cause;
  }
  return false;
}

/**
 * Turns the guest of `session` into an account with the address, password and handle of `raw`
 * (see the top of this file). The identity stays the same; its session is replaced by a new one,
 * and the guest's ends.
 */
export async function upgradeGuest(deps: UpgradeDeps, session: SessionIdentity, raw: unknown): Promise<UpgradeOutcome> {
  const { db, rules } = deps;
  if (!session.isGuest) return { ok: false, code: 'NOT_A_GUEST' };

  const parsed = upgradeBody.safeParse(raw);
  if (!parsed.success) return { ok: false, code: 'BAD_REQUEST' };
  const body = parsed.data;
  const email = storableAddress(body.email);
  if (email === null) return { ok: false, code: 'INVALID_EMAIL' };
  if (body.password.length < PASSWORD_MIN_LENGTH) return { ok: false, code: 'PASSWORD_TOO_SHORT' };
  if (body.password.length > PASSWORD_MAX_LENGTH) return { ok: false, code: 'PASSWORD_TOO_LONG' };
  if (body.ageConfirmed !== true) return { ok: false, code: 'AGE_NOT_CONFIRMED' };
  if (body.termsVersion !== rules.termsVersion || body.privacyVersion !== rules.privacyVersion) return { ok: false, code: 'TERMS_NOT_ACCEPTED' };
  const claim = await checkHandleClaim(db, body.handle, session.userId);
  if (!claim.ok) return { ok: false, code: claim.reason === 'invalid' || claim.reason === 'reserved' ? 'HANDLE_INVALID' : 'HANDLE_TAKEN' };

  let done: { verificationToken: string; started: StartedSession; sessionId: string; sessionCreatedAt: Date };
  try {
    done = await db.transaction(async () => {
      const [guest] = await db
        .select({ isAnonymous: user.isAnonymous, deletedAt: user.deletedAt })
        .from(user)
        .where(eq(user.id, session.userId))
        .for('update');
      if (guest === undefined || guest.isAnonymous !== true || guest.deletedAt !== null) throw new Refused('NOT_A_GUEST');

      const [holder] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
      if (holder !== undefined) throw new Refused('UPGRADE_CONFLICT');

      try {
        // In a savepoint, so the unique index's refusal ends only this write.
        await db.transaction(async () => {
          await db.update(user).set({ email, isAnonymous: false, emailVerified: false, updatedAt: sql`now()` }).where(eq(user.id, session.userId));
        });
      } catch (error) {
        // Someone took the address since the look above.
        if (isEmailCollision(error)) throw new Refused('UPGRADE_CONFLICT');
        throw error;
      }

      await deps.setPassword(body.password);

      try {
        await db.transaction(async () => {
          await db
            .update(profiles)
            .set({
              handle: claim.handle,
              isGuest: false,
              termsVersion: rules.termsVersion,
              privacyVersion: rules.privacyVersion,
              termsAcceptedAt: sql`now()`,
              ageConfirmedAt: sql`now()`,
            })
            .where(eq(profiles.userId, session.userId));
        });
      } catch (error) {
        if (isHandleCollision(error)) throw new Refused('HANDLE_TAKEN');
        throw error;
      }

      const verificationToken = await issueEmailLink(db, { userId: session.userId, kind: 'verify', email });

      const started = await deps.startSession(email, body.password);
      const [fresh] = await db.select({ id: sessionTable.id, createdAt: sessionTable.createdAt }).from(sessionTable).where(eq(sessionTable.token, started.token));
      if (fresh === undefined) throw new Error('the new session was not written');
      await db.delete(sessionTable).where(and(eq(sessionTable.userId, session.userId), ne(sessionTable.id, fresh.id)));
      return { verificationToken, started, sessionId: fresh.id, sessionCreatedAt: fresh.createdAt };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code };
    throw error;
  }

  deps.mail.verification({ userId: session.userId, to: email, token: done.verificationToken });
  return {
    ok: true,
    identity: { ...session, sessionId: done.sessionId, sessionCreatedAt: done.sessionCreatedAt, isGuest: false, email, emailVerified: false },
    session: done.started,
  };
}
