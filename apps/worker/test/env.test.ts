import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = resolve(here, '..');

describe('worker fail-fast environment validation (FR-018)', () => {
  it('exits non-zero naming missing DATABASE_URL and never prints REDIS_URL secret', () => {
    const redisSecret = 'worker-redis-secret-777';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      REDIS_URL: `redis://:${redisSecret}@127.0.0.1:6379`,
    };
    delete env.DATABASE_URL;

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: workerDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('DATABASE_URL');
    expect(combined).not.toContain(redisSecret);
  });

  it('exits non-zero naming missing REDIS_URL and never prints DATABASE_URL secret', () => {
    const dbSecret = 'worker-db-secret-888';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:5432/chosen8`,
    };
    delete env.REDIS_URL;

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: workerDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('REDIS_URL');
    expect(combined).not.toContain(dbSecret);
  });
});
