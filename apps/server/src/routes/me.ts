import type { Database } from '@chosen8/db/client';
import { listOwnSessions, readOwnAccount, readOwnIdentity } from '@chosen8/platform/auth';
import { Hono } from 'hono';
import { errorResponse } from '../errors.ts';
import type { AppEnv } from '../middleware/session.ts';

/**
 * `GET /api/me`: who the session belongs to (contracts/http-api.md section 2).
 *
 * Only the identity of the request's own session is read, by the user id the session middleware
 * found; nothing in the request can name another one. The address is never returned, a
 * placeholder least of all (research.md D5), and neither is anything of the session itself.
 * The fields are those of `OwnIdentity` in `packages/platform`.
 */
export function meRoutes(db: Database) {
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
    .get('/', async (c) => {
    // Never kept by a cache between the server and the player: the answer belongs to one session.
    c.header('Cache-Control', 'no-store');
    const session = c.get('session');
    if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
    const own = await readOwnIdentity(db, session);
    return c.json(
      {
        userId: own.userId,
        handle: own.handle,
        displayName: own.displayName,
        isGuest: own.isGuest,
        emailVerified: own.emailVerified,
        verified: own.verified,
        avatarSeed: own.avatarSeed,
        createdAt: own.createdAt.toISOString(),
        handleChangeAllowedAt: own.handleChangeAllowedAt?.toISOString() ?? null,
      },
      200,
    );
  });
}
