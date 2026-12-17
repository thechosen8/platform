import { loadEnv } from './env.ts';

async function start(): Promise<void> {
  // The environment is checked before anything else is loaded: a start that fails on it should
  // fail at once, and the authentication library, the database client and the mail library take
  // a second or two to load. Everything else is in start.ts, loaded after the check.
  const env = loadEnv();
  const { startServer } = await import('./start.ts');
  await startServer(env);
}

start().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ level: 'error', msg: 'server_start_failed', error: message }));
  process.exit(1);
});
