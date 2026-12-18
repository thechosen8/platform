import { randomBytes, randomInt } from 'node:crypto';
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
/** The server's `TERMS_VERSION` and `PRIVACY_VERSION` defaults, which a sign-up must send. */
export const TERMS = { termsVersion: 'draft-1', privacyVersion: 'draft-1' };

// Mail is read back from a Mailpit (deploy/compose.dev.yaml, the CI job's service, or a scratch
// container): MAILPIT_SMTP_PORT is where it takes mail, MAILPIT_API_URL where it shows it.
export const mailpitSmtpPort = process.env['MAILPIT_SMTP_PORT'];
export const mailpitApiUrl = process.env['MAILPIT_API_URL']?.replace(/\/+$/, '');
const hasMailpit = Boolean(mailpitSmtpPort && mailpitApiUrl);
/** The tests that read mail: skipped without a Mailpit, except in CI, where a missing one is an error. */
export const skipMailTests = skipAccountsTests || (!hasMailpit && !requireDatabase);

/** A handle nobody else in this run has: letters only, so no rule about reserved names meets it. */
export function freshHandle(): string {
  return `zq${Array.from(randomBytes(10), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;
}

/** A made-up address nobody else in this run, or an earlier one, has. */
export function freshEmail(label = 'player'): string {
  return `${label}-${randomBytes(6).toString('hex')}@example.test`;
}

/** The body of a sign-up that passes every check (contracts/http-api.md section 1). */
export function signUpBody(email: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { email, password: PASSWORD, handle: freshHandle(), ...TERMS, ageConfirmed: true, ...overrides };
}

export const VERIFY_LINK = /\/verify\/([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/;
export const RESET_LINK = /\/reset\/([A-Za-z0-9]{20,})(?![A-Za-z0-9])/;

export interface Mail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Every mail Mailpit holds for `address`, newest first. */
export async function mailsTo(address: string): Promise<Mail[]> {
  if (!mailpitApiUrl) throw new Error('MAILPIT_API_URL and MAILPIT_SMTP_PORT must be set in CI for the mail tests');
  const search = await fetch(`${mailpitApiUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
  const { messages } = (await search.json()) as { messages: Array<{ ID: string; Subject: string }> };
  const mails: Mail[] = [];
  for (const summary of messages) {
    const full = (await (await fetch(`${mailpitApiUrl}/api/v1/message/${summary.ID}`)).json()) as { Text: string; HTML: string };
    mails.push({ subject: summary.Subject, text: full.Text, html: full.HTML });
  }
  return mails;
}

/** Waits until Mailpit holds `count` mails for `address` (a mail is sent after the answer, not before) and returns them, newest first. */
export async function waitForMails(address: string, count = 1, timeoutMs = 10_000): Promise<Mail[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mails = await mailsTo(address);
    if (mails.length >= count) return mails;
    if (Date.now() > deadline) throw new Error(`expected ${count} mail(s), found ${mails.length}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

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
  /** The server process `request` and `output` use: the first one, or the one `use` names. */
  readonly server: SpawnedServer;
  /**
   * Another server process over the same database, with the first one's settings and `env` over
   * them, on `port` (a fresh one unless given: the first one's again once it was stopped). It is
   * stopped by `stop()` with the rest.
   */
  spawn(env?: Record<string, string | undefined>, port?: number, options?: { readonly stdin?: 'pipe' }): Promise<SpawnedServer>;
  /** Makes `server` the process that `server`, `request` and `output` stand for. */
  use(server: SpawnedServer): void;
  readonly sql: ReturnType<typeof postgres>;
  readonly webOrigin: string;
  /** Everything handed out that must never show up in the server's output. */
  readonly secrets: string[];
  request(path: string, init?: RequestInput): Promise<Response>;
  /** `POST /api/auth/sign-in/anonymous` from the web origin and `address` (a fresh one unless given). */
  guestSignIn(address?: string | null, headers?: Record<string, string>): Promise<Response>;
  newGuest(address?: string): Promise<SignedIn>;
  /**
   * Signs up (which signs nobody in) and then signs in with the password, from `address` (a
   * fresh one unless given). The sign-up itself always comes from a fresh address: sign-ups
   * are limited to 5 an hour per address, and a local Redis outlives a test run.
   */
  newAccount(address?: string): Promise<SignedIn & { email: string; handle: string }>;
  signUp(body: unknown, headers?: Record<string, string>): Promise<Response>;
  /** `POST /api/auth/sign-in/email` from the web origin and `address` (a fresh one unless given). */
  signIn(email: string, password?: string, address?: string | null, headers?: Record<string, string>): Promise<Response>;
  /** `POST /api/auth/request-password-reset` from the web origin and `address` (a fresh one unless given). */
  askReset(email: unknown, address?: string | null): Promise<Response>;
  /** A JSON `POST` from the web origin, with the session cookie when one is given. */
  post(path: string, body: unknown, cookie?: string, headers?: Record<string, string>): Promise<Response>;
  /** The token of the newest verification link mailed to `address`. */
  verifyToken(address: string, count?: number): Promise<string>;
  /** The token of the newest reset link mailed to `address`. */
  resetToken(address: string, count?: number): Promise<string>;
  sessionOf(response: Response): Omit<SignedIn, 'userId'>;
  count(table: 'user' | 'profiles' | 'session'): Promise<number>;
  output(): string;
  stop(): Promise<void>;
}

export async function startAccountsServer(
  runtime: RuntimeName,
  env: Record<string, string | undefined> = {},
  options: { readonly entry?: string; readonly stdin?: 'pipe' } = {},
): Promise<AccountsServer> {
  if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for the accounts tests');
  const scratch: ScratchDatabase = await createScratchDatabase(baseDatabaseUrl);
  let sql: ReturnType<typeof postgres> | undefined;
  let server: SpawnedServer | undefined;
  try {
    await runMigrations({ databaseUrl: scratch.url });
    sql = postgres(scratch.url, { max: 2, onnotice: () => {} });
    const port = await getFreePort();
    const webOrigin = `http://127.0.0.1:${port}`;
    const settings = {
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
      // With a Mailpit at hand the server's mail goes there; it has no TLS and no login.
      ...(hasMailpit ? { SMTP_HOST: '127.0.0.1', SMTP_PORT: mailpitSmtpPort, SMTP_REQUIRE_TLS: 'false' } : {}),
      ...env,
    };
    const spawnWith = (overrides: Record<string, string | undefined>, on: number, more: { readonly stdin?: 'pipe' } = {}): Promise<SpawnedServer> =>
      spawnServer({
        runtime,
        port: on,
        env: { ...settings, ...overrides },
        readyTimeoutMs: 20_000,
        ...(options.entry === undefined ? {} : { entry: options.entry }),
        ...more,
      });
    server = await spawnWith({}, port, options.stdin === undefined ? {} : { stdin: options.stdin });
    return build(scratch, sql, server, webOrigin, spawnWith);
  } catch (error) {
    await server?.stop();
    await sql?.end({ timeout: 5 });
    await scratch.drop();
    throw error;
  }
}

type SpawnWith = (overrides: Record<string, string | undefined>, port: number, more?: { readonly stdin?: 'pipe' }) => Promise<SpawnedServer>;

function build(scratch: ScratchDatabase, sql: ReturnType<typeof postgres>, first: SpawnedServer, webOrigin: string, spawnWith: SpawnWith): AccountsServer {
  let server = first;
  const spawned = new Set<SpawnedServer>([first]);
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

  const post: AccountsServer['post'] = (path, body, cookie, headers = {}) =>
    request(path, { method: 'POST', headers: { origin: webOrigin, ...(cookie === undefined ? {} : { cookie }), ...headers }, body });
  const signUp: AccountsServer['signUp'] = (body, headers = {}) => post('/api/auth/sign-up/email', body, undefined, { 'x-forwarded-for': freshAddress(), ...headers });
  const signIn: AccountsServer['signIn'] = (email, password = PASSWORD, address = freshAddress(), headers = {}) =>
    post('/api/auth/sign-in/email', { email, password }, undefined, { ...(address === null ? {} : { 'x-forwarded-for': address }), ...headers });
  const askReset: AccountsServer['askReset'] = (email, address = freshAddress()) =>
    post('/api/auth/request-password-reset', { email }, undefined, address === null ? {} : { 'x-forwarded-for': address });
  const tokenIn = async (address: string, count: number, pattern: RegExp): Promise<string> => {
    const [newest] = await waitForMails(address, count);
    const token = pattern.exec(newest?.text ?? '')?.[1] ?? '';
    expect(token, 'a link in the newest mail').not.toBe('');
    secrets.push(token);
    return token;
  };

  return {
    get server() {
      return server;
    },
    async spawn(env = {}, port, more) {
      const child = await spawnWith(env, port ?? (await getFreePort()), more);
      spawned.add(child);
      return child;
    },
    use(next) {
      spawned.add(next);
      server = next;
    },
    sql,
    webOrigin,
    secrets,
    request,
    sessionOf,
    guestSignIn,
    post,
    signUp,
    signIn,
    askReset,
    verifyToken: (address, count = 1) => tokenIn(address, count, VERIFY_LINK),
    resetToken: (address, count = 1) => tokenIn(address, count, RESET_LINK),
    async newGuest(address) {
      const response = await guestSignIn(address);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, ...sessionOf(response) };
    },
    async newAccount(address = freshAddress()) {
      seq += 1;
      const email = freshEmail(`player-${server.runtime}-${seq}`);
      const handle = freshHandle();
      expect((await signUp(signUpBody(email, { handle }))).status).toBe(200);
      const response = await signIn(email, PASSWORD, address);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { user: { id: string } };
      return { userId: body.user.id, email, handle, ...sessionOf(response) };
    },
    async count(table) {
      const rows = await sql<Array<{ n: number }>>`select count(*)::int as n from ${sql(table)}`;
      return rows[0]?.n ?? -1;
    },
    output: () => `${server.getStdout()}\n${server.getStderr()}`,
    async stop() {
      // Every process, also one a test failed to stop: none is left running.
      await Promise.all([...spawned].map((child) => child.stop()));
      await sql.end({ timeout: 5 });
      await scratch.drop();
    },
  };
}
