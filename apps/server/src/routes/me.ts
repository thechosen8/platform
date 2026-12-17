import type { Database } from '@chosen8/db/client';
import { listOwnSessions, readOwnAccount, readOwnIdentity, upgradeGuest, type Auth, type OwnIdentity, type SignUpRules } from '@chosen8/platform/auth';
import { changeOwnProfile } from '@chosen8/platform/profiles';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { Hono } from 'hono';
import { errorResponse, ERRORS } from '../errors.ts';
import { jsonObject } from '../json-body.ts';
import { takeOrRefuse } from '../limits.ts';
import type { AppEnv } from '../middleware/session.ts';

export interface MeRoutesOptions {
  readonly db: Database;
  readonly auth: Auth;
  /** The platform's limiter; the upgrade is limited like sign-in (research.md D8). */
  readonly rateLimiter: RateLimiter;
  /** What an upgrade must accept and confirm: the same as a sign-up. */
  readonly signUp: SignUpRules;
  readonly log: (line: string) => void;
}

/** The body of `GET /api/me`, which the upgrade and a profile change answer with too. */
function identityBody(own: OwnIdentity) {
  return {
    userId: own.userId,
    handle: own.handle,
    displayName: own.displayName,
    isGuest: own.isGuest,
    emailVerified: own.emailVerified,
    verified: own.verified,
    avatarSeed: own.avatarSeed,
    createdAt: own.createdAt.toISOString(),
    handleChangeAllowedAt: own.handleChangeAllowedAt?.toISOString() ?? null,
  };
}

/**
 * `/api/me/*`: what the session's own identity may read and change (contracts/http-api.md
 * section 2).
 *
 * Only the identity of the request's own session is read or written, by the user id the session
 * middleware found; nothing in the request can name another one. The address is never returned, a
 * placeholder least of all (research.md D5), and neither is anything of the session itself.
 * Every answer is `Cache-Control: no-store`: it belongs to one session.
 */
export function meRoutes(options: MeRoutesOptions) {
  const { db, auth, rateLimiter, signUp, log } = options;
  return new Hono<AppEnv>()
    .get('/account', (c) => {
      // The session's own address, for its settings page. A placeholder is never returned
      // (research.md D5): a guest, and an account without an address, get null.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      return c.json(readOwnAccount(session), 200);
    })
    .get('/sessions', async (c) => {
      // The devices signed in to the session's own identity (spec FR-015). Neither a session's
      // token nor its id is returned; ending the others is the library's `revoke-other-sessions`.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      const sessions = await listOwnSessions(db, session);
      return c.json(
        {
          sessions: sessions.map((entry) => ({
            current: entry.current,
            createdAt: entry.createdAt.toISOString(),
            lastUsedAt: entry.lastUsedAt.toISOString(),
            ipAddress: entry.ipAddress,
            userAgent: entry.userAgent,
          })),
        },
        200,
      );
    })
    .post('/upgrade', async (c) => {
      // A guest becomes an account with email and password, keeping its identity (spec FR-018,
      // FR-019; tasks T043; packages/platform/src/auth/upgrade.ts). Attempts are limited like
      // sign-in, 5 a minute per guest and per client address (research.md D8): every attempt
      // that gets past the request's own shape counts, and only one that succeeds is given back,
      // because a refusal can say that an address has an account.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (!session.isGuest) return errorResponse(c, 'NOT_A_GUEST');
      const body = await jsonObject(c.req.raw);
      if (body === null) return errorResponse(c, 'BAD_REQUEST');
      const address = c.get('clientAddress');
      if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
      const attempt = await takeOrRefuse(
        c,
        log,
        'upgrade',
        () =>
          rateLimiter.takeRefundable([
            ['upgrade', `user:${session.userId}`],
            ['upgrade', address],
          ]),
        'Too many attempts. Wait a minute, then try again.',
      );
      if (attempt instanceof Response) return attempt;
      const headers = c.req.raw.headers;
      const outcome = await upgradeGuest({ db, rules: signUp, mail: auth.mail, setPassword: (password) => auth.setOwnPassword(headers, password) }, session, body);
      if (!outcome.ok) return errorResponse(c, outcome.code);
      await attempt.giveBack();
      return c.json(identityBody(await readOwnIdentity(db, outcome.identity)), 200);
    })
    .patch('/profile', async (c) => {
      // An account changes its own handle and display name (spec FR-020 to FR-022; tasks T049).
      // Only `handle` and `displayName` of the body are read; anything else in it, another
      // identity's id among them, is ignored.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      const body = await jsonObject(c.req.raw);
      if (body === null || (body['handle'] === undefined && body['displayName'] === undefined)) return errorResponse(c, 'BAD_REQUEST');
      const outcome = await changeOwnProfile(db, session.userId, { handle: body['handle'], displayName: body['displayName'] });
      if (!outcome.ok) {
        if (outcome.code === 'NO_PROFILE') return errorResponse(c, 'NOT_FOUND');
        if (outcome.code === 'HANDLE_CHANGE_TOO_SOON') {
          return c.json({ code: outcome.code, message: ERRORS.HANDLE_CHANGE_TOO_SOON.message, allowedAt: outcome.allowedAt.toISOString() }, 429);
        }
        return errorResponse(c, outcome.code);
      }
      return c.json(identityBody(await readOwnIdentity(db, session)), 200);
    })
    .get('/', async (c) => {
      // Never kept by a cache between the server and the player: the answer belongs to one session.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      return c.json(identityBody(await readOwnIdentity(db, session)), 200);
    });
}
