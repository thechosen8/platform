import type { Database } from '@chosen8/db/client';
import { session as sessionTable } from '@chosen8/db/schema';
import { eq } from 'drizzle-orm';
import { isTombstoneEmail } from './placeholder.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** An account's session ends when its last refresh is older than this (spec FR-015, research.md D6). */
export const ACCOUNT_SESSION_IDLE_MS = 30 * DAY_MS;

/** What the rest of the platform may know about the session of a request. Never the token. */
export interface SessionIdentity {
  readonly sessionId: string;
  readonly userId: string;
  /** True for a guest (`user.is_anonymous`). */
  readonly isGuest: boolean;
  readonly emailVerified: boolean;
  /** The stored address; pass it through `realEmailOrNull` before showing or mailing it. */
  readonly email: string;
  readonly userCreatedAt: Date;
  /** When this session was made: a sign-in. Deletion asks for a recent one (research.md D3). */
  readonly sessionCreatedAt: Date;
}

export interface ResolvedSession {
  readonly identity: SessionIdentity | null;
  /** True when this call ended the session: an account's unused too long, or a deleted identity's. */
  readonly ended: boolean;
  /** `set-cookie` and `set-auth-token` headers to add to the response when the session was refreshed. */
  readonly responseHeaders: Headers | null;
}

/** The part of the library `resolveSession` uses. */
export interface SessionReader {
  readonly api: {
    getSession(input: { headers: Headers; query?: { disableRefresh?: boolean }; returnHeaders: true }): Promise<{
      headers: Headers;
      response: {
        session: { id: string; createdAt: Date; updatedAt: Date };
        user: { id: string; email: string; emailVerified: boolean; createdAt: Date; isAnonymous?: boolean | null | undefined };
      } | null;
    }>;
  };
}

export interface ResolveSessionOptions {
  /** A session in use is refreshed once it is older than this, in milliseconds. */
  readonly refreshAfterMs: number;
  readonly now?: () => number;
}

/** Removes one session. The cookie or token that named it stops working at once. */
export async function endSession(db: Database, sessionId: string): Promise<void> {
  await db.delete(sessionTable).where(eq(sessionTable.id, sessionId));
}

/**
 * Finds the session a request carries, as a cookie or as a signed bearer token, and applies the
 * platform's lifetime rule: a guest's session lasts the library's 90 days, an account's is ended
 * here once its last refresh is more than 30 days old (research.md D6).
 *
 * The rule is checked before the library may refresh the session; otherwise a request with a
 * 31-day-old session would renew it instead of ending it.
 */
export async function resolveSession(
  auth: SessionReader,
  db: Database,
  headers: Headers,
  options: ResolveSessionOptions,
): Promise<ResolvedSession> {
  const now = (options.now ?? Date.now)();
  const found = (await auth.api.getSession({ headers, query: { disableRefresh: true }, returnHeaders: true })).response;
  if (found === null) return { identity: null, ended: false, responseHeaders: null };

  // A deleted identity has no sessions: the deletion removed them all. One made at the very moment
  // of the deletion (a sign-in that had read the account before the deletion took it away) is
  // ended here, on its first use, before the library could answer with it on its own routes.
  if (isTombstoneEmail(found.user.email, found.user.id)) {
    await endSession(db, found.session.id);
    return { identity: null, ended: true, responseHeaders: null };
  }

  const isGuest = found.user.isAnonymous === true;
  const idleMs = now - found.session.updatedAt.getTime();
  if (!isGuest && idleMs > ACCOUNT_SESSION_IDLE_MS) {
    await endSession(db, found.session.id);
    return { identity: null, ended: true, responseHeaders: null };
  }

  let responseHeaders: Headers | null = null;
  if (idleMs >= options.refreshAfterMs) {
    // The library extends the session and re-issues the cookie; pass its headers on.
    const refreshed = await auth.api.getSession({ headers, returnHeaders: true });
    if (refreshed.response === null) return { identity: null, ended: false, responseHeaders: null };
    responseHeaders = refreshed.headers;
  }

  return {
    identity: {
      sessionId: found.session.id,
      userId: found.user.id,
      isGuest,
      emailVerified: found.user.emailVerified,
      email: found.user.email,
      userCreatedAt: found.user.createdAt,
      sessionCreatedAt: found.session.createdAt,
    },
    ended: false,
    responseHeaders,
  };
}
