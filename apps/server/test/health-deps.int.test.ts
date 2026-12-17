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

function extractUrlSecrets(urlStr: string | undefined): string[] {
  if (!urlStr) return [];
  const secrets: string[] = [urlStr];
  try {
    const parsed = new URL(urlStr);
    if (parsed.password) secrets.push(decodeURIComponent(parsed.password));
  } catch {
    // Ignore malformed URLs.
  }
  return secrets.filter((s) => s.length > 0);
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

describe('health.ts caching, deduplication, timeout, logging and close()', () => {
  it('caches check results for 5 s and refreshes after expiry', async () => {
    let clock = 1000;
    let dbCalls = 0;
    let cacheCalls = 0;

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      cacheTtlMs: 5000,
      now: () => clock,
      log: () => {},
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

  it('deduplicates concurrent check() calls into a single probe', async () => {
    let dbCalls = 0;
    let cacheCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      log: () => {},
      probeDatabase: async () => {
        dbCalls += 1;
        await gate;
      },
      probeCache: async () => {
        cacheCalls += 1;
        await gate;
      },
    });

    const p1 = checker.check();
    const p2 = checker.check();
    const p3 = checker.check();
    release();

    const results = await Promise.all([p1, p2, p3]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(dbCalls).toBe(1);
    expect(cacheCalls).toBe(1);
    await expect(checker.close()).resolves.toBeUndefined();
  });

  it('marks a stalled dependency unhealthy and logs transitions without repeating', async () => {
    let clock = 0;
    let dbFailing = false;
    const logs: string[] = [];

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      timeoutMs: 80,
      cacheTtlMs: 100,
      now: () => clock,
      log: (line) => logs.push(line),
      probeDatabase: async () => {
        if (dbFailing) {
          throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
        }
      },
      probeCache: async () => {},
    });

    // Initial ok: no transition log.
    expect((await checker.check()).ok).toBe(true);
    expect(logs).toEqual([]);

    // Transition ok -> failing: logs once.
    dbFailing = true;
    clock += 200;
    const failed1 = await checker.check();
    expect(failed1.ok).toBe(false);
    expect(failed1.checks.database.ok).toBe(false);
    expect(logs.length).toBe(1);
    expect(logs[0]).toContain('"dependency":"database"');
    expect(logs[0]).toContain('"ok":false');
    expect(logs[0]).toContain('ECONNREFUSED');

    // Still failing after cache expires: does not spam logs.
    clock += 200;
    expect((await checker.check()).ok).toBe(false);
    expect(logs.length).toBe(1);

    // Transition failing -> ok: logs recovery once.
    dbFailing = false;
    clock += 200;
    expect((await checker.check()).ok).toBe(true);
    expect(logs.length).toBe(2);
    expect(logs[1]).toContain('"dependency":"database"');
    expect(logs[1]).toContain('"ok":true');

    await checker.close();
  });
});

const hasRealRedis = Boolean(process.env.REDIS_URL);
const hasRealPostgres = Boolean(process.env.DATABASE_URL);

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
        const badDbUrl = `postgres://postgres:${dbSecret}@127.0.0.1:${closedDbPort}/chosen8_test`;
        const secrets = [dbSecret, badDbUrl, ...extractUrlSecrets(process.env.REDIS_URL)];

        const server = await spawnServer({
          runtime,
          env: { DATABASE_URL: badDbUrl },
        });
        running.push(server);

        const started = Date.now();
        const res = await fetch(`${server.url}/api/health`);
        const elapsedMs = Date.now() - started;

        expect(res.status).toBe(503);
        expect(elapsedMs).toBeLessThan(30_000);

        const raw = await res.text();
        const combined = `${raw}\n${server.getStdout()}\n${server.getStderr()}`;
        for (const secret of secrets) {
          expect(combined).not.toContain(secret);
        }

        const body = JSON.parse(raw) as HealthBody;
        expect(body.status).toBe('unhealthy');
        expect(body.runtime).toBe(runtime);
        expect(body.checks.database.ok).toBe(false);
      },
      15_000,
    );

    it.skipIf(!hasRealRedis)(
      `keeps cache ok while reporting database unhealthy when only PostgreSQL is unreachable (${runtime})`,
      async () => {
        const closedDbPort = await getFreePort();
        const server = await spawnServer({
          runtime,
          env: {
            DATABASE_URL: `postgres://postgres:unreachable-db-secret@127.0.0.1:${closedDbPort}/chosen8_test`,
          },
        });
        running.push(server);

        const res = await fetch(`${server.url}/api/health`);
        expect(res.status).toBe(503);
        const body = (await res.json()) as HealthBody;
        expect(body.checks.database.ok).toBe(false);
        expect(body.checks.cache.ok).toBe(true);
      },
      15_000,
    );

    it(
      `reports 503 naming cache when Redis is unreachable (${runtime})`,
      async () => {
        const closedRedisPort = await getFreePort();
        const redisSecret = 'unreachable-redis-secret-222';
        const badRedisUrl = `redis://:${redisSecret}@127.0.0.1:${closedRedisPort}`;
        const secrets = [redisSecret, badRedisUrl, ...extractUrlSecrets(process.env.DATABASE_URL)];

        const server = await spawnServer({
          runtime,
          env: { REDIS_URL: badRedisUrl },
        });
        running.push(server);

        const started = Date.now();
        const res = await fetch(`${server.url}/api/health`);
        const elapsedMs = Date.now() - started;

        expect(res.status).toBe(503);
        expect(elapsedMs).toBeLessThan(30_000);

        const raw = await res.text();
        const combined = `${raw}\n${server.getStdout()}\n${server.getStderr()}`;
        for (const secret of secrets) {
          expect(combined).not.toContain(secret);
        }

        const body = JSON.parse(raw) as HealthBody;
        expect(body.status).toBe('unhealthy');
        expect(body.runtime).toBe(runtime);
        expect(body.checks.cache.ok).toBe(false);
      },
      15_000,
    );

    it.skipIf(!hasRealPostgres)(
      `keeps database ok while reporting cache unhealthy when only Redis is unreachable (${runtime})`,
      async () => {
        const closedRedisPort = await getFreePort();
        const server = await spawnServer({
          runtime,
          env: {
            REDIS_URL: `redis://:unreachable-redis-secret@127.0.0.1:${closedRedisPort}`,
          },
        });
        running.push(server);

        const res = await fetch(`${server.url}/api/health`);
        expect(res.status).toBe(503);
        const body = (await res.json()) as HealthBody;
        expect(body.checks.database.ok).toBe(true);
        expect(body.checks.cache.ok).toBe(false);
      },
      15_000,
    );
  }
});
