import { createDatabase, type DatabaseHandle } from '@chosen8/db/client';
import { runMigrations } from '@chosen8/db/migrate';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { AUTH_BASE_PATH, buildAuthOptions, createAccountMail, createAuth, wrapLibraryHandler, type Auth, type AuthConfig, type SignUpRules } from '../../src/auth/index.ts';
import { createRecordingMailer, type RecordingMailer } from '../../src/testing/index.ts';

// Every test file that uses this helper works against PostgreSQL and hashes passwords (an account
// is a sign-up and a sign-in), and some make a database of their own inside a test. On a busy
// machine that is more than the default five seconds.
vi.setConfig({ testTimeout: 30_000 });

export const baseDatabaseUrl = process.env['DATABASE_URL'];
export const requireDatabase = process.env['REQUIRE_DB_TESTS'] === '1';
/** Skip database tests when no database is given, except in CI, where a missing one is an error. */
export const skipDatabaseTests = !baseDatabaseUrl && !requireDatabase;

export const FIXTURE_SECRET = 'fixture-auth-secret-0123456789-abcdef';
export const FIXTURE_PASSWORD = 'fixture-password-1';
/** What the server's `TERMS_VERSION`, `PRIVACY_VERSION` and `MIN_ACCOUNT_AGE` are in these tests. */
export const FIXTURE_SIGN_UP: SignUpRules = { termsVersion: 'draft-1', privacyVersion: 'draft-1', minAccountAge: 16 };

/** A handle nobody else in this run has: letters only, so no rule about reserved names or trailing digits meets it. */
export function freshHandle(): string {
  return `zq${Array.from(randomBytes(10), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;
}

/** The body of a sign-up that passes every check (contracts/http-api.md section 1). */
export function signUpBody(email: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    email,
    password: FIXTURE_PASSWORD,
    handle: freshHandle(),
    termsVersion: FIXTURE_SIGN_UP.termsVersion,
    privacyVersion: FIXTURE_SIGN_UP.privacyVersion,
    ageConfirmed: true,
    ...overrides,
  };
}

/** The settings of `AuthConfig` a test does not care about: a mailer that keeps its mails, and no waiting. */
export function accountSettings(mailer: RecordingMailer = createRecordingMailer()): Pick<AuthConfig, 'mailer' | 'signUp' | 'answerFloorMs' | 'allowSignUpNotice'> {
  return { mailer, signUp: FIXTURE_SIGN_UP, answerFloorMs: 0, allowSignUpNotice: async () => true };
}

/** The cookies of one browser. */
export class Browser {
  private readonly cookies = new Map<string, string>();

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  take(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

export interface AuthFixture {
  readonly scratch: ScratchDatabase;
  readonly database: DatabaseHandle;
  readonly auth: Auth;
  readonly baseUrl: string;
  readonly logs: string[];
  /** Every mail the configuration sent. A mail is started and not waited for: use `mailTo`. */
  readonly mailer: RecordingMailer;
  /** Waits for the next mail to `address` and returns its text part. */
  mailTo(address: string, from?: number): Promise<string>;
  post(browser: Browser, path: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
  get(browser: Browser, pathAndQuery: string, headers?: Record<string, string>): Promise<Response>;
  newGuest(): Promise<{ browser: Browser; id: string; email: string; response: Response }>;
  newAccount(): Promise<{ browser: Browser; id: string; email: string; bearer: string }>;
  close(): Promise<void>;
}

/** A migrated scratch database with the real configuration of `createAuth` on top. */
export async function createAuthFixture(
  overrides: Partial<AuthConfig> = {},
  /** Changes the platform's configuration before the library gets it, to show what one setting alone does. */
  alter?: (options: ReturnType<typeof buildAuthOptions>) => BetterAuthOptions,
): Promise<AuthFixture> {
  if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set in CI for the auth tests');
  const scratch = await createScratchDatabase(baseDatabaseUrl);
  await runMigrations({ databaseUrl: scratch.url });
  const database = createDatabase({ databaseUrl: scratch.url, maxConnections: 4 });
  const baseUrl = overrides.baseUrl ?? 'http://127.0.0.1:3000';
  const logs: string[] = [];
  const mailer = createRecordingMailer();
  const config: AuthConfig = {
    db: database.db,
    secret: FIXTURE_SECRET,
    baseUrl,
    allowedOrigins: [baseUrl],
    log: (line) => logs.push(line),
    ...accountSettings(mailer),
    ...overrides,
  };
  let auth: Auth;
  if (alter === undefined) auth = createAuth(config);
  else {
    // `createAuth` does this itself; an altered configuration gets the same wrappers.
    const mail = createAccountMail(config);
    const altered = betterAuth(alter(buildAuthOptions(config, mail)));
    altered.handler = wrapLibraryHandler(altered.handler, config, mail);
    auth = Object.assign(altered, { mail }) as unknown as Auth;
  }
  const root = `${baseUrl}${AUTH_BASE_PATH}`;
  let seq = 0;

  const post: AuthFixture['post'] = async (browser, path, body, headers = {}) => {
    const response = await auth.handler(
      new Request(`${root}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl, cookie: browser.header(), ...headers },
        body: JSON.stringify(body),
      }),
    );
    browser.take(response);
    return response;
  };
  const get: AuthFixture['get'] = async (browser, pathAndQuery, headers = {}) => {
    const response = await auth.handler(new Request(`${root}${pathAndQuery}`, { headers: { cookie: browser.header(), ...headers } }));
    browser.take(response);
    return response;
  };

  return {
    scratch,
    database,
    auth,
    baseUrl,
    logs,
    mailer,
    async mailTo(address, from = 0) {
      for (let waited = 0; waited < 5000; waited += 20) {
        const found = mailer.sent.slice(from).find((message) => message.to === address);
        if (found !== undefined) return found.text;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('no mail arrived');
    },
    post,
    get,
    async newGuest() {
      const browser = new Browser();
      const response = await post(browser, '/sign-in/anonymous', {});
      const body = (await response.clone().json()) as { user: { id: string; email: string } };
      return { browser, id: body.user.id, email: body.user.email, response };
    },
    async newAccount() {
      seq += 1;
      const email = `player-${seq}-${Date.now()}@example.test`;
      const browser = new Browser();
      const signUp = await post(browser, '/sign-up/email', signUpBody(email));
      if (signUp.status !== 200) throw new Error(`sign-up answered ${signUp.status}`);
      // Signing up signs nobody in (FR-010): the account signs in with its password.
      const response = await post(browser, '/sign-in/email', { email, password: FIXTURE_PASSWORD });
      const body = (await response.json()) as { user: { id: string } };
      return { browser, id: body.user.id, email, bearer: response.headers.get('set-auth-token') ?? '' };
    },
    async close() {
      await database.close();
      await scratch.drop();
    },
  };
}
