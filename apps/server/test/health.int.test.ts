import { afterEach, describe, expect, it } from 'vitest';
import type { RuntimeName } from '../src/runtime/adapter.ts';
import { spawnServer, type SpawnedServer } from './helpers/spawn-server.ts';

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
    // Ignore malformed URLs in test helper.
  }
  return secrets.filter((s) => s.length > 0);
}

const hasRealServices = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);

describe('GET /api/health (subprocess integration)', () => {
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
    it.skipIf(!hasRealServices)(
      `answers 200 with runtime="${runtime}", both checks ok, and leaks no secrets`,
      async () => {
        const secrets = [
          ...extractUrlSecrets(process.env.DATABASE_URL),
          ...extractUrlSecrets(process.env.REDIS_URL),
        ];

        const server = await spawnServer({ runtime });
        running.push(server);

        const res = await fetch(`${server.url}/api/health`);
        expect(res.status).toBe(200);

        const rawText = await res.text();
        const combinedOutput = `${rawText}\n${server.getStdout()}\n${server.getStderr()}`;
        for (const secret of secrets) {
          expect(combinedOutput).not.toContain(secret);
        }

        const body = JSON.parse(rawText) as {
          status: string;
          runtime: string;
          version: string;
          checks: {
            database: { ok: boolean; latencyMs: number };
            cache: { ok: boolean; latencyMs: number };
          };
        };

        expect(body.status).toBe('ok');
        expect(body.runtime).toBe(runtime);
        expect(typeof body.version).toBe('string');
        expect(body.version.length).toBeGreaterThan(0);
        expect(body.checks.database.ok).toBe(true);
        expect(body.checks.cache.ok).toBe(true);

        // Verify stop() leaves nothing listening on the port.
        await server.stop();
        await expect(fetch(`${server.url}/api/health`)).rejects.toThrow();
      },
      15_000,
    );
  }
});
