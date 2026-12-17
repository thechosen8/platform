import { randomInt } from 'node:crypto';
import { runMigrations } from '@chosen8/db/migrate';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import postgres from 'postgres';
import { expect } from 'vitest';
import type { RuntimeName } from '../../src/runtime/adapter.ts';
import { getFreePort, spawnServer, type SpawnedServer } from './spawn-server.ts';

// The real server process over a scratch database, for the accounts tests. Every value is made up.

export const baseDatabaseUrl = process.env['DATABASE_URL'];
export const requireDatabase = process.env['REQUIRE_DB_TESTS'] === '1';
/** Skipped without PostgreSQL and Redis, except in CI, where a missing one is an error. */
export const skipAccountsTests = !(baseDatabaseUrl && process.env['REDIS_URL']) && !requireDatabase;

export function selectedRuntimes(): readonly RuntimeName[] {
  const requested = process.env['TEST_RUNTIME'];
  return requested === 'bun' || requested === 'node' ? [requested] : ['node', 'bun'];
}

export const OTHER_CLIENT_ORIGIN = 'https://app.chosen8.example';
export const AUTH_SECRET = 'fixture-auth-secret-0123456789-abcdef';
export const PASSWORD = 'fixture-password-1';
export const SESSION_COOKIE = 'chosen8.session_token';

const hex4 = () => randomInt(0x10000).toString(16);

/**
 * A client address nobody else in this run, or in an earlier run within the hour, has used: the
 * guest limit counts per address in Redis, and a local Redis outlives a test run. IPv6 addresses
 * are from the documentation prefix, each in a /64 of its own.
 */
export function freshAddress(): string {
  return `2001:db8:${hex4()}:${hex4()}::${randomInt(1, 0xffff).toString(16)}`;
}

/** The first 64 bits of a fresh network, as `2001:db8:x:y`; append `::1`, `:a:b:c:d` and so on. */
export function freshNetwork(): string {
  return `2001:db8:${hex4()}:${hex4()}`;
}

/** A fresh IPv4 address, from the range kept for benchmarks (198.18.0.0/15). */
export function freshIpv4(): string {
  return `198.${18 + randomInt(2)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

export interface SignedIn {
  readonly userId: string;
  /** `name=value` of the session cookie. */
  readonly cookie: string;
  /** The whole `Set-Cookie` line of the session cookie. */
  readonly cookieLine: string;
  /** The signed token of the `set-auth-token` header. */
  readonly bearer: string;
}

export interface RequestInput {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface AccountsServer {
  readonly server: SpawnedServer;
  readonly sql: ReturnType<typeof postgres>;
  readonly webOrigin: string;
  /** Everything handed out that must never show up in the server's output. */
  readonly secrets: string[];
  request(path: string, init?: RequestInput): Promise<Response>;
  /** `POST /api/auth/sign-in/anonymous` from the web origin and `address` (a fresh one unless given). */
  guestSignIn(address?: string | null, headers?: Record<string, string>): Promise<Response>;
  newGuest(address?: string): Promise<SignedIn>;
  newAccount(address?: string): Promise<SignedIn & { email: string }>;
  sessionOf(response: Response): Omit<SignedIn, 'userId'>;
  count(table: 'user' | 'profiles' | 'session'): Promise<number>;
  output(): string;
  stop(): Promise<void>;
}

export async function startAccountsServer(runtime: RuntimeName, env: Record<string, string | undefined> = {}): Promise<AccountsServer> {
  if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for the accounts tests');
  const scratch: ScratchDatabase = await createScratchDatabase(baseDatabaseUrl);
  let sql: ReturnType<typeof postgres> | undefined;
  let server: SpawnedServer | undefined;
  try {
    await runMigrations({ databaseUrl: scratch.url });
    sql = postgres(scratch.url, { max: 2, onnotice: () => {} });
    const port = await getFreePort();
    const webOrigin = `http://127.0.0.1:${port}`;
    server = await spawnServer({
      runtime,
      port,
      env: {
        DATABASE_URL: scratch.url,
        AUTH_SECRET,
        ALLOWED_ORIGINS: `${webOrigin},${OTHER_CLIENT_ORIGIN}`,
        NODE_ENV: 'production',
        // Vitest sets TEST, with which the library takes a missing client address for 127.0.0.1.
        TEST: undefined,
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
        DISCORD_CLIENT_ID: '',
        DISCORD_CLIENT_SECRET: '',
        SMTP_USER: '',
        SMTP_PASSWORD: '',
        SMTP_SECURE: '',
        ...env,
      },
      readyTimeoutMs: 20_000,
    });
    return build(scratch, sql, server, webOrigin);
  } catch (error) {
    await server?.stop();
    await sql?.end({ timeout: 5 });
    await scratch.drop();
    throw error;
  }
}

function build(scratch: ScratchDatabase, sql: ReturnType<typeof postgres>, server: SpawnedServer, webOrigin: string): AccountsServer {
  const secrets: string[] = [AUTH_SECRET, PASSWORD];
  let seq = 0;

  const request: AccountsServer['request'] = (path, init = {}) =>
    fetch(`${server.url}${path}`, {
      method: init.method ?? 'GET',
      headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'manual',
    });

  const sessionOf: AccountsServer['sessionOf'] = (response) => {
    const cookieLine = response.headers.getSetCookie().find((entry) => entry.startsWith(`${SESSION_COOKIE}=`)) ?? '';
    const cookie = cookieLine.split(';')[0] ?? '';
    const bearer = response.headers.get('set-auth-token') ?? '';
    expect(cookie.length).toBeGreaterThan(SESSION_COOKIE.length + 1);
    expect(bearer).toContain('.');
    const value = cookie.slice(SESSION_COOKIE.length + 1);
    secrets.push(value, decodeURIComponent(value), bearer);
    return { cookie, cookieLine, bearer };
  };

  const guestSignIn: AccountsServer['guestSignIn'] = (address = freshAddress(), headers = {}) =>
    request('/api/auth/sign-in/anonymous', {
      method: 'POST',
      headers: { origin: webOrigin, ...(address === null ? {} : { 'x-forwarded-for': address }), ...headers },
      body: {},
    });

  return {
    server,
    sql,
    webOrigin,
    secrets,
    request,
    sessionOf,
    guestSignIn,
    async newGuest(address) {
      const response = await guestSignIn(address);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, ...sessionOf(response) };
    },
    async newAccount(address = freshAddress()) {
      seq += 1;
      const email = `player-${server.runtime}-${seq}@chosen8.example`;
      const response = await request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { origin: webOrigin, 'x-forwarded-for': address },
        body: { name: '', email, password: PASSWORD },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, email, ...sessionOf(response) };
    },
    async count(table) {
      const rows = await sql<Array<{ n: number }>>`select count(*)::int as n from ${sql(table)}`;
      return rows[0]?.n ?? -1;
    },
    output: () => `${server.getStdout()}\n${server.getStderr()}`,
    async stop() {
      await server.stop();
      await sql.end({ timeout: 5 });
      await scratch.drop();
    },
  };
}
