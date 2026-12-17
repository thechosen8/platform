import { Hono } from 'hono';
import { errorResponse } from '../errors.ts';
import type { AppEnv } from '../middleware/session.ts';

/**
 * `GET /api/me`: who the session belongs to.
 *
 * This is the part the session middleware needs (tasks T012, T018). The profile fields of
 * contracts/http-api.md section 2 (`handle`, `displayName`, `verified`, `avatarSeed`,
 * `handleChangeAllowedAt`) are added by T026 with the profile. The address is never returned.
 */
export function meRoutes() {
  return new Hono<AppEnv>().get('/', (c) => {
    const session = c.get('session');
    if (session === null) return errorResponse(c, 'UNAUTHENTICATED');
    return c.json(
      {
        userId: session.userId,
        isGuest: session.isGuest,
        emailVerified: session.emailVerified,
        createdAt: session.userCreatedAt.toISOString(),
      },
      200,
    );
  });
}
