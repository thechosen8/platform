import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defaultMigrationsFolder, readMigrationPlan, runMigrations } from '../src/migrate.ts';
import { createScratchDatabase } from './helpers/scratch-db.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dbPkgDir = resolve(here, '..');
const baseDatabaseUrl = process.env.DATABASE_URL;

describe('migration plan & CLI fail-fast (no database required)', () => {
  it('reads the committed initial migration with a 64-char sha256 hash', () => {
    const plan = readMigrationPlan(defaultMigrationsFolder);
    expect(plan.length).toBeGreaterThanOrEqual(1);
    const first = plan[0];
    expect(first?.tag).toBe('0000_init');
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('exits non-zero naming DATABASE_URL when unset and prints no other secrets', () => {
    const otherSecret = 'secret-value-not-printed-999';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      REDIS_URL: `redis://:${otherSecret}@127.0.0.1:6379`,
    };
    delete env.DATABASE_URL;

    const proc = spawnSync(process.execPath, ['src/migrate.ts'], {
      cwd: dbPkgDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('DATABASE_URL');
    expect(combined).not.toContain(otherSecret);
  });
});

describe('versioned migrations against PostgreSQL (T038)', () => {
  it.skipIf(!baseDatabaseUrl)(
    'records every migration on an empty database and applies nothing on a second run',
    async () => {
      const scratch = await createScratchDatabase(baseDatabaseUrl!);
      try {
        const first = await runMigrations({ databaseUrl: scratch.url });
        expect(first.applied).toEqual(['0000_init']);
        expect(first.skipped).toEqual([]);
        expect(first.records.length).toBe(1);
        expect(first.records[0]?.id).toBe(1);
        expect(first.records[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(first.records[0]?.created_at).toBeGreaterThan(0);

        const second = await runMigrations({ databaseUrl: scratch.url });
        expect(second.applied).toEqual([]);
        expect(second.skipped).toEqual(['0000_init']);
        expect(second.records).toEqual(first.records);
      } finally {
        await scratch.drop();
      }
    },
    15_000,
  );
});
