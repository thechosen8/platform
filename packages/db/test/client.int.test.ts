import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../src/client.ts';
import { runMigrations } from '../src/migrate.ts';
import { user } from '../src/schema/index.ts';
import { createScratchDatabase, type ScratchDatabase } from '../src/testing/scratch-db.ts';

const baseDatabaseUrl = process.env.DATABASE_URL;
const isCi = process.env.REQUIRE_DB_TESTS === '1';

describe('createDatabase', () => {
  it('refuses a malformed address without repeating it', () => {
    const secret = 'fixture/pass-77';
    expect(() => createDatabase({ databaseUrl: `postgres://postgres:${secret}@127.0.0.1:5432/x` })).toThrowError(/Invalid DATABASE_URL/);
    try {
      createDatabase({ databaseUrl: `postgres://postgres:${secret}@127.0.0.1:5432/x` });
    } catch (err) {
      expect(String(err)).not.toContain('pass-77');
    }
  });
});

describe.skipIf(!baseDatabaseUrl && !isCi)('the database handle and its transaction scope', () => {
  let scratch: ScratchDatabase;
  let database: DatabaseHandle;
  let counter = 0;

  const fixtureUser = () => {
    counter += 1;
    return { id: `client-fixture-${counter}`, name: '', email: `client-fixture-${counter}@placeholder.invalid` };
  };
  const exists = async (id: string) => (await database.db.select({ id: user.id }).from(user).where(eq(user.id, id))).length === 1;

  beforeAll(async () => {
    if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for PostgreSQL tests');
    scratch = await createScratchDatabase(baseDatabaseUrl);
    await runMigrations({ databaseUrl: scratch.url });
    database = createDatabase({ databaseUrl: scratch.url, maxConnections: 3 });
  }, 20_000);

  afterAll(async () => {
    await database.close();
    await scratch.drop();
  });

  it('commits what a transaction wrote when it resolves', async () => {
    const row = fixtureUser();
    const result = await database.transaction(async (tx) => {
      await tx.insert(user).values(row);
      return 'done';
    });
    expect(result).toBe('done');
    expect(await exists(row.id)).toBe(true);
  });

  it('rolls back what a transaction wrote when it rejects', async () => {
    const row = fixtureUser();
    const attempt = database.transaction(async (tx) => {
      await tx.insert(user).values(row);
      throw new Error('stop');
    });
    await expect(attempt).rejects.toThrow('stop');
    expect(await exists(row.id)).toBe(false);
  });

  it('sends queries made through `db` inside a transaction into that transaction', async () => {
    // This is how a library that was handed `db` at start-up joins the platform's transaction.
    const row = fixtureUser();
    const attempt = database.transaction(async () => {
      expect(database.inTransaction()).toBe(true);
      await database.db.insert(user).values(row);
      expect(await exists(row.id)).toBe(true);
      throw new Error('stop');
    });
    await expect(attempt).rejects.toThrow('stop');
    expect(await exists(row.id)).toBe(false);
    expect(database.inTransaction()).toBe(false);
  });

  it('lets code called from a transaction that a library started on `db` see that transaction', async () => {
    const row = fixtureUser();
    const libraryDb = database.db;
    const attempt = libraryDb.transaction(async () => {
      // A hook of the platform, called by the library inside its own transaction.
      expect(database.inTransaction()).toBe(true);
      await database.db.insert(user).values(row);
      throw new Error('the library failed after the hook');
    });
    await expect(attempt).rejects.toThrow('the library failed after the hook');
    expect(await exists(row.id)).toBe(false);
  });

  it('makes a transaction inside a transaction a savepoint: the inner one can fail alone', async () => {
    const outer = fixtureUser();
    const inner = fixtureUser();
    await database.transaction(async (tx) => {
      await tx.insert(user).values(outer);
      const nested = database.db.transaction(async (savepoint) => {
        await savepoint.insert(user).values(inner);
        throw new Error('inner');
      });
      await expect(nested).rejects.toThrow('inner');
    });
    expect(await exists(outer.id)).toBe(true);
    expect(await exists(inner.id)).toBe(false);
  });

  it('keeps two transactions that run at the same time apart', async () => {
    const kept = fixtureUser();
    const dropped = fixtureUser();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = database.transaction(async () => {
      await database.db.insert(user).values(kept);
      await gate;
    });
    const second = database.transaction(async () => {
      await database.db.insert(user).values(dropped);
      release();
      throw new Error('second fails');
    });
    await expect(second).rejects.toThrow('second fails');
    await first;
    expect(await exists(kept.id)).toBe(true);
    expect(await exists(dropped.id)).toBe(false);
  });
});
