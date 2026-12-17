// The database schema, one file per feature area. Migrations are generated from this entry
// (`bun run db:generate`); a table reaches the database only through a migration.
export * from './auth.ts';
export * from './profiles.ts';
export * from './matches.ts';
