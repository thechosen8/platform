import { Hono } from 'hono';
import type { HealthChecker } from './health.ts';
import type { RuntimeName } from './runtime/adapter.ts';

export interface AppOptions {
  readonly runtime: RuntimeName;
  readonly version?: string;
  readonly healthChecker?: HealthChecker;
}

/**
 * Builds the Hono HTTP application. `/api/health` checks database and cache
 * reachability via `healthChecker` (T030); backup status is added in Story 5 (T052).
 */
export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const version = options.version ?? process.env.APP_VERSION ?? '0.1.0';

  app.get('/api/health', async (c) => {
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
  });

  return app;
}
