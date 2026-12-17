import type { Database } from '@chosen8/db/client';
import { AUTH_BASE_PATH, createLastSeenTracker, type Auth, type SignUpRules } from '@chosen8/platform/auth';
import { createDeletionHooks, createExportRegistry, type DeletionHooks, type ExportRegistry } from '@chosen8/platform/privacy';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { Hono } from 'hono';
import { errorResponse } from './errors.ts';
import type { HealthChecker } from './health.ts';
import { crossOriginAccess, noStore, originGuard, sessionMiddleware, type AppEnv } from './middleware/session.ts';
import { authRoutes } from './routes/auth.ts';
import { meRoutes } from './routes/me.ts';
import { publicRoutes } from './routes/profiles.ts';
import type { RuntimeName } from './runtime/adapter.ts';

export interface AccountsOptions {
  readonly auth: Auth;
  /** The same handle the library was given, so the platform's writes and its own share transactions. */
  readonly db: Database;
  /** `ALLOWED_ORIGINS`: the web origin first, other clients' after it. */
  readonly allowedOrigins: readonly string[];
  /** The platform's limiter over Redis; it fails closed (research.md D4, D8). */
  readonly rateLimiter: RateLimiter;
  /** `TERMS_VERSION`, `PRIVACY_VERSION` and `MIN_ACCOUNT_AGE`, as the library's configuration was given them. */
  readonly signUp: SignUpRules;
  /** A clock for tests of what depends on time in this process (`last_seen_at`). */
  readonly now?: (() => number) | undefined;
  /** The data export's sections: this feature's four unless given; later features register theirs (FR-026). */
  readonly exports?: ExportRegistry | undefined;
  /** What other features do before an identity is deleted; the same registry the guest expiry job uses (tasks T066). */
  readonly deletionHooks?: DeletionHooks | undefined;
}

export interface AppOptions {
  readonly runtime: RuntimeName;
  readonly version?: string;
  readonly healthChecker?: HealthChecker;
  readonly accounts: AccountsOptions;
  readonly log?: (line: string) => void;
}

/**
 * Builds the Hono HTTP application. `/api/health` checks database and cache
 * reachability via `healthChecker` (T030); backup status is added in Story 5 (T052).
 *
 * Every other `/api` route sits behind the origin check and the session middleware
 * (feature 003, T012). The routes are chained so that `AppType` carries them to the typed client.
 */
export function createApp(options: AppOptions) {
  const version = options.version ?? process.env.APP_VERSION ?? '0.1.0';
  const log = options.log ?? ((line: string) => console.error(line));
  const { auth, db, allowedOrigins, rateLimiter, signUp } = options.accounts;
  const lastSeen = createLastSeenTracker({ db, now: options.accounts.now });
  const exports = options.accounts.exports ?? createExportRegistry();
  const deletionHooks = options.accounts.deletionHooks ?? createDeletionHooks();

  const app = new Hono<AppEnv>();

  app.notFound((c) => errorResponse(c, 'NOT_FOUND'));
  app.onError((err, c) => {
    // Only the kind of error: its message can hold what a player sent.
    log(JSON.stringify({ level: 'error', msg: 'request_failed', error: err instanceof Error ? err.name : 'unknown' }));
    return errorResponse(c, 'INTERNAL');
  });

  return app
    .get('/api/health', async (c) => {
      if (!options.healthChecker) {
        return c.json(
          {
            status: 'ok',
            runtime: options.runtime,
            version,
          },
          200,
        );
      }

      const snapshot = await options.healthChecker.check();
      const status = snapshot.ok ? 'ok' : 'unhealthy';
      return c.json(
        {
          status,
          runtime: options.runtime,
          version,
          checks: snapshot.checks,
          ...(snapshot.backup !== undefined ? { backup: snapshot.backup } : {}),
        },
        snapshot.ok ? 200 : 503,
      );
    })
    .use(`${AUTH_BASE_PATH}/*`, noStore())
    .use('/api/*', crossOriginAccess(allowedOrigins))
    .use('/api/*', originGuard(allowedOrigins))
    .use('/api/*', sessionMiddleware({ auth, db, libraryPathPrefix: `${AUTH_BASE_PATH}/`, lastSeen, log }))
    .route(AUTH_BASE_PATH, authRoutes({ auth, db, rateLimiter, signUp, log }))
    .route('/api/me', meRoutes({ db, auth, rateLimiter, signUp, exports, deletionHooks, log }))
    .route('/api', publicRoutes({ db, rateLimiter, log }));
}

/** The server's routes as a type, for `packages/api-client`. */
export type AppType = ReturnType<typeof createApp>;
