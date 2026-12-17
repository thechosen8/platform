import { Hono } from 'hono';
import type { RuntimeName } from './runtime/adapter.ts';

export interface AppOptions {
  readonly runtime: RuntimeName;
  readonly version?: string;
}

/**
 * Builds the Hono HTTP application. Placeholder `/api/health` reports only
 * verified fields until Story 3 (T030) and Story 5 (T052) wire database,
 * cache and backup checks.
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
      },
      200,
    );
  });

  return app;
}
