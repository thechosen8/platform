import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { sql } from 'drizzle-orm';
import { generateGuestHandle } from '../handles/guest.ts';

// A guest is a `user` row and a `profiles` row, written together or not at all (tasks T023).
//
// How: the library creates a guest's `user` row outside any transaction of its own
// (`plugins/anonymous/index.mjs`: a plain `createUser`, then `createSession`), and it runs a
// `user.create.after` hook at once when it has no transaction open (`queueAfterTransactionHook`
// in `@better-auth/core` `dist/context/transaction.mjs`). So:
//
// 1. `guestSignInInOneTransaction` wraps the library's handler: a guest sign-in runs inside one
//    platform transaction. The library was given the database handle that follows the open
//    transaction (`@chosen8/db/client`), so its `user` and `session` rows are written in it.
// 2. `after` below writes the `profiles` row right after the `user` row, in that transaction.
// 3. The transaction commits only when the library answered with success and the profile was
//    written. An error answer, a thrown error or a missing profile rolls everything back: no
//    user, no profile, no session. An error answer of the library is passed on, and it can have
//    been given a session cookie and token before the error arose (a hook that runs after the
//    session was made), so both are taken off it here: they would name a session that was
//    rolled back.
// 4. `before` refuses to create a guest when that transaction is not open, so no other way into
//    the library (a direct `auth.api` call, a route added later) can make a guest without a profile.

/** The library's route that makes a guest, below its base path. */
export const GUEST_SIGN_IN_PATH = '/sign-in/anonymous';

/** How many handles are tried for one guest before the sign-in fails. */
export const GUEST_HANDLE_ATTEMPTS = 5;

const HANDLE_INDEX = 'profiles_handle_lower_uidx';
const UNIQUE_VIOLATION = '23505';

interface GuestSignInScope {
  /** The user whose profile was written in this sign-in, once it was. */
  profileFor: string | null;
}

const guestSignIn = new AsyncLocalStorage<GuestSignInScope>();

/** Thrown when every generated handle was taken. Carries nothing about the handles. */
export class GuestHandleUnavailableError extends Error {
  constructor() {
    super('no free guest handle was found');
    this.name = 'GuestHandleUnavailableError';
  }
}

/** True when the database refused the row because another profile has that handle. */
function isHandleCollision(error: unknown): boolean {
  // The driver's error, or Drizzle's wrapper around it.
  for (let current: unknown = error, depth = 0; current !== null && typeof current === 'object' && depth < 4; depth += 1) {
    const { code, constraint_name: constraint, cause } = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (code === UNIQUE_VIOLATION) return constraint === HANDLE_INDEX;
    current = cause;
  }
  return false;
}

export interface GuestProfileOptions {
  /** Another source of handles, for tests. */
  readonly generateHandle?: (() => string) | undefined;
}

/**
 * Writes the `profiles` row of a new guest: a generated guest handle, the user id as avatar seed,
 * `is_guest`, and `last_seen_at` at the database's clock. A handle another profile already has is
 * refused by the unique index on `lower(handle)`, and another one is tried, each attempt in a
 * savepoint of its own so a refused row does not end the surrounding transaction.
 */
export async function createGuestProfile(db: Database, userId: string, options: GuestProfileOptions = {}): Promise<string> {
  const generate = options.generateHandle ?? generateGuestHandle;
  for (let attempt = 1; attempt <= GUEST_HANDLE_ATTEMPTS; attempt += 1) {
    const handle = generate();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(profiles).values({ userId, handle, avatarSeed: userId, isGuest: true, lastSeenAt: sql`now()` });
      });
      return handle;
    } catch (error) {
      if (!isHandleCollision(error)) throw error;
    }
  }
  throw new GuestHandleUnavailableError();
}

/**
 * The two database hooks of a guest's `user` row (`databaseHooks.user.create`). See the top of
 * this file for how they keep a guest and its profile together.
 */
export function createGuestHooks(db: Database, options: GuestProfileOptions = {}) {
  return {
    /** Refuses a guest that is not being made inside `guestSignInInOneTransaction`. */
    before(candidate: Record<string, unknown>): void {
      if (candidate['isAnonymous'] === true && guestSignIn.getStore() === undefined) {
        throw new Error('a guest is created only inside the guest sign-in transaction');
      }
    },
    async after(created: Record<string, unknown>): Promise<void> {
      if (created['isAnonymous'] !== true) return;
      const store = guestSignIn.getStore();
      const userId = created['id'];
      if (store === undefined || typeof userId !== 'string') {
        throw new Error('a guest is created only inside the guest sign-in transaction');
      }
      await createGuestProfile(db, userId, options);
      store.profileFor = userId;
    },
  };
}

/**
 * True for a request that asks the library for a new guest. The server's limit (tasks T024) and
 * the transaction below use this one test, so a request that is counted and a request that can
 * create a guest are the same requests.
 */
export function isGuestSignIn(request: Request, basePath: string): boolean {
  if (request.method.toUpperCase() !== 'POST') return false;
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  return path === `${basePath}${GUEST_SIGN_IN_PATH}`;
}

/** The headers in which the library hands out a session. */
const SESSION_HEADERS = ['set-cookie', 'set-auth-token'] as const;

/**
 * An error answer of the library, carried out of the transaction so that it rolls back. The
 * answer is kept without the headers that hand out a session: that session no longer exists.
 */
class RolledBack {
  readonly response: Response;
  constructor(response: Response) {
    const headers = new Headers(response.headers);
    for (const name of SESSION_HEADERS) headers.delete(name);
    this.response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

/**
 * Wraps the library's request handler so that a guest sign-in is one transaction (see the top of
 * this file). Every other request goes to the handler as it is.
 */
export function guestSignInInOneTransaction(
  handler: (request: Request) => Promise<Response>,
  db: Database,
  basePath: string,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!isGuestSignIn(request, basePath)) return handler(request);
    const state: GuestSignInScope = { profileFor: null };
    try {
      return await db.transaction(() =>
        guestSignIn.run(state, async () => {
          const response = await handler(request);
          if (response.status >= 400) throw new RolledBack(response);
          if (state.profileFor === null) throw new Error('guest sign-in ended without a profile');
          return response;
        }),
      );
    } catch (error) {
      if (error instanceof RolledBack) return error.response;
      throw error;
    }
  };
}
