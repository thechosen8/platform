import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrate.ts';
import { runMigrateCli, selectedCliRuntimes } from './helpers/run-cli.ts';
import { createScratchDatabase } from '../src/testing/scratch-db.ts';

const baseDatabaseUrl = process.env.DATABASE_URL;
const isCi = process.env.REQUIRE_DB_TESTS === '1';

function makeTempMigrations(entries: readonly { tag: string; sql: string }[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'chosen8-mig-'));
  mkdirSync(join(dir, 'meta'), { recursive: true });
  const journal = {
    version: '7',
    dialect: 'postgresql',
    entries: entries.map((e, idx) => ({
      idx,
      version: '7',
      when: 1797489766453 + idx * 1000,
      tag: e.tag,
      breakpoints: true,
    })),
  };
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify(journal, null, 2), 'utf8');
  for (const entry of entries) {
    writeFileSync(join(dir, `${entry.tag}.sql`), entry.sql, 'utf8');
  }
  return dir;
}

describe('migration atomicity, integrity and concurrency (T039, FR-024, FR-025)', () => {
  for (const runtime of selectedCliRuntimes()) {
    it.skipIf(!baseDatabaseUrl && !isCi)(
      `CLI (${runtime}) rolls back a partially failing migration and exits non-zero naming it`,
      async () => {
        if (!baseDatabaseUrl) {
          throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
        }
        const scratch = await createScratchDatabase(baseDatabaseUrl);
        const tempDir = makeTempMigrations([
          {
            tag: '0000_ok',
            sql: 'CREATE TABLE baseline_ok (id integer PRIMARY KEY);',
          },
          {
            tag: '0001_broken',
            sql: [
              'CREATE TABLE should_not_exist (id integer PRIMARY KEY);',
              '--> statement-breakpoint',
              'SELECT * FROM definitely_nonexistent_table_xyz;',
            ].join('\n'),
          },
        ]);

        try {
          const proc = runMigrateCli(runtime, {
            DATABASE_URL: scratch.url,
            MIGRATIONS_FOLDER: tempDir,
          });
          expect(proc.status).toBe(1);
          const errJson = JSON.parse(proc.stderr.trim()) as {
            level: string;
            msg: string;
            error: string;
          };
          expect(errJson.level).toBe('error');
          expect(errJson.msg).toBe('migration_failed');
          expect(errJson.error).toContain('0001_broken');

          const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
          try {
            const tables = await sql<{ tablename: string }[]>`
              SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
            `;
            expect(tables.map((t) => t.tablename)).toEqual(['baseline_ok']);

            const ledger = await sql<{ id: number }[]>`
              SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY id ASC
            `;
            expect(ledger.length).toBe(1);
          } finally {
            await sql.end({ timeout: 5 });
          }
        } finally {
          rmSync(tempDir, { recursive: true, force: true });
          await scratch.drop();
        }
      },
      15_000,
    );
  }

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'rejects an edited already-applied migration with a checksum mismatch error naming it',
    async () => {
      if (!baseDatabaseUrl) {
        throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
      }
      const scratch = await createScratchDatabase(baseDatabaseUrl);
      const tempDir = makeTempMigrations([
        { tag: '0000_immutable', sql: 'CREATE TABLE t_immutable (id integer PRIMARY KEY);' },
      ]);

      try {
        await runMigrations({ databaseUrl: scratch.url, migrationsFolder: tempDir });
        writeFileSync(
          join(tempDir, '0000_immutable.sql'),
          'CREATE TABLE t_immutable (id integer PRIMARY KEY, extra text);',
          'utf8',
        );

        await expect(
          runMigrations({ databaseUrl: scratch.url, migrationsFolder: tempDir }),
        ).rejects.toThrowError(/Migration checksum mismatch.*0000_immutable/);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    15_000,
  );

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'fails when the database ledger is ahead of the journal, naming both counts',
    async () => {
      if (!baseDatabaseUrl) {
        throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
      }
      const scratch = await createScratchDatabase(baseDatabaseUrl);
      const newerDir = makeTempMigrations([
        { tag: '0000_first', sql: 'CREATE TABLE t_first (id integer PRIMARY KEY);' },
        { tag: '0001_second', sql: 'CREATE TABLE t_second (id integer PRIMARY KEY);' },
      ]);
      const olderDir = makeTempMigrations([
        { tag: '0000_first', sql: 'CREATE TABLE t_first (id integer PRIMARY KEY);' },
      ]);

      try {
        await runMigrations({ databaseUrl: scratch.url, migrationsFolder: newerDir });
        await expect(
          runMigrations({ databaseUrl: scratch.url, migrationsFolder: olderDir }),
        ).rejects.toThrowError(/ahead.*2.*1/);
      } finally {
        rmSync(newerDir, { recursive: true, force: true });
        rmSync(olderDir, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    15_000,
  );

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'serialises two concurrent migration runs with a transaction-scoped advisory lock',
    async () => {
      if (!baseDatabaseUrl) {
        throw new Error('DATABASE_URL must be set in CI for PostgreSQL migration tests');
      }
      const scratch = await createScratchDatabase(baseDatabaseUrl);
      const tempDir = makeTempMigrations([
        {
          tag: '0000_slow_concurrent',
          sql: [
            'SELECT pg_sleep(0.25);',
            '--> statement-breakpoint',
            'CREATE TABLE concurrent_check (id integer PRIMARY KEY);',
          ].join('\n'),
        },
      ]);

      try {
        const [r1, r2] = await Promise.all([
          runMigrations({ databaseUrl: scratch.url, migrationsFolder: tempDir }),
          runMigrations({ databaseUrl: scratch.url, migrationsFolder: tempDir }),
        ]);

        const totalApplied = r1.applied.length + r2.applied.length;
        expect(totalApplied).toBe(1);
        expect(r1.records.length).toBe(1);
        expect(r2.records.length).toBe(1);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    15_000,
  );
});
