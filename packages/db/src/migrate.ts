import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
 * Validates that `databaseUrl` is a well-formed PostgreSQL URL without ever
 * echoing the URL or its credentials in error messages (FR-018).
 */
export function assertValidDatabaseUrl(databaseUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('Invalid DATABASE_URL: malformed URL');
  }
  if (
    (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') ||
    parsed.hostname.length === 0
  ) {
    throw new Error('Invalid DATABASE_URL: expected postgres:// or postgresql:// with a host');
  }
}

function safeConnectionError(err: unknown): Error {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown };
    if (typeof rec.code === 'string' && rec.code.length > 0) {
      return new Error(`Database connection failed (${rec.code})`);
    }
  }
  return new Error('Database connection failed');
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
    if (!existsSync(sqlPath)) {
      throw new Error(`Migration file missing for "${entry.tag}": expected ${entry.tag}.sql`);
    }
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

async function readLedger(
  tx: postgres.TransactionSql,
): Promise<MigrationRecord[]> {
  const rows = await tx.unsafe<{ id: number; hash: string; created_at: string }[]>(
    'SELECT id, hash, created_at FROM "drizzle"."__drizzle_migrations" ORDER BY id ASC',
  );
  return rows.map((row) => ({
    id: row.id,
    hash: row.hash,
    created_at: Number(row.created_at),
  }));
}

function verifyLedgerAgainstPlan(
  records: readonly MigrationRecord[],
  plan: readonly MigrationEntry[],
): void {
  if (records.length > plan.length) {
    throw new Error(
      `Database schema is ahead of migration files: database has ${records.length} applied migrations, journal has ${plan.length}`,
    );
  }

  for (let i = 0; i < records.length; i += 1) {
    const recorded = records[i];
    const entry = plan[i];
    if (recorded && entry && recorded.hash !== entry.hash) {
      throw new Error(
        `Migration checksum mismatch for "${entry.tag}": recorded ${recorded.hash}, found ${entry.hash}`,
      );
    }
  }
}

/**
 * Applies all pending SQL migrations in order. Each step acquires a
 * transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock`),
 * re-reads and verifies the ledger inside that transaction, and applies the
 * SQL and ledger insert atomically so a recycled connection can never run
 * unlocked and a failed migration leaves the database unchanged.
 */
export async function runMigrations(options: MigrateOptions): Promise<MigrateResult> {
  assertValidDatabaseUrl(options.databaseUrl);
  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder;
  const plan = readMigrationPlan(migrationsFolder);

  const sql = postgres(options.databaseUrl, {
    max: 1,
    max_lifetime: null,
    connect_timeout: 10,
    onnotice: () => {},
  });

  try {
    // Ensure ledger schema & table exist and verify current state under the xact lock.
    let initialRecords: MigrationRecord[];
    try {
      initialRecords = await sql.begin(async (tx) => {
        await tx.unsafe(`SELECT pg_advisory_xact_lock(${MIGRATION_ADVISORY_LOCK_KEY})`);
        await tx.unsafe('CREATE SCHEMA IF NOT EXISTS "drizzle"');
        await tx.unsafe(`
          CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
            id SERIAL PRIMARY KEY,
            hash text NOT NULL,
            created_at bigint NOT NULL
          )
        `);
        const records = await readLedger(tx);
        verifyLedgerAgainstPlan(records, plan);
        return records;
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.startsWith('Database schema is ahead') ||
          err.message.startsWith('Migration checksum mismatch'))
      ) {
        throw err;
      }
      throw safeConnectionError(err);
    }

    const applied: string[] = [];
    const skipped: string[] = [];
    let latestRecords = initialRecords;

    for (let i = 0; i < plan.length; i += 1) {
      const entry = plan[i];
      if (!entry) continue;

      const stepOutcome = await sql.begin(async (tx) => {
        await tx.unsafe(`SELECT pg_advisory_xact_lock(${MIGRATION_ADVISORY_LOCK_KEY})`);
        const current = await readLedger(tx);
        verifyLedgerAgainstPlan(current, plan);

        if (i < current.length) {
          return { didApply: false, records: current };
        }

        const statements = entry.sql
          .split('--> statement-breakpoint')
          .map((part) => part.trim())
          .filter((part) => part.length > 0);

        try {
          for (const statement of statements) {
            await tx.unsafe(statement);
          }
          await tx.unsafe(
            'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)',
            [entry.hash, entry.when],
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new Error(`Migration "${entry.tag}" failed and was rolled back: ${detail}`);
        }

        const updated = await readLedger(tx);
        return { didApply: true, records: updated };
      });

      if (stepOutcome.didApply) {
        applied.push(entry.tag);
      } else {
        skipped.push(entry.tag);
      }
      latestRecords = stepOutcome.records;
    }

    return { applied, skipped, records: latestRecords };
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}
