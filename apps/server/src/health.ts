import { Redis } from 'ioredis';
import postgres from 'postgres';

export interface DependencyCheckResult {
  readonly ok: boolean;
  readonly latencyMs: number;
}

export interface HealthSnapshot {
  readonly ok: boolean;
  readonly checks: {
    readonly database: DependencyCheckResult;
    readonly cache: DependencyCheckResult;
  };
}

export interface HealthChecker {
  check(): Promise<HealthSnapshot>;
  close(): Promise<void>;
}

export interface HealthCheckerOptions {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly timeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
  readonly probeDatabase?: () => Promise<void>;
  readonly probeCache?: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_CACHE_TTL_MS = 5000;

async function runTimedProbe(
  probe: () => Promise<void>,
  timeoutMs: number,
  now: () => number,
): Promise<DependencyCheckResult> {
  const start = now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('health_check_timeout'));
    }, timeoutMs);
    timer.unref();
  });

  try {
    await Promise.race([probe(), timeoutPromise]);
    return { ok: true, latencyMs: Math.max(0, Math.round(now() - start)) };
  } catch {
    return { ok: false, latencyMs: Math.max(0, Math.round(now() - start)) };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Checks PostgreSQL and Redis reachability with 2 s per-check timeouts and a
 * 5 s response cache so `/api/health` cannot be used to load dependencies.
 */
export function createHealthChecker(options: HealthCheckerOptions): HealthChecker {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());

  const sql =
    options.probeDatabase === undefined
      ? postgres(options.databaseUrl, {
          max: 1,
          connect_timeout: Math.max(1, Math.ceil(timeoutMs / 1000)),
          idle_timeout: 10,
          onnotice: () => {},
        })
      : undefined;

  const redis =
    options.probeCache === undefined
      ? new Redis(options.redisUrl, {
          lazyConnect: true,
          connectTimeout: timeoutMs,
          commandTimeout: timeoutMs,
          maxRetriesPerRequest: 0,
          enableOfflineQueue: false,
          retryStrategy: () => null,
        })
      : undefined;

  // Prevent unhandled error events from crashing the process when Redis is down.
  redis?.on('error', () => {});

  const probeDatabase =
    options.probeDatabase ??
    (async () => {
      if (!sql) return;
      await sql`SELECT 1`;
    });

  const probeCache =
    options.probeCache ??
    (async () => {
      if (!redis) return;
      if (redis.status === 'wait' || redis.status === 'end' || redis.status === 'close') {
        await redis.connect();
      }
      const pong = await redis.ping();
      if (pong !== 'PONG') {
        throw new Error('unexpected_redis_ping_response');
      }
    });

  let cached: { readonly snapshot: HealthSnapshot; readonly expiresAt: number } | undefined;
  let inFlight: Promise<HealthSnapshot> | undefined;

  const refresh = async (): Promise<HealthSnapshot> => {
    const [database, cache] = await Promise.all([
      runTimedProbe(probeDatabase, timeoutMs, now),
      runTimedProbe(probeCache, timeoutMs, now),
    ]);
    const snapshot: HealthSnapshot = {
      ok: database.ok && cache.ok,
      checks: { database, cache },
    };
    cached = { snapshot, expiresAt: now() + cacheTtlMs };
    return snapshot;
  };

  return {
    async check(): Promise<HealthSnapshot> {
      if (cached !== undefined && now() < cached.expiresAt) {
        return cached.snapshot;
      }
      if (inFlight === undefined) {
        inFlight = refresh().finally(() => {
          inFlight = undefined;
        });
      }
      return inFlight;
    },

    async close(): Promise<void> {
      const tasks: Promise<unknown>[] = [];
      if (sql !== undefined) {
        tasks.push(sql.end({ timeout: 2 }).catch(() => {}));
      }
      if (redis !== undefined) {
        redis.disconnect();
      }
      await Promise.all(tasks);
    },
  };
}
