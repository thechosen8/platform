import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import type { Mailer } from '../mail/mailer.ts';
import { accountExistsMail, emailChangeNoticeMail, passwordResetMail, verifyEmailMail, type MailContent } from '../mail/templates.ts';
import type { LogLine } from './log.ts';
import { isPlaceholderEmail } from './placeholder.ts';

// The mails of an account (spec FR-008, FR-009, FR-031) and the addresses of the pages their
// links open.
//
// A mail is started and not waited for. The answer to the request that caused it therefore takes
// the same time whether a mail goes out or not, which is part of not telling whether an address
// has an account (FR-010); and a mail is never sent from inside a database transaction, only
// after it (research.md, review of PR #33, L14). A delivery that fails is logged, and the player
// asks for a new mail (FR-031).

/** The page a verification link opens; the token is its last part. */
export const VERIFY_PAGE_PATH = '/verify';
/** The page a reset link opens. */
export const RESET_PAGE_PATH = '/reset';
/** The page to sign in at. */
export const SIGN_IN_PAGE_PATH = '/signin';

/** What a mail's greeting says when the identity has no handle yet. */
const NO_HANDLE = 'player';

export interface AccountMailOptions {
  readonly db: Database;
  readonly mailer: Mailer;
  /** The site's public origin, where the pages are. */
  readonly baseUrl: string;
  readonly log: LogLine;
}

export interface AccountMail {
  /** The link that confirms an address, to that address: after sign-up, on a resend, and to the new address of a change. */
  verification(input: { userId: string; to: string; token: string }): void;
  /** The link that sets a new password. */
  passwordReset(input: { userId: string; to: string; token: string }): void;
  /** Tells the old address that a change to `newEmail` was asked for. */
  emailChangeNotice(input: { userId: string; to: string; newEmail: string }): void;
  /** Tells the owner of an address that someone tried to create an account with it again. */
  accountExists(input: { userId: string; to: string }): void;
}

export function createAccountMail(options: AccountMailOptions): AccountMail {
  const { db, mailer, log } = options;
  const origin = options.baseUrl.replace(/\/+$/, '');

  const handleOf = async (userId: string): Promise<string> => {
    const [profile] = await db.select({ handle: profiles.handle }).from(profiles).where(eq(profiles.userId, userId));
    return profile?.handle ?? NO_HANDLE;
  };

  /** Starts the mail and returns at once. Nothing it does can reject into the caller or go unhandled. */
  const start = (kind: string, to: string, userId: string, content: (handle: string) => MailContent): void => {
    // A placeholder means "no email" (research.md D5): nothing is ever sent to one.
    if (isPlaceholderEmail(to)) return;
    void (async () => {
      await mailer.send({ to, ...content(await handleOf(userId)) });
    })().catch((error: unknown) => {
      try {
        // The kind of mail and of error only: never the address, the link or the error's text.
        log(JSON.stringify({ level: 'error', msg: 'mail_not_sent', mail: kind, error: error instanceof Error ? error.name : 'unknown' }));
      } catch {
        // A log that cannot be written is not a reason to end the process.
      }
    });
  };

  return {
    verification: ({ userId, to, token }) =>
      start('verification', to, userId, (handle) => verifyEmailMail({ handle, verifyUrl: `${origin}${VERIFY_PAGE_PATH}/${encodeURIComponent(token)}` })),
    passwordReset: ({ userId, to, token }) =>
      start('password-reset', to, userId, (handle) => passwordResetMail({ handle, resetUrl: `${origin}${RESET_PAGE_PATH}/${encodeURIComponent(token)}` })),
    emailChangeNotice: ({ userId, to, newEmail }) => start('email-change-notice', to, userId, (handle) => emailChangeNoticeMail({ handle, newEmail })),
    accountExists: ({ userId, to }) =>
      start('account-exists', to, userId, (handle) => accountExistsMail({ handle, signInUrl: `${origin}${SIGN_IN_PAGE_PATH}`, resetUrl: `${origin}${RESET_PAGE_PATH}` })),
  };
}
