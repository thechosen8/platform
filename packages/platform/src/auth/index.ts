import type { Database } from '@chosen8/db/client';
import * as schema from '@chosen8/db/schema';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { anonymous } from 'better-auth/plugins/anonymous';
import { bearer } from 'better-auth/plugins/bearer';
import { createGuestHooks, guestSignInInOneTransaction } from './guest.ts';
import { createUserInfoGate, refuseBeforeRoute } from './guards.ts';
import { createLibraryLogger, type LogLine } from './log.ts';

export { ALREADY_SIGNED_IN, GUEST_USE_UPGRADE, ID_TOKEN_NOT_SUPPORTED, INVALID_EMAIL, UPGRADE_CONFLICT } from './guards.ts';
export { createGuestProfile, GUEST_HANDLE_ATTEMPTS, GUEST_SIGN_IN_PATH, GuestHandleUnavailableError, guestSignInInOneTransaction, isGuestSignIn } from './guest.ts';
export { HANDLE_CHANGE_INTERVAL_MS, readOwnIdentity } from './identity.ts';
export type { OwnIdentity } from './identity.ts';
export { createLastSeenTracker, LAST_SEEN_INTERVAL_MS, LAST_SEEN_MAX_SESSIONS } from './last-seen.ts';
export type { LastSeenOptions, LastSeenTracker } from './last-seen.ts';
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

/**
 * Routes of the library that are closed (they answer 404): the three that hand a provider's
 * tokens or profile to the client, `/verify-password`, and `/update-user`, which would let a
 * client write `user.name` and `user.image`. The contract offers none of them.
 */
export const CLOSED_LIBRARY_PATHS = ['/get-access-token', '/refresh-token', '/account-info', '/verify-password', '/update-user'] as const;

const NO_PROVIDER_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
} as const;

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
  /** Another source of guest handles, for tests; `generateGuestHandle` unless given. */
  readonly generateGuestHandle?: (() => string) | undefined;
}

/**
 * The library's configuration (tasks T008; research.md D1 to D7). Kept apart from `createAuth` so
 * tests can read the settings, and so the schema parity test uses the real plugins.
 */
export function buildAuthOptions(config: AuthConfig) {
  const secure = config.baseUrl.startsWith('https://');
  // A new account by Google or Discord is created only when the request asks for it
  // (`requestSignUp: true`), never by a plain sign-in (research.md D1).
  // `disableIdTokenSignIn`: the library then refuses an id token sent by a client, on sign-in and on
  // link (`@better-auth/core` `dist/oauth2/verify-id-token.mjs`); the before-hook refuses it as well.
  const provider = (credentials: ProviderCredentials) => ({ ...credentials, disableImplicitSignUp: true, disableIdTokenSignIn: true });
  // A guest's `profiles` row is written with its `user` row, in one transaction (./guest.ts).
  const guest = createGuestHooks(config.db, { generateHandle: config.generateGuestHandle });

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
    hooks: { before: refuseBeforeRoute },
    disabledPaths: [...CLOSED_LIBRARY_PATHS],
    // An error the library does not handle itself is thrown to the caller. Otherwise the router
    // under it prints the whole error (`better-call` `dist/router.mjs`, `console.error`), and a
    // database error carries the SQL text, its parameters and the database's address.
    onAPIError: { throw: true },
    databaseHooks: {
      user: {
        // Nobody is asked for a name or a picture: the display name is `profiles.display_name` and
        // the avatar is drawn from a seed. Whatever a sign-up body, a provider's profile or the
        // anonymous plugin ("Anonymous") puts there is dropped, on every path.
        create: {
          before: async (candidate: Record<string, unknown>) => {
            guest.before(candidate);
            return { data: { ...candidate, name: '', image: null } };
          },
          after: async (created: Record<string, unknown>) => guest.after(created),
        },
        update: {
          before: async (changes: Record<string, unknown>) => ({
            data: { ...changes, ...('name' in changes ? { name: '' } : {}), ...('image' in changes ? { image: null } : {}) },
          }),
        },
      },
      account: {
        // A provider is used to sign in and for nothing else, so its tokens are never stored.
        create: { before: async (candidate: Record<string, unknown>) => ({ data: { ...candidate, ...NO_PROVIDER_TOKENS } }) },
        update: {
          before: async (changes: Record<string, unknown>) => ({
            data: Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, key in NO_PROVIDER_TOKENS ? null : value])),
          }),
        },
      },
    },
    // The platform's Redis buckets carry every limit; the library's own limiter is off (D4).
    rateLimit: { enabled: false },
    // `advanced.backgroundTasks` is never set: work the library deferred would run after the
    // platform's transaction has ended (packages/db/src/client.ts).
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
  const auth = betterAuth(buildAuthOptions(config));
  // A guest sign-in is one transaction: the user, its profile and its session (./guest.ts).
  auth.handler = guestSignInInOneTransaction(auth.handler, config.db, AUTH_BASE_PATH);
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
