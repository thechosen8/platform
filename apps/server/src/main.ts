import { createApp } from './app.ts';
import { loadEnv } from './env.ts';
import type { RuntimeAdapter, RuntimeName } from './runtime/adapter.ts';

export function detectRuntime(): RuntimeName {
  return typeof (process.versions as Record<string, string | undefined>).bun === 'string'
    ? 'bun'
    : 'node';
}

export async function loadAdapter(runtime: RuntimeName): Promise<RuntimeAdapter> {
  if (runtime === 'bun') {
    const { createBunAdapter } = await import('./runtime/bun.ts');
    return createBunAdapter();
  }
  const { createNodeAdapter } = await import('./runtime/node.ts');
  return createNodeAdapter();
}

export async function main(): Promise<void> {
  const env = loadEnv();
  const runtime: RuntimeName = env.SERVER_RUNTIME ?? detectRuntime();
  const adapter = await loadAdapter(runtime);
  const app = createApp({ runtime: adapter.name });

  const handle = await adapter.serve(app, env.PORT);
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'server_started',
      runtime: adapter.name,
      port: handle.port,
    }),
  );

  const shutdown = async (signal: string): Promise<void> => {
    console.log(JSON.stringify({ level: 'info', msg: 'server_stopping', signal }));
    await handle.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
