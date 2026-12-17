import { AUTH_BASE_PATH, isGuestSignIn, type Auth } from '@chosen8/platform/auth';
import { RateLimitUnavailableError, type RateLimiter } from '@chosen8/platform/ratelimit';
import { Hono } from 'hono';
import { errorResponse, withErrorBody } from '../errors.ts';
import type { AppEnv } from '../middleware/session.ts';

export interface AuthRoutesOptions {
  readonly auth: Auth;
  /** The platform's limiter; the library's own is off (research.md D4). */
  readonly rateLimiter: RateLimiter;
  readonly log: (line: string) => void;
}

/**
 * The library's routes, mounted at `/api/auth/*` (contracts/http-api.md section 1). The origin
 * check and the session middleware have already run for every request that gets here.
 *
 * Every error answer leaves with the shared body `{ code, message }`: where the library gives no
 * code (a closed or unknown route, a message only, an internal error) it gets one by its status.
 * An error the library does not handle is thrown (`onAPIError.throw` in its configuration) and
 * becomes the app's `INTERNAL` answer, logged by name only.
 *
 * A guest sign-in is limited to 3 per client address per hour (spec FR-003, tasks T024), and the
 * limit is taken before the library is asked, so a refused request creates nothing:
 *
 * - a request that already has a session is answered `ALREADY_SIGNED_IN` here and spends no token;
 * - a request without a client address is refused: it is neither counted in one bucket shared by
 *   all such requests nor let through uncounted;
 * - when the limiter cannot count (Redis down or slow) the request is refused (research.md D8).
 */
export function authRoutes(options: AuthRoutesOptions) {
  const { auth, rateLimiter, log } = options;
  return new Hono<AppEnv>().on(['GET', 'POST'], '/*', async (c) => {
    if (isGuestSignIn(c.req.raw, AUTH_BASE_PATH)) {
      if (c.get('session') !== null) return errorResponse(c, 'ALREADY_SIGNED_IN');
      const address = c.get('clientAddress');
      if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
      let take;
      try {
        take = await rateLimiter.take('guestCreation', address);
      } catch (error) {
        if (!(error instanceof RateLimitUnavailableError)) throw error;
        log(JSON.stringify({ level: 'warn', msg: 'rate_limit_unavailable', limit: 'guestCreation' }));
        return errorResponse(c, 'UNAVAILABLE');
      }
      if (!take.allowed) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(take.retryAfterMs / 1000))));
        return errorResponse(c, 'RATE_LIMITED', 'Too many guests from this network. Try again later, or create an account.');
      }
    }
    return withErrorBody(await auth.handler(c.req.raw));
  });
}
