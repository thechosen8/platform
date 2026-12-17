import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultMigrationsFolder, readMigrationPlan, runMigrations } from '../src/migrate.ts';
import { runMigrateCli, selectedCliRuntimes } from './helpers/run-cli.ts';
import { createScratchDatabase } from '../src/testing/scratch-db.ts';

const baseDatabaseUrl = process.env.DATABASE_URL;
const isCi = process.env.REQUIRE_DB_TESTS === '1';

describe('migration plan & CLI fail-fast (no database required)', () => {
  it('reads the generated initial migration with a 64-char sha256 hash', () => {
    const plan = readMigrationPlan(defaultMigrationsFolder);
    expect(plan.length).toBeGreaterThanOrEqual(1);
    const first = plan[0];
    expect(first?.tag).toBe('0000_init');
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names the migration when a journal entry SQL file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chosen8-missing-mig-'));
    try {
      mkdirSync(join(dir, 'meta'), { recursive: true });
      writeFileSync(
        join(dir, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'postgresql',
          entries: [{ idx: 0, version: '7', when: 1797489766453, tag: '0000_missing_sql', breakpoints: true }],
        }),
        'utf8',
      );
      expect(() => readMigrationPlan(dir)).toThrowError(/0000_missing_sql/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const runtime of selectedCliRuntimes()) {
    it(`CLI (${runtime}) exits 1 with JSON naming DATABASE_URL when unset and prints no other secrets`, () => {
      const otherSecret = 'secret-value-not-printed-999';
      const proc = runMigrateCli(runtime, {
        DATABASE_URL: undefined,
        REDIS_URL: `redis://:${otherSecret}@127.0.0.1:6379`,
      });

      expect(proc.status).toBe(1);
      const parsed = JSON.parse(proc.stderr.trim()) as { level: string; msg: string; error: string };
      expect(parsed.level).toBe('error');
      expect(parsed.msg).toBe('migration_failed');
      expect(parsed.error).toContain('DATABASE_URL');
      expect(`${proc.stdout}\n${proc.stderr}`).not.toContain(otherSecret);
    });

    it(`CLI (${runtime}) rejects malformed DATABASE_URL with '/' in password without leaking the password`, () => {
      const slashPassword = 'my/secret-slash-pass-42';
      const proc = runMigrateCli(runtime, {
        DATABASE_URL: `postgres://postgres:${slashPassword}@127.0.0.1:5432/chosen8`,
      });

      expect(proc.status).toBe(1);
      const combined = `${proc.stdout}\n${proc.stderr}`;
      expect(combined).toContain('Invalid DATABASE_URL');
      expect(combined).not.toContain(slashPassword);
      expect(combined).not.toContain('secret-slash-pass-42');
    });
  }
});

describe('versioned migrations against PostgreSQL (T038)', () => {
  it.skipIf(!baseDatabaseUrl && !isCi)(
    'records every migration with journal when timestamp on an empty DB and applies nothing on a second run',
    async () => {
      if (!baseDatabaseUrl) {
        throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
      }
      const plan = readMigrationPlan(defaultMigrationsFolder);
      const scratch = await createScratchDatabase(baseDatabaseUrl);
      try {
        const first = await runMigrations({ databaseUrl: scratch.url });
        expect(first.applied).toEqual(plan.map((entry) => entry.tag));
        expect(first.skipped).toEqual([]);
        expect(first.records.length).toBe(plan.length);
        expect(first.records[0]?.id).toBe(1);
        expect(first.records[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(first.records[0]?.created_at).toBe(plan[0]?.when);

        const second = await runMigrations({ databaseUrl: scratch.url });
        expect(second.applied).toEqual([]);
        expect(second.skipped).toEqual(plan.map((entry) => entry.tag));
        expect(second.records).toEqual(first.records);
      } finally {
        await scratch.drop();
      }
    },
    15_000,
  );

  for (const runtime of selectedCliRuntimes()) {
    it.skipIf(!baseDatabaseUrl && !isCi)(
      `CLI (${runtime}) logs migrations_applied with appliedAt and then migrations_up_to_date`,
      async () => {
        if (!baseDatabaseUrl) {
          throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
        }
        const scratch = await createScratchDatabase(baseDatabaseUrl);
        try {
          const first = runMigrateCli(runtime, { DATABASE_URL: scratch.url });
          expect(first.status).toBe(0);
          const firstJson = JSON.parse(first.stdout.trim()) as {
            msg: string;
            applied: string[];
            appliedAt: string;
          };
          expect(firstJson.msg).toBe('migrations_applied');
          expect(firstJson.applied).toEqual(readMigrationPlan(defaultMigrationsFolder).map((entry) => entry.tag));
          expect(typeof firstJson.appliedAt).toBe('string');

          const second = runMigrateCli(runtime, { DATABASE_URL: scratch.url });
          expect(second.status).toBe(0);
          const secondJson = JSON.parse(second.stdout.trim()) as { msg: string; applied: number };
          expect(secondJson.msg).toBe('migrations_up_to_date');
          expect(secondJson.applied).toBe(0);
        } finally {
          await scratch.drop();
        }
      },
      15_000,
    );
  }
});
