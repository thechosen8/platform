import { afterEach, describe, expect, it } from 'vitest';
import type { RuntimeName } from '../src/runtime/adapter.ts';
import { spawnServer, type SpawnedServer } from './helpers/spawn-server.ts';

function selectedRuntimes(): readonly RuntimeName[] {
  const requested = process.env.TEST_RUNTIME;
  if (requested === 'bun' || requested === 'node') {
    return [requested];
  }
  return ['node', 'bun'];
}

describe('GET /api/health (subprocess integration)', () => {
  const running: SpawnedServer[] = [];

  afterEach(async () => {
    while (running.length > 0) {
      const server = running.pop();
      if (server) {
        await server.stop();
      }
    }
  });

  for (const runtime of selectedRuntimes()) {
    it(
      `answers with runtime="${runtime}", dependency checks, and leaks no secrets`,
      async () => {
        const hasRealServices = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
        const dbSecret = 'db-secret-fixture-98765';
        const redisSecret = 'redis-secret-fixture-54321';

        const server = await spawnServer({
          runtime,
          ...(hasRealServices
            ? {}
            : {
                env: {
                  DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:5432/chosen8_test`,
                  REDIS_URL: `redis://:${redisSecret}@127.0.0.1:6379`,
                },
              }),
        });
        running.push(server);

        const res = await fetch(`${server.url}/api/health`);
        const rawText = await res.text();
        expect(rawText).not.toContain(dbSecret);
        expect(rawText).not.toContain(redisSecret);

        const body = JSON.parse(rawText) as {
          status: string;
          runtime: string;
          version: string;
          checks: {
            database: { ok: boolean; latencyMs: number };
            cache: { ok: boolean; latencyMs: number };
          };
        };

        expect(body.runtime).toBe(runtime);
        expect(typeof body.version).toBe('string');
        expect(body.version.length).toBeGreaterThan(0);
        expect(typeof body.checks.database.ok).toBe('boolean');
        expect(typeof body.checks.cache.ok).toBe('boolean');

        if (hasRealServices) {
          expect(res.status).toBe(200);
          expect(body.status).toBe('ok');
          expect(body.checks.database.ok).toBe(true);
          expect(body.checks.cache.ok).toBe(true);
        } else {
          expect([200, 503]).toContain(res.status);
          expect(body.status).toBe(res.status === 200 ? 'ok' : 'unhealthy');
        }

        // Verify stop() leaves nothing listening on the port.
        await server.stop();
        await expect(fetch(`${server.url}/api/health`)).rejects.toThrow();
      },
      15_000,
    );
  }
});
