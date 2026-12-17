import { afterEach, describe, expect, it } from 'vitest';
import { createHealthChecker } from '../src/health.ts';
import type { RuntimeName } from '../src/runtime/adapter.ts';
import { getFreePort, spawnServer, type SpawnedServer } from './helpers/spawn-server.ts';

function selectedRuntimes(): readonly RuntimeName[] {
  const requested = process.env.TEST_RUNTIME;
  if (requested === 'bun' || requested === 'node') {
    return [requested];
  }
  return ['node', 'bun'];
}

interface HealthBody {
  status: string;
  runtime: string;
  version: string;
  checks: {
    database: { ok: boolean; latencyMs: number };
    cache: { ok: boolean; latencyMs: number };
  };
}

describe('health.ts caching and timeout semantics', () => {
  it('caches check results for 5 s and refreshes after expiry', async () => {
    let clock = 1000;
    let dbCalls = 0;
    let cacheCalls = 0;

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      cacheTtlMs: 5000,
      now: () => clock,
      probeDatabase: async () => {
        dbCalls += 1;
      },
      probeCache: async () => {
        cacheCalls += 1;
      },
    });

    const first = await checker.check();
    expect(first.ok).toBe(true);
    expect(dbCalls).toBe(1);
    expect(cacheCalls).toBe(1);

    clock += 4999;
    const second = await checker.check();
    expect(second.ok).toBe(true);
    expect(dbCalls).toBe(1);
    expect(cacheCalls).toBe(1);

    clock += 1;
    const third = await checker.check();
    expect(third.ok).toBe(true);
    expect(dbCalls).toBe(2);
    expect(cacheCalls).toBe(2);

    await checker.close();
  });

  it('marks a stalled dependency unhealthy when it exceeds the timeout', async () => {
    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      timeoutMs: 100,
      probeDatabase: () => new Promise<void>(() => {}),
      probeCache: async () => {},
    });

    const snapshot = await checker.check();
    expect(snapshot.ok).toBe(false);
    expect(snapshot.checks.database.ok).toBe(false);
    expect(snapshot.checks.cache.ok).toBe(true);
    await checker.close();
  });
});

describe('GET /api/health dependency failure reporting (FR-016)', () => {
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
      `reports 503 naming database when PostgreSQL is unreachable (${runtime})`,
      async () => {
        const closedDbPort = await getFreePort();
        const dbSecret = 'unreachable-db-secret-111';
        const server = await spawnServer({
          runtime,
          env: {
            DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:${closedDbPort}/chosen8_test`,
          },
        });
        running.push(server);

        const started = Date.now();
        const res = await fetch(`${server.url}/api/health`);
        const elapsedMs = Date.now() - started;

        expect(res.status).toBe(503);
        expect(elapsedMs).toBeLessThan(30_000);

        const raw = await res.text();
        expect(raw).not.toContain(dbSecret);

        const body = JSON.parse(raw) as HealthBody;
        expect(body.status).toBe('unhealthy');
        expect(body.runtime).toBe(runtime);
        expect(body.checks.database.ok).toBe(false);
        if (process.env.REDIS_URL) {
          expect(body.checks.cache.ok).toBe(true);
        }
      },
      15_000,
    );

    it(
      `reports 503 naming cache when Redis is unreachable (${runtime})`,
      async () => {
        const closedRedisPort = await getFreePort();
        const redisSecret = 'unreachable-redis-secret-222';
        const server = await spawnServer({
          runtime,
          env: {
            REDIS_URL: `redis://:${redisSecret}@127.0.0.1:${closedRedisPort}`,
          },
        });
        running.push(server);

        const started = Date.now();
        const res = await fetch(`${server.url}/api/health`);
        const elapsedMs = Date.now() - started;

        expect(res.status).toBe(503);
        expect(elapsedMs).toBeLessThan(30_000);

        const raw = await res.text();
        expect(raw).not.toContain(redisSecret);

        const body = JSON.parse(raw) as HealthBody;
        expect(body.status).toBe('unhealthy');
        expect(body.runtime).toBe(runtime);
        expect(body.checks.cache.ok).toBe(false);
        if (process.env.DATABASE_URL) {
          expect(body.checks.database.ok).toBe(true);
        }
      },
      15_000,
    );
  }
});
