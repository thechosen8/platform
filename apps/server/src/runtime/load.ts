import type { RuntimeAdapter, RuntimeName } from './adapter.ts';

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

export async function loadAdapter(runtime: RuntimeName): Promise<RuntimeAdapter> {
  if (runtime === 'bun') {
    const { createBunAdapter } = await import('./bun.ts');
    return createBunAdapter();
  }
  const { createNodeAdapter } = await import('./node.ts');
  return createNodeAdapter();
}
