import { Redis } from 'ioredis';
import postgres from 'postgres';
import { readBackupStatus, type BackupStatus } from './backup-status.ts';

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
  readonly backup?: BackupStatus;
}

export interface HealthChecker {
  check(): Promise<HealthSnapshot>;
  close(): Promise<void>;
}

export interface HealthCheckerOptions {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly backupDir?: string;
  readonly timeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  readonly probeDatabase?: () => Promise<void>;
  readonly probeCache?: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_CACHE_TTL_MS = 5000;

interface ProbeOutcome {
  readonly result: DependencyCheckResult;
  readonly errorSummary?: string;
}

function safeErrorSummary(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown };
    if (typeof rec.code === 'string' && rec.code.length > 0) {
      return rec.code;
    }
    if (typeof rec.message === 'string' && rec.message.length > 0) {
      // Strip any URL credentials if a driver error message includes a URI.
      return rec.message.replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, '$1***@');
    }
  }
  return 'unknown_error';
}

async function runTimedProbe(
  probe: () => Promise<void>,
  timeoutMs: number,
  now: () => number,
): Promise<ProbeOutcome> {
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
    return {
      result: { ok: true, latencyMs: Math.max(0, Math.round(now() - start)) },
    };
  } catch (err) {
    return {
      result: { ok: false, latencyMs: Math.max(0, Math.round(now() - start)) },
      errorSummary: safeErrorSummary(err),
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Checks PostgreSQL and Redis reachability with 2 s per-check timeouts and a
 * 5 s response cache so `/api/health` cannot be used to load dependencies.
 * Logs one structured line whenever a dependency transitions between ok and failing.
 */
export function createHealthChecker(options: HealthCheckerOptions): HealthChecker {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((line: string) => console.log(line));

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

  const lastOk: { database?: boolean; cache?: boolean } = {};
  let cached: { readonly snapshot: HealthSnapshot; readonly expiresAt: number } | undefined;
  let inFlight: Promise<HealthSnapshot> | undefined;

  const logTransition = (
    dependency: 'database' | 'cache',
    outcome: ProbeOutcome,
  ): void => {
    const prev = lastOk[dependency];
    const curr = outcome.result.ok;
    if (prev === curr) return;
    if (prev === undefined && curr) {
      lastOk[dependency] = curr;
      return;
    }
    lastOk[dependency] = curr;
    log(
      JSON.stringify({
        level: curr ? 'info' : 'warn',
        msg: 'health_dependency_changed',
        dependency,
        ok: curr,
        ...(outcome.errorSummary !== undefined ? { error: outcome.errorSummary } : {}),
      }),
    );
  };

  const refresh = async (): Promise<HealthSnapshot> => {
    const [dbOutcome, cacheOutcome] = await Promise.all([
      runTimedProbe(probeDatabase, timeoutMs, now),
      runTimedProbe(probeCache, timeoutMs, now),
    ]);
    logTransition('database', dbOutcome);
    logTransition('cache', cacheOutcome);

    const snapshot: HealthSnapshot = {
      ok: dbOutcome.result.ok && cacheOutcome.result.ok,
      checks: {
        database: dbOutcome.result,
        cache: cacheOutcome.result,
      },
      ...(options.backupDir !== undefined
        ? { backup: readBackupStatus(options.backupDir, now) }
        : {}),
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
