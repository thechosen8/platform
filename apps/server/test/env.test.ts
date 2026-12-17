import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/env.ts';
import { serverDir } from './helpers/spawn-server.ts';

describe('env.ts schema validation', () => {
  it('accepts required variables and applies defaults for optional ones', () => {
    const result = parseEnv({
      DATABASE_URL: 'postgres://postgres:fixture@127.0.0.1:5432/chosen8',
      REDIS_URL: 'redis://127.0.0.1:6379',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.PORT).toBe(3000);
      expect(result.data.LOG_LEVEL).toBe('info');
      expect(result.data.SERVER_RUNTIME).toBeUndefined();
    }
  });

  it('lists missing required variable names', () => {
    const result = parseEnv({});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidKeys).toEqual(['DATABASE_URL', 'REDIS_URL']);
    }
  });

  it('rejects invalid PORT and SERVER_RUNTIME values', () => {
    const result = parseEnv({
      DATABASE_URL: 'postgres://postgres:fixture@127.0.0.1:5432/chosen8',
      REDIS_URL: 'redis://127.0.0.1:6379',
      PORT: '70000',
      SERVER_RUNTIME: 'deno',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidKeys).toEqual(['PORT', 'SERVER_RUNTIME']);
    }
  });
});

describe('env.ts fail-fast startup (negative secret-leak checks)', () => {
  it('exits non-zero naming missing DATABASE_URL and never prints REDIS_URL secret', () => {
    const redisSecret = 'super-secret-redis-token-xyz987';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      REDIS_URL: `redis://:${redisSecret}@127.0.0.1:6379`,
    };
    delete env.DATABASE_URL;

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: serverDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('DATABASE_URL');
    expect(combined).not.toContain(redisSecret);
  });

  it('exits non-zero naming invalid SERVER_RUNTIME and never prints DATABASE_URL secret', () => {
    const dbSecret = 'super-secret-pg-password-abc123';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:5432/chosen8`,
      REDIS_URL: 'redis://127.0.0.1:6379',
      SERVER_RUNTIME: 'invalid-runtime-value',
    };

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: serverDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('SERVER_RUNTIME');
    expect(combined).not.toContain(dbSecret);
    expect(combined).not.toContain('invalid-runtime-value');
  });
});
