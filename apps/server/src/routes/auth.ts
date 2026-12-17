import type { Database } from '@chosen8/db/client';
import {
  AUTH_BASE_PATH,
  endEmailLinks,
  heldUntil,
  isGuestSignIn,
  requestEmailChange,
  resendVerification,
  RESET_REQUEST_PATH,
  SIGN_UP_PATH,
  signInLimitSubject,
  storableAddress,
  useEmailLink,
  type Auth,
  type OwnAddressRefusal,
  type SignUpRules,
} from '@chosen8/platform/auth';
import { RateLimitUnavailableError, type LimitName, type RateLimiter, type TakeResult } from '@chosen8/platform/ratelimit';
import { Hono, type Context } from 'hono';
import { errorResponse, withErrorBody, type ErrorCode } from '../errors.ts';
import type { AppEnv } from '../middleware/session.ts';

export interface AuthRoutesOptions {
  readonly auth: Auth;
  /** The same handle the library was given. */
  readonly db: Database;
  /** The platform's limiter; the library's own is off (research.md D4). */
  readonly rateLimiter: RateLimiter;
  /** What a sign-up must accept and confirm; the sign-up page asks for it. */
  readonly signUp: SignUpRules;
  readonly log: (line: string) => void;
  /**
   * Told after a request has ended sessions: the account's (its id), or any account's (null, a
   * password reset, whose account is not known here). Live play closes the match sockets of the
   * sessions that ended (004, review of PR #48, finding 2).
   */
  readonly sessionsEnded?: ((userId: string | null) => void) | undefined;
}

/** The library's routes this file puts a limit in front of, below the base path. */
const SIGN_IN_PATH = '/sign-in/email';
const CHANGE_PASSWORD_PATH = '/change-password';
const RESET_PASSWORD_PATH = '/reset-password';
/** After these the account's pending email links end: its owner has just put everyone else out. */
const REVOKE_PATHS: ReadonlySet<string> = new Set(['/revoke-other-sessions', '/revoke-sessions']);
/** The library's other routes that end sessions of the asker's account. */
const ENDING_PATHS: ReadonlySet<string> = new Set(['/sign-out', '/revoke-session', '/delete-user']);

/** What the library answers a reset request with, whether the address has an account or not. */
const RESET_REQUEST_ANSWER = { status: true, message: 'If this email exists in our system, check your email for the reset link' } as const;

/** The path of a request below the library's base path, without trailing slashes, as the library itself reads it. */
function libraryPath(request: Request): string {
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  return path.startsWith(`${AUTH_BASE_PATH}/`) ? path.slice(AUTH_BASE_PATH.length) : '';
}

/**
 * The JSON object a request carries, or null. Only a body that says it is JSON is read as JSON:
 * the library reads a body by its `Content-Type`, as a form when that says so, and one text can
 * be a JSON object and a form with other fields at once. Read here without looking at the type,
 * such a body was counted against one account and checked against another (review of PR #38,
 * finding 1).
 */
async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return null;
  try {
    const parsed: unknown = await request.clone().json();
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The request the library is given once this file has read a body: the same request with a JSON
 * body written from the fields that were read, and without the query. So the library sees what
 * was counted and checked here, and nothing else a client sent beside it.
 */
function rebuilt(request: Request, body: Record<string, unknown>): Request {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new Request(`${url.origin}${url.pathname}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

const OWN_ADDRESS_REFUSALS: Readonly<Record<OwnAddressRefusal, ErrorCode>> = {
  guest: 'GUEST_USE_UPGRADE',
  'no-address': 'EMAIL_MISSING',
  'already-verified': 'EMAIL_ALREADY_VERIFIED',
  'invalid-address': 'INVALID_EMAIL',
  unchanged: 'EMAIL_UNCHANGED',
};

/**
 * The library's routes, mounted at `/api/auth/*` (contracts/http-api.md section 1), and the
 * platform's own beside them. The origin check and the session middleware have already run for
 * every request that gets here.
 *
 * Every error answer leaves with the shared body `{ code, message }`: where the library gives no
 * code (a closed or unknown route, a message only, an internal error) it gets one by its status.
 * An error the library does not handle is thrown (`onAPIError.throw` in its configuration) and
 * becomes the app's `INTERNAL` answer, logged by name only.
 *
 * Limits (spec FR-003, FR-008, FR-011; tasks T024, T037). Each is taken before the library is
 * asked, so a refused request creates nothing and checks no password:
 *
 * - **A guest**: 3 per client address per hour. A request that already has a session is answered
 *   `ALREADY_SIGNED_IN` here and spends no token.
 * - **Sign-in with a password**: 5 failed attempts a minute per client address, per account, and
 *   per account from one address. The tokens are spent before the password is checked and given
 *   back when it was right, so attempts made at the same moment are all counted and only the
 *   failed ones stay counted. The account is named by its user id, or by the address in lower
 *   case when no account has it, found with one lookup either way: the limit behaves the same
 *   for an address with an account and one without.
 * - **A password change** and **an email change**: wrong current passwords count in the
 *   account's sign-in bucket.
 * - **A verification mail** (a resend, or an email change, which sends one too): 1 a minute per
 *   account.
 * - **A sign-up**: 5 an hour per client address. The token is spent before the library hashes
 *   anything, and given back when the sign-up was refused (a field wrong, a handle taken), which
 *   costs no hashing and sends no mail.
 * - **A reset request**: 5 an hour per client address, and 3 an hour per account asked for. Past
 *   the account's limit the answer is the library's own, after the same wait, and nothing is
 *   mailed: a full bucket says nothing about whether the address has an account.
 *
 * Where this file reads a body before the library does (sign-in, a password change, a reset
 * request, setting the new password), the body must be `application/json` and the library gets a
 * request written again from the fields read here (`rebuilt`). A sign-up is written again the
 * same way by `signUpInOneTransaction`.
 *
 * A password change always ends the account's other sessions, whatever the client sends. It, a
 * password reset and signing the other devices out end the account's pending email links.
 *
 * A request without a single client address is refused where a limit counts by address: it is
 * neither counted in one bucket shared by all such requests nor let through uncounted. When the
 * limiter cannot count (Redis down or slow) the request is refused (research.md D8).
 *
 * The three paths of the library's own verification links are closed in its configuration and
 * answered here instead, by `POST` only, with the platform's links (single use, ended by a newer
 * one): `/verify-email`, `/send-verification-email`, `/change-email`.
 */
export function authRoutes(options: AuthRoutesOptions) {
  const { auth, db, rateLimiter, signUp, log } = options;
  /** Tells live play that sessions ended; a hook that throws changes no answer. */
  const ended = (userId: string | null): void => {
    try {
      options.sessionsEnded?.(userId);
    } catch {
      // The answer is made; the sockets' own checks still close them at their next command.
    }
  };
  // Read when a request needs them, not when the routes are built.
  const flows = () => ({ db, mail: auth.mail, emailChangeFloorMs: auth.floors.emailChange });

  /**
   * Takes from the limiter, or answers for it: `UNAVAILABLE` when it cannot count, `RATE_LIMITED`
   * with `Retry-After` when a bucket is empty. The log line names the limit and nothing else.
   */
  async function limited<Take extends TakeResult>(c: Context<AppEnv>, limit: LimitName, take: () => Promise<Take>, message?: string): Promise<Take | Response> {
    let taken: Take;
    try {
      taken = await take();
    } catch (error) {
      if (!(error instanceof RateLimitUnavailableError)) throw error;
      log(JSON.stringify({ level: 'warn', msg: 'rate_limit_unavailable', limit }));
      return errorResponse(c, 'UNAVAILABLE');
    }
    if (taken.allowed) return taken;
    c.header('Retry-After', String(Math.max(1, Math.ceil(taken.retryAfterMs / 1000))));
    return errorResponse(c, 'RATE_LIMITED', message);
  }

  /**
   * Ends the account's pending email links after the library has done what the owner asked (a
   * password change, signing devices out). The library's answer is already made and carries the
   * new session cookie, so a failure here must not replace it with an error: it is logged by
   * name, tried once more, and never thrown (review of PR #38, round 2, finding 3).
   */
  async function endLinksAfter(userId: string): Promise<void> {
    for (const attempt of [1, 2]) {
      try {
        await endEmailLinks(db, userId);
        return;
      } catch (error) {
        try {
          log(JSON.stringify({ level: 'error', msg: 'email_links_not_ended', attempt, error: error instanceof Error ? error.name : 'unknown' }));
        } catch {
          // A log that cannot be written is not a reason to drop the answer either.
        }
      }
    }
  }

  /** One verification mail a minute per account (spec FR-008). */
  const oneMailAMinute = (c: Context<AppEnv>, userId: string) =>
    limited(c, 'verificationResend', () => rateLimiter.take('verificationResend', `user:${userId}`), 'A mail was sent a moment ago. Wait a minute before asking for another.');

  return new Hono<AppEnv>()
    .get('/sign-up/requirements', (c) => {
      // What the sign-up form must show and send: the age to confirm and the versions to accept.
      return c.json({ minAge: signUp.minAccountAge, termsVersion: signUp.termsVersion, privacyVersion: signUp.privacyVersion }, 200);
    })
    .post('/verify-email', async (c) => {
      c.header('Cache-Control', 'no-store');
      const body = await jsonObject(c.req.raw);
      // A session of another identity than the link's makes the link do nothing (and leaves it).
      const outcome = await useEmailLink(db, body?.['token'], c.get('session')?.userId ?? null);
      if (!outcome.ok) return errorResponse(c, 'INVALID_TOKEN');
      return c.json({ status: true as const, kind: outcome.kind }, 200);
    })
    .post('/send-verification-email', async (c) => {
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      // What is refused for the asker's own state spends nothing of the limit.
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      if (session.emailVerified) return errorResponse(c, 'EMAIL_ALREADY_VERIFIED');
      const take = await oneMailAMinute(c, session.userId);
      if (take instanceof Response) return take;
      const outcome = await resendVerification(flows(), session);
      if (!outcome.ok) return errorResponse(c, OWN_ADDRESS_REFUSALS[outcome.reason]);
      return c.json({ status: true as const }, 200);
    })
    .post('/change-email', async (c) => {
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      const body = await jsonObject(c.req.raw);
      const address = storableAddress(body?.['newEmail']);
      if (address === null) return errorResponse(c, 'INVALID_EMAIL');
      if (address === session.email) return errorResponse(c, 'EMAIL_UNCHANGED');
      // A session alone does not change where the account's mail goes: the password is asked for
      // again, and wrong ones count in the account's bucket as on a password change (finding 8).
      const attempt = await limited(c, 'signInAccount', () => rateLimiter.takeRefundable([['signInAccount', `user:${session.userId}`]]));
      if (attempt instanceof Response) return attempt;
      if (!(await auth.isOwnPassword(session.userId, body?.['currentPassword']))) return errorResponse(c, 'INVALID_PASSWORD');
      await attempt.giveBack();
      const take = await oneMailAMinute(c, session.userId);
      if (take instanceof Response) return take;
      // The same answer, after the same wait, whether the new address is free or belongs to
      // another account (FR-010).
      const outcome = await requestEmailChange(flows(), session, address);
      if (!outcome.ok) return errorResponse(c, OWN_ADDRESS_REFUSALS[outcome.reason]);
      return c.json({ status: true as const }, 200);
    })
    .on(['GET', 'POST'], '/*', async (c) => {
      const request = c.req.raw;
      const path = request.method.toUpperCase() === 'POST' ? libraryPath(request) : '';

      if (isGuestSignIn(request, AUTH_BASE_PATH)) {
        if (c.get('session') !== null) return errorResponse(c, 'ALREADY_SIGNED_IN');
        const address = c.get('clientAddress');
        if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
        const take = await limited(c, 'guestCreation', () => rateLimiter.take('guestCreation', address), 'Too many guests from this network. Try again later, or create an account.');
        if (take instanceof Response) return take;
      }

      if (path === SIGN_UP_PATH) {
        const address = c.get('clientAddress');
        if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
        const attempt = await limited(c, 'signUp', () => rateLimiter.takeRefundable([['signUp', address]]), 'Too many accounts were asked for from this network. Try again later.');
        if (attempt instanceof Response) return attempt;
        const response = await auth.handler(request);
        // A refused sign-up hashed nothing and mailed nothing; only the accepted ones stay counted.
        if (response.status !== 200) await attempt.giveBack();
        return withErrorBody(response);
      }

      if (path === SIGN_IN_PATH) {
        const address = c.get('clientAddress');
        if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
        // Only a JSON body with an address and a password goes on, and the library is given
        // exactly the address and the password that were counted here.
        const body = await jsonObject(request);
        const email = body?.['email'];
        const password = body?.['password'];
        const account = typeof password === 'string' ? await signInLimitSubject(db, email) : null;
        if (account === null || typeof email !== 'string' || typeof password !== 'string') return errorResponse(c, 'BAD_REQUEST');
        const attempt = await limited(c, 'signIn', () =>
          rateLimiter.takeRefundable([
            ['signIn', address],
            ['signInAccount', account],
            ['signInAccountFromAddress', `${account}|${address}`],
          ]),
        );
        if (attempt instanceof Response) return attempt;
        const response = await auth.handler(rebuilt(request, { email, password }));
        if (response.status === 200) await attempt.giveBack();
        return withErrorBody(response);
      }

      if (path === RESET_REQUEST_PATH) {
        const address = c.get('clientAddress');
        if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
        const email = (await jsonObject(request))?.['email'];
        const account = await signInLimitSubject(db, email);
        if (account === null || typeof email !== 'string') return errorResponse(c, 'BAD_REQUEST');
        const fromAddress = await limited(c, 'resetRequest', () => rateLimiter.take('resetRequest', address), 'Too many reset requests from this network. Try again later.');
        if (fromAddress instanceof Response) return fromAddress;
        const started = Date.now();
        let forAccount: TakeResult;
        try {
          forAccount = await rateLimiter.take('resetRequestAccount', account);
        } catch (error) {
          if (!(error instanceof RateLimitUnavailableError)) throw error;
          log(JSON.stringify({ level: 'warn', msg: 'rate_limit_unavailable', limit: 'resetRequestAccount' }));
          return errorResponse(c, 'UNAVAILABLE');
        }
        if (!forAccount.allowed) {
          // Enough mails for this account in the hour. The answer is the library's, after the
          // library's wait, and the library is not asked: nothing is written and nothing mailed.
          await heldUntil(started, auth.floors.resetRequest);
          return c.json(RESET_REQUEST_ANSWER, 200);
        }
        return withErrorBody(await auth.handler(rebuilt(request, { email })));
      }

      if (path === RESET_PASSWORD_PATH) {
        // The token comes in the body only; the library would take it from the query as well,
        // where it would stand in an address.
        const body = await jsonObject(request);
        if (body === null) return errorResponse(c, 'BAD_REQUEST');
        const response = await auth.handler(rebuilt(request, { token: body['token'], newPassword: body['newPassword'] }));
        if (response.status === 200) ended(null);
        return withErrorBody(response);
      }

      const session = c.get('session');
      if (path === CHANGE_PASSWORD_PATH && session !== null) {
        const body = await jsonObject(request);
        const currentPassword = body?.['currentPassword'];
        const newPassword = body?.['newPassword'];
        if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') return errorResponse(c, 'BAD_REQUEST');
        const attempt = await limited(c, 'signInAccount', () => rateLimiter.takeRefundable([['signInAccount', `user:${session.userId}`]]));
        if (attempt instanceof Response) return attempt;
        // Whoever knew the old password is out: the other sessions end with every change, whatever
        // the client asked for (finding 8), and so do the account's pending email links (finding 2).
        const response = await auth.handler(rebuilt(request, { currentPassword, newPassword, revokeOtherSessions: true }));
        if (response.status === 200) {
          await attempt.giveBack();
          await endLinksAfter(session.userId);
          ended(session.userId);
        }
        return withErrorBody(response);
      }

      if (REVOKE_PATHS.has(path) && session !== null) {
        const response = await auth.handler(request);
        if (response.status === 200) {
          await endLinksAfter(session.userId);
          ended(session.userId);
        }
        return withErrorBody(response);
      }

      const response = await auth.handler(request);
      if (ENDING_PATHS.has(path) && session !== null && response.status === 200) ended(session.userId);
      return withErrorBody(response);
    });
}
