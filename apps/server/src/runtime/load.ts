import type { RuntimeAdapter, RuntimeName, SocketLimits } from './adapter.ts';

export function detectRuntime(): RuntimeName {
  return typeof (process.versions as Record<string, string | undefined>).bun === 'string'
    ? 'bun'
    : 'node';
}

export function resolveRuntime(configured: RuntimeName | undefined): RuntimeName {
  const detected = detectRuntime();
  if (configured !== undefined && configured !== detected) {
    throw new Error(
      `SERVER_RUNTIME=${configured} does not match the active runtime (${detected})`,
    );
  }
  return detected;
}

/** The adapter of `runtime`; `limits` apply to every socket it upgrades. */
export async function loadAdapter(runtime: RuntimeName, limits?: SocketLimits): Promise<RuntimeAdapter> {
  if (runtime === 'bun') {
    const { createBunAdapter } = await import('./bun.ts');
    return createBunAdapter(limits);
  }
  const { createNodeAdapter } = await import('./node.ts');
  return createNodeAdapter(limits);
}
