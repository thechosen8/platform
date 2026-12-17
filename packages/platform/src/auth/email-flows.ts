import type { Database } from '@chosen8/db/client';
import { user } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import * as z from 'zod';
import { isOneAddress } from '../mail/mailer.ts';
import type { AccountMail } from './account-mail.ts';
import { issueEmailLink } from './email-links.ts';
import { EMAIL_CHANGE_FLOOR_MS, heldUntil } from './floor.ts';
import { isPlaceholderEmail } from './placeholder.ts';
import type { SessionIdentity } from './session.ts';

// What a signed-in account may ask about its own address (spec FR-008 and the edge case "A player
// changes their email address"). The server's routes call these after their own checks (the
// session, the limit of one mail a minute) and turn the outcome into an answer.

export interface EmailFlowDeps {
  readonly db: Database;
  readonly mail: AccountMail;
  /** `EMAIL_CHANGE_FLOOR_MS` unless given; tests of other things may shorten it. */
  readonly emailChangeFloorMs?: number | undefined;
}

/** The longest address a mail server takes (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/**
 * An address as it is stored: in lower case, as the authentication library writes and looks up
 * every address. Null for anything that is not one bare address, and for a placeholder, which
 * means "no email" and is never anybody's address (research.md D5).
 */
export function storableAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_ADDRESS_LENGTH) return null;
  const address = value.toLowerCase();
  if (!isOneAddress(address) || !z.email().safeParse(address).success) return null;
  if (isPlaceholderEmail(address)) return null;
  return address;
}

/** Why a request about the session's own address was not carried out. Each is about the asker's own account. */
export type OwnAddressRefusal = 'guest' | 'no-address' | 'already-verified' | 'invalid-address' | 'unchanged';

export type OwnAddressOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: OwnAddressRefusal };

/**
 * Mails a new verification link to the account's address and ends the earlier one (FR-008,
 * edge case "Verification email never arrives").
 */
export async function resendVerification(deps: EmailFlowDeps, session: SessionIdentity): Promise<OwnAddressOutcome> {
  if (session.isGuest) return { ok: false, reason: 'guest' };
  if (isPlaceholderEmail(session.email)) return { ok: false, reason: 'no-address' };
  if (session.emailVerified) return { ok: false, reason: 'already-verified' };
  const token = await issueEmailLink(deps.db, { userId: session.userId, kind: 'verify', email: session.email });
  deps.mail.verification({ userId: session.userId, to: session.email, token });
  return { ok: true };
}

/**
 * Starts a change of the account's address: a verification link to the new address and a notice
 * to the old one. The address changes only when the link is used (`useEmailLink`).
 *
 * When the new address belongs to another account the status and the body are the same and the
 * notice to the old address is sent all the same; only the link is not made. Making the link
 * takes several writes, so an answer for a free address would come later than one for a taken
 * address: every accepted request is therefore answered no earlier than `EMAIL_CHANGE_FLOOR_MS`
 * after it got here, as a sign-up is (FR-010; review of PR #38, finding 5).
 */
export async function requestEmailChange(deps: EmailFlowDeps, session: SessionIdentity, newEmail: unknown): Promise<OwnAddressOutcome> {
  if (session.isGuest) return { ok: false, reason: 'guest' };
  const address = storableAddress(newEmail);
  if (address === null) return { ok: false, reason: 'invalid-address' };
  if (address === session.email) return { ok: false, reason: 'unchanged' };

  const arrived = Date.now();
  try {
    const [holder] = await deps.db.select({ id: user.id }).from(user).where(eq(user.email, address));
    if (holder === undefined) {
      const token = await issueEmailLink(deps.db, { userId: session.userId, kind: 'change', email: session.email, newEmail: address });
      deps.mail.verification({ userId: session.userId, to: address, token });
    }
    deps.mail.emailChangeNotice({ userId: session.userId, to: session.email, newEmail: address });
    return { ok: true };
  } finally {
    await heldUntil(arrived, deps.emailChangeFloorMs ?? EMAIL_CHANGE_FLOOR_MS);
  }
}
