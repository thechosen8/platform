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
    it(`answers 200 with runtime="${runtime}" and leaks no secrets`, async () => {
      const dbSecret = 'db-secret-fixture-98765';
      const redisSecret = 'redis-secret-fixture-54321';

      const server = await spawnServer({
        runtime,
        env: {
          DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:5432/chosen8_test`,
          REDIS_URL: `redis://:${redisSecret}@127.0.0.1:6379`,
        },
      });
      running.push(server);

      const res = await fetch(`${server.url}/api/health`);
      expect(res.status).toBe(200);

      const rawText = await res.text();
      expect(rawText).not.toContain(dbSecret);
      expect(rawText).not.toContain(redisSecret);

      const body = JSON.parse(rawText) as {
        status: string;
        runtime: string;
        version: string;
      };
      expect(body.status).toBe('ok');
      expect(body.runtime).toBe(runtime);
      expect(typeof body.version).toBe('string');
      expect(body.version.length).toBeGreaterThan(0);

      // Verify stop() leaves nothing listening on the port.
      await server.stop();
      await expect(fetch(`${server.url}/api/health`)).rejects.toThrow();
    });
  }
});

it('deliberate T022 failure check', () => { expect(1).toBe(2); });

