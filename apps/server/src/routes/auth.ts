import type { Auth } from '@chosen8/platform/auth';
import { Hono } from 'hono';
import { withErrorBody } from '../errors.ts';
import type { AppEnv } from '../middleware/session.ts';

/**
 * The library's routes, mounted at `/api/auth/*` (contracts/http-api.md section 1). The origin
 * check and the session middleware have already run for every request that gets here.
 *
 * Every error answer leaves with the shared body `{ code, message }`: where the library gives no
 * code (a closed or unknown route, a message only, an internal error) it gets one by its status.
 * An error the library does not handle is thrown (`onAPIError.throw` in its configuration) and
 * becomes the app's `INTERNAL` answer, logged by name only.
 */
export function authRoutes(auth: Auth) {
  return new Hono<AppEnv>().on(['GET', 'POST'], '/*', async (c) => withErrorBody(await auth.handler(c.req.raw)));
}
