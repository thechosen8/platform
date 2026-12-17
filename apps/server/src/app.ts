import { Hono } from 'hono';
import type { RuntimeName } from './runtime/adapter.ts';

export interface AppOptions {
  readonly runtime: RuntimeName;
  readonly version?: string;
}

/**
 * Builds the Hono HTTP application. Placeholder `/api/health` is replaced by
 * real database, cache and backup checks in Story 3 (T030) and Story 5 (T052).
 */
export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const version = options.version ?? '0.1.0';

  app.get('/api/health', (c) => {
    return c.json(
      {
        status: 'ok',
        runtime: options.runtime,
        version,
        checks: {
          database: { ok: true, latencyMs: 0 },
          cache: { ok: true, latencyMs: 0 },
        },
        backup: {
          state: 'stale',
          lastBackupAt: null,
          lastDrillAt: null,
          lastDrillOk: null,
        },
      },
      200,
    );
  });

  return app;
}
