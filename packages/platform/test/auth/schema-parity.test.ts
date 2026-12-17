import type { Database } from '@chosen8/db/client';
import * as schema from '@chosen8/db/schema';
import { getAuthTables } from 'better-auth/db';
import { getTableConfig, PgDialect, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { buildAuthOptions } from '../../src/auth/index.ts';
import { HANDLE_PATTERN } from '../../src/handles/format.ts';
import { accountSettings } from './helpers.ts';

// The library's four tables are written by hand in packages/db/src/schema/auth.ts. This test
// asks the installed library which tables and fields it uses for our configuration and compares
// them with those tables, so a library upgrade that adds, removes or changes a field fails here
// instead of at run time (tasks T009).

/** The tables for the configuration the server runs: the real options of `createAuth`. */
const libraryTables = getAuthTables(
  buildAuthOptions({
    db: {} as Database,
    secret: 'fixture-auth-secret-0123456789-abcdef',
    baseUrl: 'https://play.chosen8.example',
    allowedOrigins: ['https://play.chosen8.example'],
    google: { clientId: 'fixture-id', clientSecret: 'fixture-secret' },
    discord: { clientId: 'fixture-id', clientSecret: 'fixture-secret' },
    log: () => {},
    ...accountSettings(),
  }),
);

/** What the platform adds to the library's tables, by table: the only allowed differences. */
const PLATFORM_COLUMNS: Record<string, readonly string[]> = {
  user: ['deletedAt'],
  session: [],
  account: [],
  verification: [],
};

const COLUMN_TYPE: Record<string, string> = {
  string: 'PgText',
  boolean: 'PgBoolean',
  date: 'PgTimestamp',
};

function snakeCase(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase();
}

function tableOf(model: string): PgTable {
  const table = (schema as Record<string, unknown>)[model];
  expect(table, `packages/db exports no table "${model}"`).toBeDefined();
  return table as PgTable;
}

function columnsOf(model: string): Record<string, PgColumn> {
  return tableOf(model) as unknown as Record<string, PgColumn>;
}

describe('the auth tables match what the installed library uses', () => {
  it('has exactly the library\'s tables: user, session, account, verification', () => {
    expect(Object.keys(libraryTables).sort()).toEqual(['account', 'session', 'user', 'verification']);
    for (const [key, table] of Object.entries(libraryTables)) {
      expect(table.modelName, key).toBe(key);
      expect(getTableConfig(tableOf(key)).name, key).toBe(key);
    }
  });

  for (const [model, table] of Object.entries(libraryTables)) {
    describe(model, () => {
      it('has every field of the library and nothing else but the platform\'s own columns', () => {
        const ours = getTableConfig(tableOf(model)).columns;
        const byKey = columnsOf(model);
        const ourKeys = Object.keys(byKey).filter((key) => ours.includes(byKey[key] as PgColumn));
        const expected = ['id', ...Object.keys(table.fields), ...(PLATFORM_COLUMNS[model] ?? [])];
        expect(ourKeys.sort()).toEqual(expected.sort());
      });

      it('has a text primary key "id"', () => {
        const id = columnsOf(model)['id'];
        expect(id?.columnType).toBe('PgText');
        expect(id?.primary).toBe(true);
        expect(id?.name).toBe('id');
      });

      for (const [field, attributes] of Object.entries(table.fields)) {
        it(`${field}: type, null rule, uniqueness and reference`, () => {
          const column = columnsOf(model)[field];
          expect(column, `missing column for ${model}.${field}`).toBeDefined();
          if (column === undefined) return;

          // The library addresses the column by the property name; the database name is ours.
          expect(attributes.fieldName ?? field).toBe(field);
          expect(column.name).toBe(snakeCase(field));

          expect(typeof attributes.type).toBe('string');
          expect(column.columnType).toBe(COLUMN_TYPE[attributes.type as string]);
          if (attributes.type === 'date') {
            expect((column as unknown as { withTimezone: boolean }).withTimezone).toBe(true);
          }
          expect(column.notNull).toBe(attributes.required !== false);
          expect(column.isUnique).toBe(attributes.unique === true);

          const foreignKeys = getTableConfig(tableOf(model)).foreignKeys.filter((key) => key.reference().columns.includes(column));
          if (attributes.references === undefined) {
            expect(foreignKeys).toHaveLength(0);
          } else {
            expect(foreignKeys).toHaveLength(1);
            const reference = foreignKeys[0]?.reference();
            expect(reference?.foreignTable).toBe(tableOf(attributes.references.model));
            expect(reference?.foreignColumns.map((foreign) => foreign.name)).toEqual([attributes.references.field]);
            expect(foreignKeys[0]?.onDelete).toBe(attributes.references.onDelete ?? 'cascade');
          }

          const indexed = getTableConfig(tableOf(model)).indexes.some((index) => {
            const columns = index.config.columns as readonly { name?: string }[];
            return !index.config.unique && columns.length === 1 && columns[0]?.name === column.name;
          });
          expect(indexed, 'a plain index on this column').toBe(attributes.index === true && attributes.unique !== true);

          // A value the library does not send must have a default in the database, or be optional.
          if (typeof attributes.defaultValue === 'boolean') {
            expect(column.default).toBe(attributes.defaultValue);
          }
        });
      }
    });
  }

  it('adds user.deleted_at as an optional timestamp the library does not know about', () => {
    const deletedAt = columnsOf('user')['deletedAt'];
    expect(deletedAt?.name).toBe('deleted_at');
    expect(deletedAt?.columnType).toBe('PgTimestamp');
    expect(deletedAt?.notNull).toBe(false);
    expect(Object.keys(libraryTables['user']?.fields ?? {})).not.toContain('deletedAt');
  });

  it('keeps one provider account from belonging to two users (data-model.md account.account_id)', () => {
    const unique = getTableConfig(tableOf('account')).indexes.filter((index) => index.config.unique);
    expect(unique.map((index) => (index.config.columns as readonly { name?: string }[]).map((column) => column.name))).toEqual([
      ['provider_id', 'account_id'],
    ]);
  });
  it('lists every check the platform adds to the library\'s tables: only user.email in lower case', () => {
    const checks = Object.keys(libraryTables).flatMap((model) => getTableConfig(tableOf(model)).checks.map((check) => `${model}.${check.name}`));
    expect(checks).toEqual(['user.user_email_lower_case']);
    const [check] = getTableConfig(tableOf('user')).checks;
    expect(new PgDialect().sqlToQuery(check!.value).sql).toBe('"user"."email" = lower("user"."email")');
  });
});

describe('the handle format in the database is the platform\'s HANDLE_PATTERN', () => {
  it('profiles_handle_format matches the handle against HANDLE_PATTERN.source, and nothing else', () => {
    const check = getTableConfig(tableOf('profiles')).checks.find((candidate) => candidate.name === 'profiles_handle_format');
    expect(check, 'profiles has no check named profiles_handle_format').toBeDefined();
    const query = new PgDialect().sqlToQuery(check!.value);
    expect(query.params).toEqual([]);
    expect(query.sql).toBe(`"profiles"."handle" ~ '${HANDLE_PATTERN.source}'`);
    // The pattern has no quote or backslash, so it means the same to PostgreSQL as to JavaScript.
    expect(HANDLE_PATTERN.source).not.toMatch(/['\\]/);
    expect(HANDLE_PATTERN.flags).toBe('');
  });
});
