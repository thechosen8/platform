import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { assertValidDatabaseUrl } from './migrate.ts';
import * as schema from './schema/index.ts';

/** The Drizzle database over this package's schema. A transaction has the same shape. */
export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseOptions {
  readonly databaseUrl: string;
  /** Connections in the pool; 10 unless given. */
  readonly maxConnections?: number | undefined;
}

export interface DatabaseHandle {
  /**
   * The database. Inside `transaction` (in the same async context) every query through this
   * object runs in that transaction, also the queries of a library that was handed this object
   * at start-up. That is what lets the platform's own writes and the authentication library's
   * writes commit or roll back together (specs/003-accounts-profiles/research.md, wave 2).
   */
  readonly db: Database;
  /**
   * Runs `run` in one transaction: it commits when `run` resolves and rolls back when it
   * rejects. Called inside another transaction it is a savepoint of that one.
   *
   * Two limits, both from one transaction being one connection:
   * - Inside a transaction, start nested transactions one after the other, never in parallel
   *   (`Promise.all` over two calls of `transaction`). Two savepoints open at once on one
   *   connection do not nest as the code reads, and a write of one of them is lost without an
   *   error.
   * - Await everything started inside `run` before it returns. Work left running writes after
   *   the commit or the roll-back has gone out, and that write is lost or lands outside the
   *   transaction. For the same reason the authentication library is never given
   *   `advanced.backgroundTasks`: its deferred work would outlive the transaction it began in.
   */
  transaction<T>(run: (tx: Database) => Promise<T>): Promise<T>;
  /** True while the calling async context is inside `transaction`. */
  inTransaction(): boolean;
  close(): Promise<void>;
}

/**
 * Opens the connection pool. Nothing connects until the first query, so this does not fail when
 * the database is down; the health check reports that.
 */
export function createDatabase(options: DatabaseOptions): DatabaseHandle {
  assertValidDatabaseUrl(options.databaseUrl);
  const sql = postgres(options.databaseUrl, {
    max: options.maxConnections ?? 10,
    connect_timeout: 10,
    onnotice: () => {},
  });
  const root: Database = drizzle(sql, { schema });
  const scope = new AsyncLocalStorage<Database>();

  const transaction = <T>(run: (tx: Database) => Promise<T>): Promise<T> => {
    const current = scope.getStore() ?? root;
    return current.transaction((tx) => {
      const inner = tx as unknown as Database;
      return scope.run(inner, () => run(inner));
    });
  };

  // Every property is read from the transaction of the current async context, or from the pool
  // when there is none. `transaction` itself goes through the function above, so a transaction
  // started by a library on this object is seen by the platform code it calls back into.
  const db = new Proxy(root, {
    get(_target, property) {
      if (property === 'transaction') return transaction;
      const current = scope.getStore() ?? root;
      const value: unknown = Reflect.get(current, property, current);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(current) : value;
    },
  });

  return {
    db,
    transaction,
    inTransaction: () => scope.getStore() !== undefined,
    close: () => sql.end({ timeout: 5 }),
  };
}
