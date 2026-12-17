import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type postgres from 'postgres';
import { defaultMigrationsFolder } from '../../src/migrate.ts';

// What the schema tests of every feature ask a real PostgreSQL: which columns a migration made,
// and with which error the database refuses a write.

/** A copy of the migrations folder that ends after its first `count` migrations. The caller removes it. */
export function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'chosen8-mig-upto-'));
  cpSync(defaultMigrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal), 'utf8');
  return dir;
}

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: 'YES' | 'NO';
}

/** Every column of the public schema as `<type>` or `<type> not null`, by table. */
export async function readColumns(sql: postgres.Sql): Promise<Record<string, Record<string, string>>> {
  const rows = await sql<ColumnRow[]>`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position`;
  const tables: Record<string, Record<string, string>> = {};
  for (const row of rows) {
    const table = (tables[row.table_name] ??= {});
    table[row.column_name] = `${row.data_type}${row.is_nullable === 'NO' ? ' not null' : ''}`;
  }
  return tables;
}

/** The tables of `all` that `names` lists. */
export function onlyTables(
  all: Record<string, Record<string, string>>,
  names: readonly string[],
): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(all).filter(([table]) => names.includes(table)));
}

export interface Refusal {
  code: string | undefined;
  constraint: string | undefined;
}

/** The SQLSTATE and constraint name of the error `run` ends with; `accepted` when it does not fail. */
export async function refusal(run: () => Promise<unknown>): Promise<Refusal> {
  try {
    await run();
  } catch (err) {
    const pg = err as { code?: string; constraint_name?: string };
    return { code: pg.code, constraint: pg.constraint_name };
  }
  return { code: 'accepted', constraint: undefined };
}

export const UNIQUE = '23505';
export const FOREIGN_KEY = '23503';
export const NOT_NULL = '23502';
export const CHECK = '23514';
