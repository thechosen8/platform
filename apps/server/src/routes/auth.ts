import type { Database } from '@chosen8/db/client';
import {
  AUTH_BASE_PATH,
  isGuestSignIn,
  requestEmailChange,
  resendVerification,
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
}

/** The library's routes this file puts a limit in front of, below the base path. */
const SIGN_IN_PATH = '/sign-in/email';
const CHANGE_PASSWORD_PATH = '/change-password';

/** The path of a request below the library's base path, without trailing slashes, as the library itself reads it. */
function libraryPath(request: Request): string {
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  return path.startsWith(`${AUTH_BASE_PATH}/`) ? path.slice(AUTH_BASE_PATH.length) : '';
}

/** The JSON object a request carries, or null: a body that is anything else is not looked at further. */
async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.clone().json();
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
 * - **A password change**: wrong current passwords count in the account's sign-in bucket.
 * - **A verification mail** (a resend, or an email change, which sends one too): 1 a minute per
 *   account.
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
  const flows = { db, mail: auth.mail };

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
      const outcome = await resendVerification(flows, session);
      if (!outcome.ok) return errorResponse(c, OWN_ADDRESS_REFUSALS[outcome.reason]);
      return c.json({ status: true as const }, 200);
    })
    .post('/change-email', async (c) => {
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      const newEmail = (await jsonObject(c.req.raw))?.['newEmail'];
      const address = storableAddress(newEmail);
      if (address === null) return errorResponse(c, 'INVALID_EMAIL');
      if (address === session.email) return errorResponse(c, 'EMAIL_UNCHANGED');
      const take = await oneMailAMinute(c, session.userId);
      if (take instanceof Response) return take;
      // The same answer whether the new address is free or belongs to another account (FR-010).
      const outcome = await requestEmailChange(flows, session, address);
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

      if (path === SIGN_IN_PATH) {
        const address = c.get('clientAddress');
        if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
        // Only a JSON body with an address and a password goes on. The library would also take a
        // form body, whose address this limit could not read, and so could not count.
        const body = await jsonObject(request);
        const account = typeof body?.['password'] === 'string' ? await signInLimitSubject(db, body['email']) : null;
        if (account === null) return errorResponse(c, 'BAD_REQUEST');
        const attempt = await limited(c, 'signIn', () =>
          rateLimiter.takeRefundable([
            ['signIn', address],
            ['signInAccount', account],
            ['signInAccountFromAddress', `${account}|${address}`],
          ]),
        );
        if (attempt instanceof Response) return attempt;
        const response = await auth.handler(request);
        if (response.status === 200) await attempt.giveBack();
        return withErrorBody(response);
      }

      const session = c.get('session');
      if (path === CHANGE_PASSWORD_PATH && session !== null) {
        const attempt = await limited(c, 'signInAccount', () => rateLimiter.takeRefundable([['signInAccount', `user:${session.userId}`]]));
        if (attempt instanceof Response) return attempt;
        const response = await auth.handler(request);
        if (response.status === 200) await attempt.giveBack();
        return withErrorBody(response);
      }

      return withErrorBody(await auth.handler(request));
    });
}
