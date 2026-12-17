import { writeFileSync } from 'node:fs';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import { loadWorkerEnv } from './env.ts';

async function start(): Promise<void> {
  const env = loadWorkerEnv();

  const sql = postgres(env.DATABASE_URL, {
    max: 1,
    connect_timeout: 5,
    idle_timeout: 10,
    onnotice: () => {},
  });

  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 5000,
    commandTimeout: 5000,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });
  redis.on('error', () => {});

  const beat = async (): Promise<void> => {
    try {
      await sql`SELECT 1`;
      if (redis.status === 'wait' || redis.status === 'end' || redis.status === 'close') {
        await redis.connect();
      }
      const pong = await redis.ping();
      if (pong !== 'PONG') {
        throw new Error('unexpected_redis_ping_response');
      }
      writeFileSync(env.HEARTBEAT_FILE, String(Date.now()), 'utf8');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ level: 'error', msg: 'worker_heartbeat_failed', error: message }));
    }
  };

  await beat();
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'worker_started',
      heartbeatFile: env.HEARTBEAT_FILE,
      intervalMs: env.HEARTBEAT_INTERVAL_MS,
    }),
  );

  const interval = setInterval(() => {
    void beat();
  }, env.HEARTBEAT_INTERVAL_MS);

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    clearInterval(interval);
    console.log(JSON.stringify({ level: 'info', msg: 'worker_stopping', signal }));
    redis.disconnect();
    void sql
      .end({ timeout: 2 })
      .catch(() => {})
      .finally(() => process.exit(0));
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ level: 'error', msg: 'worker_start_failed', error: message }));
  process.exit(1);
});
