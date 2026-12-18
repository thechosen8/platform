import type { Database } from '@chosen8/db/client';
import * as schema from '@chosen8/db/schema';
import { and, eq } from 'drizzle-orm';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { anonymous } from 'better-auth/plugins/anonymous';
import { bearer } from 'better-auth/plugins/bearer';
import type { Mailer } from '../mail/mailer.ts';
import { RESET_LINK_HOURS } from '../mail/templates.ts';
import { createAccountMail, type AccountMail } from './account-mail.ts';
import { AUTH_BASE_PATH, CLIENT_ADDRESS_HEADER, COOKIE_PREFIX, SESSION_LIFETIME_SECONDS, SESSION_REFRESH_SECONDS } from './constants.ts';
import { endEmailLinks, endResetLinks } from './email-links.ts';
import { EMAIL_CHANGE_FLOOR_MS, RESET_REQUEST_FLOOR_MS, RESET_REQUEST_PATH, withAnswerFloor } from './floor.ts';
import { createGuestHooks, guestSignInInOneTransaction } from './guest.ts';
import { createUserInfoGate, refuseBeforeRoute } from './guards.ts';
import { createSessionGate } from './session-gate.ts';
import { createLibraryLogger, type LogLine } from './log.ts';
import { noteCreatedUser, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, signUpInOneTransaction, type SignUpRules } from './signup.ts';
import type { StartedSession } from './upgrade.ts';

export { ALREADY_SIGNED_IN, GUEST_USE_UPGRADE, ID_TOKEN_NOT_SUPPORTED, INVALID_EMAIL, UPGRADE_CONFLICT } from './guards.ts';
export { isRecentSignIn, REAUTH_REQUIRED, REAUTH_WINDOW_MS } from './reauth.ts';
export { createSessionGate } from './session-gate.ts';
export type { SessionGate } from './session-gate.ts';
export { createGuestProfile, GUEST_HANDLE_ATTEMPTS, GUEST_SIGN_IN_PATH, GuestHandleUnavailableError, guestSignInInOneTransaction, isGuestSignIn } from './guest.ts';
export { AUTH_BASE_PATH, CLIENT_ADDRESS_HEADER, COOKIE_PREFIX, SESSION_LIFETIME_SECONDS, SESSION_REFRESH_SECONDS } from './constants.ts';
export { createAccountMail, RESET_PAGE_PATH, SIGN_IN_PAGE_PATH, VERIFY_PAGE_PATH } from './account-mail.ts';
export type { AccountMail, AccountMailOptions } from './account-mail.ts';
export { requestEmailChange, resendVerification, storableAddress } from './email-flows.ts';
export type { EmailFlowDeps, OwnAddressOutcome, OwnAddressRefusal } from './email-flows.ts';
export { EMAIL_LINK_HOURS, endEmailLinks, endResetLinks, isEmailLinkToken, issueEmailLink, useEmailLink } from './email-links.ts';
export type { EmailLink, EmailLinkKind, EmailLinkOutcome } from './email-links.ts';
export { EMAIL_CHANGE_FLOOR_MS, heldUntil, RESET_REQUEST_FLOOR_MS, RESET_REQUEST_PATH, withAnswerFloor } from './floor.ts';
export { checkHandleClaim, isHandleCollision } from './handle-claim.ts';
export { HANDLE_CHANGE_INTERVAL_MS, listOwnSessions, readOwnAccount, readOwnIdentity, signInLimitSubject } from './identity.ts';
export type { OwnAccount, OwnIdentity, OwnSession } from './identity.ts';
export { isEmailSignUp, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, SIGN_UP_FLOOR_MS, SIGN_UP_PATH, signUpInOneTransaction } from './signup.ts';
export type { SignUpOptions, SignUpRefusal, SignUpRules } from './signup.ts';
export { upgradeGuest } from './upgrade.ts';
export type { StartedSession, UpgradeDeps, UpgradeOutcome, UpgradeRefusal } from './upgrade.ts';
export { createLastSeenTracker, LAST_SEEN_INTERVAL_MS, LAST_SEEN_MAX_SESSIONS } from './last-seen.ts';
export type { LastSeenOptions, LastSeenTracker } from './last-seen.ts';
export { isPlaceholderEmail, isTombstoneEmail, PLACEHOLDER_EMAIL_DOMAIN, placeholderEmail, realEmailOrNull } from './placeholder.ts';
export type { PlaceholderKind } from './placeholder.ts';
export { ACCOUNT_SESSION_IDLE_MS, endSession, resolveSession } from './session.ts';
export type { ResolvedSession, SessionIdentity } from './session.ts';
export type { LogLine } from './log.ts';

/**
 * Routes of the library that are closed (they answer 404): the three that hand a provider's
 * tokens or profile to the client, `/verify-password`, and `/update-user`, which would let a
 * client write `user.name` and `user.image`. The contract offers none of them.
 *
 * And the library's three routes for its own verification links: `/verify-email`,
 * `/send-verification-email` and `/change-email`. Those links work more than once and a newer
 * one does not end an older one, so the platform has links of its own (./email-links.ts), and
 * the server answers the same three paths itself, by `POST`.
 *
 * And `/list-sessions`, which returns the token of every session the asker has, with
 * `/revoke-session`, which takes one: a device is shown its sessions without their tokens
 * (`listOwnSessions`) and ends the others with `/revoke-other-sessions`.
 */
export const CLOSED_LIBRARY_PATHS = [
  '/get-access-token',
  '/refresh-token',
  '/account-info',
  '/verify-password',
  '/update-user',
  '/verify-email',
  '/send-verification-email',
  '/change-email',
  '/list-sessions',
  '/revoke-session',
] as const;

/** Where the library's redirect route for reset links starts, below its base path: closed (see `wrapLibraryHandler`). */
export const RESET_REDIRECT_PREFIX = '/reset-password/';

/** A reset link works this long (spec FR-009); the mail says the same. */
export const RESET_LINK_SECONDS = RESET_LINK_HOURS * 60 * 60;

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
  /** Sends the verification, reset and email-change mails. */
  readonly mailer: Mailer;
  /** The terms and privacy versions a sign-up must accept, and the minimum age it must confirm. */
  readonly signUp: SignUpRules;
  /**
   * Asked before the owner of an address is mailed that someone tried to sign up with it again:
   * the server's limit of one such notice an hour per address (`signUpNotice`). No notice goes
   * out when it answers false or fails.
   */
  readonly allowSignUpNotice: (email: string) => Promise<boolean>;
  /** Other floors for the answers that must not be timed, for tests of other things; the real ones unless given. */
  readonly answerFloorMs?: number | undefined;
}

/**
 * The library's configuration (tasks T008; research.md D1 to D7). Kept apart from `createAuth` so
 * tests can read the settings, and so the schema parity test uses the real plugins.
 */
export function buildAuthOptions(config: AuthConfig, mail: AccountMail = createAccountMail(config)) {
  const secure = config.baseUrl.startsWith('https://');
  // A new account by Google or Discord is created only when the request asks for it
  // (`requestSignUp: true`), never by a plain sign-in (research.md D1).
  // `disableIdTokenSignIn`: the library then refuses an id token sent by a client, on sign-in and on
  // link (`@better-auth/core` `dist/oauth2/verify-id-token.mjs`); the before-hook refuses it as well.
  const provider = (credentials: ProviderCredentials) => ({ ...credentials, disableImplicitSignUp: true, disableIdTokenSignIn: true });
  // A guest's `profiles` row is written with its `user` row, in one transaction (./guest.ts).
  const guest = createGuestHooks(config.db, { generateHandle: config.generateGuestHandle });
  // No session is made, or kept, for a deleted identity (./session-gate.ts).
  const sessionGate = createSessionGate(config.db);

  return {
    appName: 'CHOSEN8',
    baseURL: config.baseUrl,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    trustedOrigins: [...config.allowedOrigins],
    // `transaction: true`: what the library writes in one step (a user and its sign-in method)
    // commits or rolls back together, and joins a transaction the platform has open.
    database: drizzleAdapter(config.db, { provider: 'pg', schema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      // Spec FR-007: 8 to 128 characters and no other rule. The hash is the library's scrypt.
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      // Signing up signs nobody in: the answer is then the same for a new address and for one
      // that has an account, and the library hashes the password on both paths (FR-010).
      autoSignIn: false,
      // Spec FR-009: a reset link works once, for an hour, and using it ends every session of the
      // account. The link opens the web app's page; the mail is started and not waited for, so a
      // request for an address with an account takes no longer than one without.
      resetPasswordTokenExpiresIn: RESET_LINK_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }: { user: { id: string; email: string }; token: string }) => {
        // Only the newest link works: the ones asked for earlier end here (FR-009).
        await endResetLinks(config.db, user.id, 'newest');
        mail.passwordReset({ userId: user.id, to: user.email, token });
      },
      // Whoever set a new password by mail has the account back: a change of address still
      // pending, started perhaps by someone else, ends with it (review of PR #38, finding 2).
      onPasswordReset: async ({ user }: { user: { id: string } }) => {
        await endEmailLinks(config.db, user.id);
        await endResetLinks(config.db, user.id);
      },
    },
    // No `emailVerification` here: verification links are the platform's own (./email-links.ts).
    // A reset token is kept as a hash, so a read of the database gives no link that works.
    verification: { storeIdentifier: 'hashed' as const },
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
          after: async (created: Record<string, unknown>) => {
            await guest.after(created);
            // A sign-up writes the profile itself, once the library has made the user (./signup.ts).
            noteCreatedUser(created);
          },
        },
        update: {
          before: async (changes: Record<string, unknown>) => ({
            data: { ...changes, ...('name' in changes ? { name: '' } : {}), ...('image' in changes ? { image: null } : {}) },
          }),
        },
      },
      session: {
        create: { before: sessionGate.before, after: sessionGate.after },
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

/**
 * The platform's wrappers around the library's request handler, in the one order they are used:
 * a guest sign-in and a sign-up are each one transaction with their profile, and the answers
 * that must not be timed are held to a floor. A configuration built without `createAuth` (a
 * test's) wraps its handler with this, or guest sign-in and sign-up are refused.
 */
export function wrapLibraryHandler(libraryHandler: (request: Request) => Promise<Response>, config: AuthConfig, mail: AccountMail): (request: Request) => Promise<Response> {
  // The library's `GET /reset-password/:token` redirects to an address of the caller's choosing
  // with the token in it. The mailed link opens the web app's own page instead, so this route is
  // closed like the ones in `CLOSED_LIBRARY_PATHS`, which can name exact paths only.
  const resetRedirect = `${AUTH_BASE_PATH}${RESET_REDIRECT_PREFIX}`;
  const handler = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== 'POST' && new URL(request.url).pathname.startsWith(resetRedirect)) return new Response(null, { status: 404 });
    return libraryHandler(request);
  };
  // A guest sign-in is one transaction: the user, its profile and its session (./guest.ts).
  const withGuests = guestSignInInOneTransaction(handler, config.db, AUTH_BASE_PATH);
  // A sign-up is one transaction: the user, its password and its profile (./signup.ts).
  const withSignUp = signUpInOneTransaction(withGuests, {
    db: config.db,
    basePath: AUTH_BASE_PATH,
    rules: config.signUp,
    floorMs: config.answerFloorMs,
    onCreated: ({ userId, email, verificationToken }) => mail.verification({ userId, to: email, token: verificationToken }),
    // The owner of the address is told, at most once an hour, that someone tried (finding 7).
    // Started and not waited for, like every mail, so the answer is the same and as quick.
    onKnownAddress: ({ email }) => {
      void (async () => {
        // A deleted identity cannot be found here: its address is rewritten to a placeholder
        // (data-model.md), which a sign-up refuses and no mail is ever sent to.
        const [owner] = await config.db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
        if (owner === undefined) return;
        if (!(await config.allowSignUpNotice(email))) return;
        mail.accountExists({ userId: owner.id, to: email });
      })().catch((error: unknown) => {
        try {
          config.log(JSON.stringify({ level: 'warn', msg: 'sign_up_notice_not_sent', error: error instanceof Error ? error.name : 'unknown' }));
        } catch {
          // A log that cannot be written is not a reason to end the process.
        }
      });
    },
  });
  return withAnswerFloor(withSignUp, AUTH_BASE_PATH, [RESET_REQUEST_PATH], config.answerFloorMs ?? RESET_REQUEST_FLOOR_MS);
}

/** The library's identifier of a reset link, before it is hashed (`better-auth` `api/routes/password`). */
const RESET_IDENTIFIER_PREFIX = 'reset-password:';

export function createAuth(config: AuthConfig) {
  const mail = createAccountMail(config);
  const auth = betterAuth(buildAuthOptions(config, mail));
  auth.handler = wrapLibraryHandler(auth.handler, config, mail);
  return Object.assign(auth, {
    /** The account mails, for the platform's own routes (verification resend, email change). */
    mail,
    /** The floors of the answers that must not be timed, for the routes that hold one themselves. */
    floors: {
      resetRequest: config.answerFloorMs ?? RESET_REQUEST_FLOOR_MS,
      emailChange: config.answerFloorMs ?? EMAIL_CHANGE_FLOOR_MS,
    },
    /**
     * Whether `password` is the account's own, for the platform's routes that ask for it again
     * (an email change). The same check the library makes on a password change; an account
     * without a password costs the same hashing work and is answered false.
     */
    async isOwnPassword(userId: string, password: unknown): Promise<boolean> {
      if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX_LENGTH) return false;
      const context = await auth.$context;
      const [credential] = await config.db
        .select({ password: schema.account.password })
        .from(schema.account)
        .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, 'credential')));
      if (credential?.password === undefined || credential.password === null || credential.password === '') {
        await context.password.hash(password);
        return false;
      }
      return context.password.verify({ hash: credential.password, password });
    },
    /**
     * The account a password reset link belongs to, or null for a token that is not a live link.
     * Read through the library's own lookup (the stored identifier is a hash of the token), and
     * only read: the link stays for the reset itself. Live play uses it to close the account's
     * match sockets once the reset has ended its sessions (004, review of PR #48, round 2).
     */
    async resetLinkAccount(token: unknown): Promise<string | null> {
      if (typeof token !== 'string' || token.length === 0 || token.length > 256) return null;
      const context = await auth.$context;
      const found = await context.internalAdapter.findVerificationValue(`${RESET_IDENTIFIER_PREFIX}${token}`);
      if (found === null || found === undefined || new Date(found.expiresAt).getTime() < Date.now()) return null;
      return typeof found.value === 'string' && found.value.length > 0 ? found.value : null;
    },
    /**
     * Makes the credential account of the identity whose session `headers` carry (a cookie or a
     * signed bearer token), with the library's server-side `setPassword`: for the guest upgrade
     * (./upgrade.ts), inside its transaction. The library refuses an identity that has one.
     */
    async setOwnPassword(headers: Headers, newPassword: string): Promise<void> {
      await auth.api.setPassword({ body: { newPassword }, headers });
    },
    /**
     * Signs in with `email` and `password` through the library's own sign-in, for the guest
     * upgrade (./upgrade.ts), which replaces the guest's session with this one (review of PR #47,
     * finding 2). The new session records the request's device and client address, and nothing
     * else of the request reaches the library: no cookie and no token, so the sign-in is not
     * taken for a guest's. Answers the new session's token (to find its row) and the library's
     * answer headers: the signed cookie and the signed bearer token (`set-auth-token`).
     */
    async startSession(requestHeaders: Headers, email: string, password: string): Promise<StartedSession> {
      const headers = new Headers();
      for (const name of ['user-agent', CLIENT_ADDRESS_HEADER]) {
        const value = requestHeaders.get(name);
        if (value !== null) headers.set(name, value);
      }
      const answer = await auth.api.signInEmail({ body: { email, password }, headers, returnHeaders: true });
      return { token: answer.response.token, headers: answer.headers };
    },
    /**
     * `Set-Cookie` lines that remove the library's session cookies from the browser, as its own
     * sign-out writes them (`better-auth` `dist/cookies/index.mjs`, `deleteSessionCookie`): the
     * session token, the cached session data and the "do not remember me" mark, each with the
     * name, path and flags the library gives it. For an answer that ended every session of an
     * identity without the library (a deletion).
     */
    async expiredSessionCookies(): Promise<string[]> {
      const { authCookies } = await auth.$context;
      return [authCookies.sessionToken, authCookies.sessionData, authCookies.dontRememberToken].map(({ name, attributes }) => {
        const parts = [`${name}=`, 'Max-Age=0', `Path=${attributes.path ?? '/'}`];
        if (attributes.httpOnly === true) parts.push('HttpOnly');
        if (attributes.secure === true) parts.push('Secure');
        const sameSite = typeof attributes.sameSite === 'string' ? attributes.sameSite.toLowerCase() : '';
        if (sameSite === 'lax' || sameSite === 'strict' || sameSite === 'none') parts.push(`SameSite=${sameSite[0]?.toUpperCase()}${sameSite.slice(1)}`);
        return parts.join('; ');
      });
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
