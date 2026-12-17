import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrate.ts';
import { createScratchDatabase } from './helpers/scratch-db.ts';

const baseDatabaseUrl = process.env.DATABASE_URL;

function makeTempMigrations(entries: readonly { tag: string; sql: string }[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'chosen8-mig-'));
  mkdirSync(join(dir, 'meta'), { recursive: true });
  const journal = {
    version: '7',
    dialect: 'postgresql',
    entries: entries.map((e, idx) => ({
      idx,
      version: '7',
      when: 1797480000000 + idx * 1000,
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

describe('migration atomicity and concurrency (T039, FR-024, FR-025)', () => {
  it.skipIf(!baseDatabaseUrl)(
    'rolls back a partially failing migration completely and names the failing migration',
    async () => {
      const scratch = await createScratchDatabase(baseDatabaseUrl!);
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
        await expect(
          runMigrations({ databaseUrl: scratch.url, migrationsFolder: tempDir }),
        ).rejects.toThrowError(/0001_broken/);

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

  it.skipIf(!baseDatabaseUrl)(
    'serialises two concurrent migration runs with a PostgreSQL advisory lock',
    async () => {
      const scratch = await createScratchDatabase(baseDatabaseUrl!);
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

        // Exactly one caller applied the migration; the other waited and saw it already applied.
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
