import { createApp } from './app.ts';
import { loadEnv } from './env.ts';
import { createHealthChecker } from './health.ts';
import { loadAdapter, resolveRuntime } from './runtime/load.ts';

const SHUTDOWN_TIMEOUT_MS = 5000;

async function start(): Promise<void> {
  const env = loadEnv();
  const runtime = resolveRuntime(env.SERVER_RUNTIME);
  const adapter = await loadAdapter(runtime);
  const healthChecker = createHealthChecker({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    ...(env.BACKUP_DIR !== undefined ? { backupDir: env.BACKUP_DIR } : {}),
  });
  const app = createApp({ runtime: adapter.name, healthChecker });

  const handle = await adapter.serve(app, env.PORT, env.HOST);
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'server_started',
      runtime: adapter.name,
      port: handle.port,
    }),
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: 'info', msg: 'server_stopping', signal }));

    const timer = setTimeout(() => {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'server_shutdown_timeout',
          timeoutMs: SHUTDOWN_TIMEOUT_MS,
        }),
      );
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    void Promise.all([handle.close(), healthChecker.close()])
      .then(() => {
        clearTimeout(timer);
        process.exit(0);
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        const message = err instanceof Error ? err.message : String(err);
        console.error(JSON.stringify({ level: 'error', msg: 'server_shutdown_failed', error: message }));
        process.exit(1);
      });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ level: 'error', msg: 'server_start_failed', error: message }));
  process.exit(1);
});
