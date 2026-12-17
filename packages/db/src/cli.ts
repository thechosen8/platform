import { runMigrations } from './migrate.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'migration_failed',
      error: 'Missing required environment variable: DATABASE_URL',
    }),
  );
  process.exit(1);
}

const migrationsFolder = process.env.MIGRATIONS_FOLDER;

runMigrations({
  databaseUrl,
  ...(migrationsFolder ? { migrationsFolder } : {}),
})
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
          appliedAt: new Date().toISOString(),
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
