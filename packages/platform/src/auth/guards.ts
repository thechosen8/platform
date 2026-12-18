import type { Database } from '@chosen8/db/client';
import { user } from '@chosen8/db/schema';
import type { BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { setRequestCookie } from 'better-auth/cookies';
import { eq } from 'drizzle-orm';
import { isPlaceholderEmail } from './placeholder.ts';
import { isRecentSignIn, REAUTH_REQUIRED } from './reauth.ts';
import { insideSignUp } from './signup.ts';

// Nothing in a guest session can create a second user, and a guest cannot take over another
// identity's address by linking a provider account (research.md D1, spec FR-019). Proven against
// the installed library by test/auth/anonymous-link.spike.test.ts (tasks T007).

/** Refusal code for account creation in a guest session: the guest upgrades instead. */
export const GUEST_USE_UPGRADE = 'GUEST_USE_UPGRADE';
/** Refusal code for an upgrade whose address belongs to another identity. */
export const UPGRADE_CONFLICT = 'UPGRADE_CONFLICT';

type ValidateUserInfo = NonNullable<NonNullable<BetterAuthOptions['user']>['validateUserInfo']>;

const readSession = createAuthMiddleware(async (ctx) => getSessionFromCtx(ctx, { disableRefresh: true }));

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
type FoundSession = Awaited<ReturnType<typeof getSessionFromCtx>>;

/**
 * The session of a request inside a before-hook or the gate, from its cookie or from a signed
 * bearer token.
 *
 * The token needs this: the bearer plugin turns it into the session cookie in a before-hook of
 * its own, but every before-hook is given the request as it arrived, and the plugin's change
 * reaches only the route (`dist/api/dispatch.mjs`, `runBeforeHooks`). Without this a guest who
 * presents the session as a token would look like a visitor to the refusals below. The token is
 * put where the cookie would be, in a copy of the headers, and read by the library's own session
 * reader, which checks its signature; a bare token is ignored, as the plugin ignores it.
 */
async function sessionOfRequest(ctx: HookContext): Promise<FoundSession> {
  const byCookie = await getSessionFromCtx(ctx, { disableRefresh: true });
  if (byCookie !== null) return byCookie;
  const header = ctx.headers?.get('authorization') ?? ctx.request?.headers.get('authorization') ?? '';
  if (header.slice(0, 7).toLowerCase() !== 'bearer ') return null;
  let token = header.slice(7).trim();
  if (!token.includes('.')) return null;
  if (token.includes('%')) {
    try {
      token = decodeURIComponent(token);
    } catch {
      return null;
    }
  }
  const headers = new Headers(ctx.headers ?? ctx.request?.headers);
  setRequestCookie(headers, ctx.context.authCookies.sessionToken.name, token);
  const found = (await readSession({ ...ctx, headers, returnHeaders: false, asResponse: false })) as unknown;
  if (found !== null && typeof found === 'object' && 'response' in found) return (found as { response: FoundSession }).response;
  return found as FoundSession;
}

/** Refusal code for a guest session asked for by a request that already has a session. */
export const ALREADY_SIGNED_IN = 'ALREADY_SIGNED_IN';
/** Refusal code for a sign-in or a link by an id token sent by the client; the library's own code for it. */
export const ID_TOKEN_NOT_SUPPORTED = 'ID_TOKEN_NOT_SUPPORTED';
/** Refusal code for an address nobody may sign up with; the library's own code for a malformed one. */
export const INVALID_EMAIL = 'INVALID_EMAIL';

/**
 * Runs before every route of the library and refuses, before anything is written:
 *
 * - `/sign-in/social` and `/link-social` with an `idToken` in the body. On that form the library
 *   writes the link without asking `validateUserInfo` (`dist/api/routes/account.mjs`), so a guest
 *   could link a provider account whose address belongs to another user. Id-token sign-in is off
 *   until a native client needs it (the providers also carry `disableIdTokenSignIn`).
 * - `/sign-up/email` with a placeholder address: such an address means "no email" everywhere,
 *   and `deleted-<id>@placeholder.invalid` is what a deleted identity holds (research.md D5).
 * - `/sign-in/anonymous` from a request that already has a session, a guest's or an account's:
 *   otherwise an account's browser would silently become a new guest.
 * - `/sign-up/email` that did not come through `signUpInOneTransaction` (./signup.ts): only there
 *   are the handle, the terms and the age confirmation checked and the profile written, so no
 *   other way into the library may create an account. This is a programming error, not a
 *   player's, and is thrown as one.
 * - `/sign-up/email`, and a provider sign-in that asks for a new account
 *   (`requestSignUp: true`), when the request carries a guest session: the guest upgrades instead.
 * - `/link-social` from an account's session made more than 5 minutes ago (`REAUTH_REQUIRED`,
 *   research.md D3). A linked provider is a way back in that survives a password change, so
 *   whoever holds a stolen cookie or token could otherwise link their own provider account, sign
 *   in fresh and delete the account (review of PR #50, finding 1). A guest's session is exempt:
 *   the guest's upgrade by a provider (T054) runs through this route, and a guest has no other
 *   sign-in method to protect. Without a session the library answers 401 itself.
 */
export const refuseBeforeRoute = createAuthMiddleware(async (ctx) => {
  const body = (typeof ctx.body === 'object' && ctx.body !== null ? ctx.body : {}) as Record<string, unknown>;

  if ((ctx.path === '/sign-in/social' || ctx.path === '/link-social') && body['idToken'] !== undefined && body['idToken'] !== null) {
    throw new APIError('BAD_REQUEST', { code: ID_TOKEN_NOT_SUPPORTED, message: 'Sign in through the provider\'s page.' });
  }

  if (ctx.path === '/sign-up/email' && !insideSignUp()) {
    throw new Error('an account is created only through the sign-up wrapper');
  }

  if (ctx.path === '/sign-up/email' && typeof body['email'] === 'string' && isPlaceholderEmail(body['email'].trim())) {
    throw new APIError('BAD_REQUEST', { code: INVALID_EMAIL, message: 'Use another email address.' });
  }

  if (ctx.path === '/sign-in/anonymous') {
    if ((await sessionOfRequest(ctx)) !== null) {
      throw new APIError('CONFLICT', { code: ALREADY_SIGNED_IN, message: 'This browser already has a session.' });
    }
    return;
  }

  if (ctx.path === '/link-social') {
    const session = await sessionOfRequest(ctx);
    if (session === null || session.user['isAnonymous'] === true) return;
    if (!isRecentSignIn(new Date(session.session.createdAt), Date.now())) {
      throw new APIError('FORBIDDEN', { code: REAUTH_REQUIRED, message: 'Sign in again to confirm it is you, then link the sign-in within 5 minutes.' });
    }
    return;
  }

  const createsAccount = ctx.path === '/sign-up/email' || (ctx.path === '/sign-in/social' && body['requestSignUp'] === true);
  if (!createsAccount) return;
  const session = await sessionOfRequest(ctx);
  if (session?.user['isAnonymous'] === true) {
    throw new APIError('FORBIDDEN', {
      code: GUEST_USE_UPGRADE,
      message: 'You are playing as a guest. Create your account from the guest session to keep your progress.',
    });
  }
});

/**
 * The library asks this before it creates a user and before it links a provider account
 * (`user.validateUserInfo`).
 *
 * - Creating a user while the request carries a guest session is refused. The before-hook above
 *   already refuses the two routes that start it; this also covers a provider sign-up that was
 *   started without a session and comes back from the provider into a guest session.
 * - Linking a provider account to a guest (the upgrade by Google or Discord) is refused when the
 *   provider's address belongs to another user, before the link is written.
 */
export function createUserInfoGate(db: Database): ValidateUserInfo {
  return async (data, ctx) => {
    const { action, method } = data.source;
    if (action === 'create-user') {
      if (method === 'anonymous') return;
      const session = await sessionOfRequest(ctx as HookContext);
      if (session?.user['isAnonymous'] === true) return { error: GUEST_USE_UPGRADE };
      return;
    }
    if (action === 'link-account') {
      const userId = data.user.id;
      const email = typeof data.user.email === 'string' ? data.user.email.toLowerCase() : undefined;
      if (typeof userId !== 'string' || email === undefined) return;
      const [target] = await db.select({ isAnonymous: user.isAnonymous }).from(user).where(eq(user.id, userId));
      if (target?.isAnonymous !== true) return;
      const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
      if (owner !== undefined && owner.id !== userId) {
        return { error: UPGRADE_CONFLICT, errorDescription: 'That sign-in belongs to an existing account.' };
      }
    }
    return;
  };
}
