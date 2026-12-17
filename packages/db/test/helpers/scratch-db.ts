import { randomBytes } from 'node:crypto';
import postgres from 'postgres';

export interface ScratchDatabase {
  readonly name: string;
  readonly url: string;
  drop(): Promise<void>;
}

/**
 * Creates a fresh empty PostgreSQL database next to `baseUrl` for isolated
 * migration integration tests and returns a cleanup handle.
 */
export async function createScratchDatabase(baseUrl: string): Promise<ScratchDatabase> {
  const parsed = new URL(baseUrl);
  const name = `chosen8_mig_${randomBytes(4).toString('hex')}`;

  const adminUrl = new URL(baseUrl);
  adminUrl.pathname = '/postgres';

  const admin = postgres(adminUrl.toString(), { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }

  parsed.pathname = `/${name}`;
  const url = parsed.toString();

  return {
    name,
    url,
    async drop(): Promise<void> {
      const cleanup = postgres(adminUrl.toString(), { max: 1, connect_timeout: 10, onnotice: () => {} });
      try {
        await cleanup.unsafe(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
        );
        await cleanup.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
      } finally {
        await cleanup.end({ timeout: 5 });
      }
    },
  };
}
