import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

export const MIGRATION_ADVISORY_LOCK_KEY = 80080001;

const here = dirname(fileURLToPath(import.meta.url));
export const defaultMigrationsFolder = resolve(here, '..', 'drizzle');

export interface MigrationEntry {
  readonly idx: number;
  readonly tag: string;
  readonly when: number;
  readonly sql: string;
  readonly hash: string;
}

export interface MigrationRecord {
  readonly id: number;
  readonly hash: string;
  readonly created_at: number;
}

export interface MigrateOptions {
  readonly databaseUrl: string;
  readonly migrationsFolder?: string;
}

export interface MigrateResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
  readonly records: readonly MigrationRecord[];
}

interface JournalFile {
  readonly entries: readonly {
    readonly idx: number;
    readonly tag: string;
    readonly when: number;
  }[];
}

/**
 * Reads the ordered Drizzle migration journal and computes SHA-256 hashes for
 * every SQL file in `migrationsFolder`.
 */
export function readMigrationPlan(migrationsFolder: string): readonly MigrationEntry[] {
  const journalPath = join(migrationsFolder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as JournalFile;

  return journal.entries.map((entry) => {
    const sqlPath = join(migrationsFolder, `${entry.tag}.sql`);
    const sqlText = readFileSync(sqlPath, 'utf8');
    const hash = createHash('sha256').update(sqlText).digest('hex');
    return {
      idx: entry.idx,
      tag: entry.tag,
      when: entry.when,
      sql: sqlText,
      hash,
    };
  });
}

/**
 * Applies all pending SQL migrations in order under a PostgreSQL advisory lock.
 * Each migration runs inside its own transaction so a failure leaves the
 * database unchanged and names the failing migration.
 */
export async function runMigrations(options: MigrateOptions): Promise<MigrateResult> {
  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder;
  const plan = readMigrationPlan(migrationsFolder);

  const sql = postgres(options.databaseUrl, {
    max: 1,
    connect_timeout: 10,
    onnotice: () => {},
  });

  let lockHeld = false;
  try {
    await sql`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_KEY})`;
    lockHeld = true;

    await sql`CREATE SCHEMA IF NOT EXISTS "drizzle"`;
    await sql`
      CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint NOT NULL
      )
    `;

    const existingRows = await sql<{ id: number; hash: string; created_at: string }[]>`
      SELECT id, hash, created_at
      FROM "drizzle"."__drizzle_migrations"
      ORDER BY id ASC
    `;

    const existingByIndex = existingRows.map((row) => ({
      id: row.id,
      hash: row.hash,
      created_at: Number(row.created_at),
    }));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (let i = 0; i < plan.length; i += 1) {
      const entry = plan[i];
      if (!entry) continue;

      const recorded = existingByIndex[i];
      if (recorded !== undefined) {
        if (recorded.hash !== entry.hash) {
          throw new Error(
            `Migration checksum mismatch for "${entry.tag}": recorded ${recorded.hash}, found ${entry.hash}`,
          );
        }
        skipped.push(entry.tag);
        continue;
      }

      try {
        await sql.begin(async (tx) => {
          const statements = entry.sql
            .split('--> statement-breakpoint')
            .map((part) => part.trim())
            .filter((part) => part.length > 0);

          for (const statement of statements) {
            await tx.unsafe(statement);
          }

          await tx.unsafe(
            'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)',
            [entry.hash, Date.now()],
          );
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Migration "${entry.tag}" failed and was rolled back: ${detail}`);
      }

      applied.push(entry.tag);
    }

    const finalRows = await sql<{ id: number; hash: string; created_at: string }[]>`
      SELECT id, hash, created_at
      FROM "drizzle"."__drizzle_migrations"
      ORDER BY id ASC
    `;

    const records: MigrationRecord[] = finalRows.map((row) => ({
      id: row.id,
      hash: row.hash,
      created_at: Number(row.created_at),
    }));

    return { applied, skipped, records };
  } finally {
    if (lockHeld) {
      await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_KEY})`.catch(() => {});
    }
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Migration failed: missing required environment variable: DATABASE_URL');
    process.exit(1);
  }

  runMigrations({ databaseUrl })
    .then((result) => {
      if (result.applied.length === 0) {
        console.log(
          JSON.stringify({
            level: 'info',
            msg: 'migrations_up_to_date',
            applied: 0,
            total: result.records.length,
          }),
        );
      } else {
        console.log(
          JSON.stringify({
            level: 'info',
            msg: 'migrations_applied',
            applied: result.applied,
            total: result.records.length,
          }),
        );
      }
      process.exit(0);
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ level: 'error', msg: 'migration_failed', error: message }));
      process.exit(1);
    });
}
