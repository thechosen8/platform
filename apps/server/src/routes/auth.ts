import type { Auth } from '@chosen8/platform/auth';
import { Hono } from 'hono';
import type { AppEnv } from '../middleware/session.ts';

/**
 * The library's routes, mounted at `/api/auth/*` (contracts/http-api.md section 1). The origin
 * check and the session middleware have already run for every request that gets here.
 */
export function authRoutes(auth: Auth) {
  return new Hono<AppEnv>().on(['GET', 'POST'], '/*', (c) => auth.handler(c.req.raw));
}
