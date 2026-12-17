import type { Database } from '@chosen8/db/client';
import { listOwnSessions, readOwnAccount, readOwnIdentity, upgradeGuest, type Auth, type OwnIdentity, type SignUpRules } from '@chosen8/platform/auth';
import { buildExport, deleteIdentity, DeletionHookError, isRecentSignIn, type DeletionHooks, type ExportRegistry } from '@chosen8/platform/privacy';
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
  /** The sections of the data export: this feature's four and whatever later features register (FR-026). */
  readonly exports: ExportRegistry;
  /** What other features do before an identity is deleted (tasks T066). */
  readonly deletionHooks: DeletionHooks;
  readonly log: (line: string) => void;
  /** The clock for the 5 minutes of a deletion's re-authentication; `Date.now` unless given. */
  readonly now?: (() => number) | undefined;
  /**
   * Told after an upgrade has ended the guest's session: live play closes the match sockets
   * opened on it with 1008, and the client connects again with its new session (004, review of
   * PR #48, round 2, finding 1). Told after a deletion as well: every session of the identity has
   * ended, so its match sockets close with 1008 (tasks T063).
   */
  readonly sessionsEnded?: ((userId: string) => void) | undefined;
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
  const now = options.now ?? Date.now;
  return new Hono<AppEnv>()
    .get('/export', async (c) => {
      // Everything the platform holds about the account that asks, as one JSON file (spec
      // FR-026; tasks T063). Read by the session's own user id and nothing else: the request names
      // no identity. A guest has no export: it has nothing but a generated handle (contract,
      // "account"). No recent sign-in is needed.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      const take = await takeOrRefuse(c, log, 'dataExport', () => rateLimiter.take('dataExport', `user:${session.userId}`));
      if (take instanceof Response) return take;
      const exportedAt = new Date(now());
      const file = await buildExport(db, options.exports, session.userId, exportedAt);
      c.header('Content-Disposition', `attachment; filename="chosen8-export-${exportedAt.toISOString().slice(0, 10)}.json"`);
      return c.json(file, 200);
    })
    .post('/delete', async (c) => {
      // The account deletes itself (spec FR-027, FR-028; tasks T062, T063). Only from a session
      // made within the last 5 minutes (research.md D3): signing in again is how a player confirms
      // it is them, by password or by provider. The identity becomes a tombstone, every session of
      // it ends, and the answer removes the session cookies from this browser.
      c.header('Cache-Control', 'no-store');
      const session = c.get('session');
      if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
      if (session.isGuest) return errorResponse(c, 'GUEST_USE_UPGRADE');
      const body = await jsonObject(c.req.raw);
      if (body === null || body['confirm'] !== 'DELETE') return errorResponse(c, 'BAD_REQUEST');
      if (!isRecentSignIn(session.sessionCreatedAt, now())) return errorResponse(c, 'REAUTH_REQUIRED');
      let outcome;
      try {
        outcome = await deleteIdentity({ db, hooks: options.deletionHooks }, session.userId, 'requested');
      } catch (error) {
        if (!(error instanceof DeletionHookError)) throw error;
        // Nothing was deleted; the player can ask again.
        log(JSON.stringify({ level: 'error', msg: 'deletion_hook_failed', hook: error.hook }));
        return errorResponse(c, 'INTERNAL');
      }
      // Deleted by another request at the same moment: this session is gone with it.
      if (!outcome.ok) return errorResponse(c, 'UNAUTHENTICATED');
      try {
        options.sessionsEnded?.(session.userId);
      } catch {
        // The deletion is done; a socket on an ended session still closes at its next command.
      }
      for (const line of await auth.expiredSessionCookies()) c.header('set-cookie', line, { append: true });
      return c.body(null, 204);
    })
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
      // sign-in, 5 a minute per guest and per client address (research.md D8), and to 20 refused
      // ones an hour per client address (review of PR #47, finding 5): every attempt that gets
      // past the request's own shape counts, and only one that succeeds is given back, because a
      // refusal can say that an address has an account.
      //
      // A success answers with a new session for the same identity, the guest's having ended
      // (finding 2): as a cookie to a request that carried one, as a signed token
      // (`set-auth-token`) to one that carried a bearer token.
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
            ['upgradeRefusedHourly', address],
          ]),
        'Too many attempts. Try again later.',
      );
      if (attempt instanceof Response) return attempt;
      const headers = c.req.raw.headers;
      const outcome = await upgradeGuest(
        {
          db,
          rules: signUp,
          mail: auth.mail,
          setPassword: (password) => auth.setOwnPassword(headers, password),
          startSession: (email, password) => auth.startSession(headers, email, password),
        },
        session,
        body,
      );
      if (!outcome.ok) return errorResponse(c, outcome.code);
      await attempt.giveBack();
      try {
        options.sessionsEnded?.(session.userId);
      } catch {
        // The answer is made; a socket on the old session still closes at its next command.
      }
      if (/^bearer /i.test(c.req.header('authorization') ?? '')) {
        const token = outcome.session.headers.get('set-auth-token');
        if (token !== null) c.header('set-auth-token', token);
      } else {
        for (const line of outcome.session.headers.getSetCookie()) c.header('set-cookie', line, { append: true });
      }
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
      // 10 a minute per account, whatever the answer (review of PR #47, finding 4); refused with
      // 503 while Redis cannot count.
      const take = await takeOrRefuse(c, log, 'profileChange', () => rateLimiter.take('profileChange', `user:${session.userId}`));
      if (take instanceof Response) return take;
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
