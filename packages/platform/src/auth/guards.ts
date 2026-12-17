import type { Database } from '@chosen8/db/client';
import { user } from '@chosen8/db/schema';
import type { BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { eq } from 'drizzle-orm';

// Nothing in a guest session can create a second user, and a guest cannot take over another
// identity's address by linking a provider account (research.md D1, spec FR-019). Proven against
// the installed library by test/auth/anonymous-link.spike.test.ts (tasks T007).

/** Refusal code for account creation in a guest session: the guest upgrades instead. */
export const GUEST_USE_UPGRADE = 'GUEST_USE_UPGRADE';
/** Refusal code for an upgrade whose address belongs to another identity. */
export const UPGRADE_CONFLICT = 'UPGRADE_CONFLICT';

type ValidateUserInfo = NonNullable<NonNullable<BetterAuthOptions['user']>['validateUserInfo']>;

/**
 * Runs before every route of the library. `/sign-up/email`, and a provider sign-in that asks for a
 * new account (`requestSignUp: true`), are refused when the request carries a guest session.
 */
export const refuseAccountCreationByGuest = createAuthMiddleware(async (ctx) => {
  const body = ctx.body as { requestSignUp?: unknown } | undefined;
  const createsAccount = ctx.path === '/sign-up/email' || (ctx.path === '/sign-in/social' && body?.requestSignUp === true);
  if (!createsAccount) return;
  const session = await getSessionFromCtx(ctx);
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
      const session = await getSessionFromCtx(ctx);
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
