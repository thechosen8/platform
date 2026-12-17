import type { Database } from '@chosen8/db/client';
import { checkHandleClaim } from '@chosen8/platform/auth';
import { readPublicProfile } from '@chosen8/platform/profiles';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { Hono } from 'hono';
import { errorResponse } from '../errors.ts';
import { takeOrRefuse } from '../limits.ts';
import type { AppEnv } from '../middleware/session.ts';

export interface PublicRoutesOptions {
  readonly db: Database;
  readonly rateLimiter: RateLimiter;
  readonly log: (line: string) => void;
}

/**
 * The routes anyone may ask, signed in or not (contracts/http-api.md section 2; tasks T048).
 *
 * - `GET /api/profiles/:handle`: an account's public profile, found in any letter case. The
 *   answer has exactly the fields below, written out one by one, so a column added to `profiles`
 *   or `user` later cannot slip into it. Unknown, guest and deleted handles are one answer, the
 *   shared `404 NOT_FOUND`. Not stored by any cache, so a deleted profile is gone at once
 *   (FR-028).
 * - `GET /api/handles/:handle/available`: whether a handle could be taken now, and why not.
 *   Handles are public by design (every profile has one), so the answer gives nothing away; the
 *   limit per client address (`handleAvailability`), signed in or not, protects the server's load
 *   (review of PR #47, finding 4). A request without one address is refused, as everywhere a
 *   limit counts by address.
 */
export function publicRoutes(options: PublicRoutesOptions) {
  const { db, rateLimiter, log } = options;
  return new Hono<AppEnv>()
    .get('/profiles/:handle', async (c) => {
      c.header('Cache-Control', 'no-store');
      const profile = await readPublicProfile(db, c.req.param('handle'));
      if (profile === null) return errorResponse(c, 'NOT_FOUND');
      return c.json(
        {
          handle: profile.handle,
          // The form to redirect to when the page was asked for in another letter case.
          canonicalHandle: profile.handle,
          displayName: profile.displayName,
          avatarSeed: profile.avatarSeed,
          createdAt: profile.createdAt.toISOString(),
          verified: profile.verified,
          // Filled by later features (ratings, match history, badges; FR-025).
          sections: {},
        },
        200,
      );
    })
    .get('/handles/:handle/available', async (c) => {
      c.header('Cache-Control', 'no-store');
      const address = c.get('clientAddress');
      if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
      const take = await takeOrRefuse(c, log, 'handleAvailability', () => rateLimiter.take('handleAvailability', address));
      if (take instanceof Response) return take;
      // The asker's own handle, and one it gave up itself and may take back, count as available to it.
      const check = await checkHandleClaim(db, c.req.param('handle'), c.get('session')?.userId);
      return c.json(check.ok ? { available: true } : { available: false, reason: check.reason }, 200);
    });
}
