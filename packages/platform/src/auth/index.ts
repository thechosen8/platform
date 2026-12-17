import type { Database } from '@chosen8/db/client';
import * as schema from '@chosen8/db/schema';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { anonymous } from 'better-auth/plugins/anonymous';
import { bearer } from 'better-auth/plugins/bearer';
import { createUserInfoGate, refuseAccountCreationByGuest } from './guards.ts';
import { createLibraryLogger, type LogLine } from './log.ts';

export { GUEST_USE_UPGRADE, UPGRADE_CONFLICT } from './guards.ts';
export { isPlaceholderEmail, PLACEHOLDER_EMAIL_DOMAIN, placeholderEmail, realEmailOrNull } from './placeholder.ts';
export type { PlaceholderKind } from './placeholder.ts';
export { ACCOUNT_SESSION_IDLE_MS, endSession, resolveSession } from './session.ts';
export type { ResolvedSession, SessionIdentity } from './session.ts';
export type { LogLine } from './log.ts';

const DAY_SECONDS = 24 * 60 * 60;

/** Where the library's routes are mounted (contracts/http-api.md section 1). */
export const AUTH_BASE_PATH = '/api/auth';
/**
 * The one lifetime the library has for every session: 90 days after its last refresh, which is
 * the guest's (spec FR-015). An account's session ends after 30 days without a refresh; that rule
 * is `resolveSession`'s, because the library has no second lifetime (research.md D6).
 */
export const SESSION_LIFETIME_SECONDS = 90 * DAY_SECONDS;
/** A session in use is refreshed at most once a day. */
export const SESSION_REFRESH_SECONDS = DAY_SECONDS;
/** The header in which the proxy gives the player's address; the only one read, here and in the server. */
export const CLIENT_ADDRESS_HEADER = 'x-forwarded-for';
/** Cookie names start with this; the session cookie is `chosen8.session_token` (`__Secure-` in front over https). */
export const COOKIE_PREFIX = 'chosen8';

export interface ProviderCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface AuthConfig {
  /** The handle of `@chosen8/db/client`, so the library's writes join the platform's transactions. */
  readonly db: Database;
  /** Signs cookies and tokens. Passed in by the server from `AUTH_SECRET`; never read from the environment here. */
  readonly secret: string;
  /** The site's public origin: the first entry of `ALLOWED_ORIGINS`. */
  readonly baseUrl: string;
  /** Origins whose requests the library accepts; the same list the server's middleware uses. */
  readonly allowedOrigins: readonly string[];
  /** A provider is offered only when its credentials are given (spec FR-033). */
  readonly google?: ProviderCredentials | undefined;
  readonly discord?: ProviderCredentials | undefined;
  /** Receives the library's warnings and errors as JSON lines, reduced to what is safe to log. */
  readonly log: LogLine;
}

/**
 * The library's configuration (tasks T008; research.md D1 to D7). Kept apart from `createAuth` so
 * tests can read the settings, and so the schema parity test uses the real plugins.
 */
export function buildAuthOptions(config: AuthConfig) {
  const secure = config.baseUrl.startsWith('https://');
  // A new account by Google or Discord is created only when the request asks for it
  // (`requestSignUp: true`), never by a plain sign-in (research.md D1).
  const provider = (credentials: ProviderCredentials) => ({ ...credentials, disableImplicitSignUp: true });

  return {
    appName: 'CHOSEN8',
    baseURL: config.baseUrl,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    trustedOrigins: [...config.allowedOrigins],
    // `transaction: true`: what the library writes in one step (a user and its sign-in method)
    // commits or rolls back together, and joins a transaction the platform has open.
    database: drizzleAdapter(config.db, { provider: 'pg', schema, transaction: true }),
    emailAndPassword: { enabled: true },
    socialProviders: {
      ...(config.google !== undefined ? { google: provider(config.google) } : {}),
      ...(config.discord !== undefined ? { discord: provider(config.discord) } : {}),
    },
    plugins: [
      // The library never deletes a guest: only the platform's tombstone removes an identity (D1).
      anonymous({ disableDeleteAnonymousUser: true }),
      // A bearer token is accepted only in its signed form, so `session.token` read from the
      // database is not a credential (D2).
      bearer({ requireSignature: true }),
    ],
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
    },
    account: {
      accountLinking: {
        // No link on a matching address; linking happens only from a signed-in session (FR-013).
        disableImplicitLinking: true,
        // A guest's address is a placeholder, so the provider's always differs (D1).
        allowDifferentEmails: true,
      },
    },
    user: {
      // `deleteUser` is left unset: the library's delete route stays off (D3).
      validateUserInfo: createUserInfoGate(config.db),
    },
    hooks: { before: refuseAccountCreationByGuest },
    databaseHooks: {
      user: {
        create: {
          // The plugin names a guest "Anonymous"; a guest has no name (data-model.md `user.name`).
          before: async (candidate: { isAnonymous?: unknown } & Record<string, unknown>) =>
            candidate.isAnonymous === true ? { data: { ...candidate, name: '' } } : undefined,
        },
      },
    },
    // The platform's Redis buckets carry every limit; the library's own limiter is off (D4).
    rateLimit: { enabled: false },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const, secure },
      // The proxy replaces this header with the one address it saw; a value with more than one
      // address is not trusted (no `trustedProxies`), so `session.ip_address` is the player's.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    logger: createLibraryLogger(config.log),
    // `telemetry` is left unset: off by default in this version (D7).
  } satisfies BetterAuthOptions;
}

export function createAuth(config: AuthConfig) {
  return betterAuth(buildAuthOptions(config));
}

export type Auth = ReturnType<typeof createAuth>;
