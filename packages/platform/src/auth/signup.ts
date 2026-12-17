import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from '@chosen8/db/client';
import { profiles } from '@chosen8/db/schema';
import { sql } from 'drizzle-orm';
import * as z from 'zod';
import { storableAddress } from './email-flows.ts';
import { issueEmailLink } from './email-links.ts';
import { checkHandleClaim, isHandleCollision } from './handle-claim.ts';

// Creating an account with email and password (tasks T035, T036; spec FR-006, FR-007, FR-010,
// FR-030).
//
// The library's sign-up route creates the `user` row and the password. `signUpInOneTransaction`
// wraps the library's request handler, as `guestSignInInOneTransaction` does for a guest:
//
// 1. It checks what the library does not know: the handle (T013 and the database), that the
//    current terms and privacy policy were accepted, and that the person confirmed the minimum
//    age. A request that fails a check never reaches the library.
// 2. The library runs inside one platform transaction, with only the fields it needs. Its
//    `user.create.after` hook tells this file the new user's id, and the `profiles` row and the
//    verification link are written in that same transaction. Anything that fails rolls back all
//    of it: no user, no password, no profile.
// 3. The answer is the same whether the address was free or already has an account: the same
//    status, the same body, no session cookie and no token (`autoSignIn: false`), and it is held
//    back until `SIGN_UP_FLOOR_MS` after the request arrived, so the extra writes of a new
//    account cannot be timed. The library hashes the password on both paths. Nobody is signed
//    in by signing up; the person signs in with the password they chose.
// 4. The verification mail is started after the transaction has committed, and not waited for.
//    The owner of an address that already has an account is sent nothing (research.md, wave 4).
//
// The library's route refuses a request that did not come through this wrapper (`guards.ts`), so
// no other way into the library can create an account without a profile.

/** The library's route that creates an account, below its base path. */
export const SIGN_UP_PATH = '/sign-up/email';

/** Password length in characters (spec FR-007). The library is configured with the same two numbers. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * No answer to a well-formed sign-up leaves earlier than this after the request arrived. Hashing
 * the password takes about a tenth of a second on both paths; the rest hides the few writes that
 * only a new account makes.
 */
export const SIGN_UP_FLOOR_MS = 400;

/** What a deployment decides about sign-up: the server's `TERMS_VERSION`, `PRIVACY_VERSION` and `MIN_ACCOUNT_AGE`. */
export interface SignUpRules {
  readonly termsVersion: string;
  readonly privacyVersion: string;
  /** Years. The person confirms being at least this old; no birth date is asked or stored (research R9). */
  readonly minAccountAge: number;
}

/** The body of a sign-up (contracts/http-api.md section 1). Other fields, a name or a picture among them, are dropped. */
const signUpBody = z.object({
  email: z.string(),
  password: z.string(),
  handle: z.string(),
  termsVersion: z.string(),
  privacyVersion: z.string(),
  ageConfirmed: z.boolean().optional(),
});

export type SignUpRefusal =
  | 'BAD_REQUEST'
  | 'INVALID_EMAIL'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'AGE_NOT_CONFIRMED'
  | 'TERMS_NOT_ACCEPTED'
  | 'HANDLE_INVALID'
  | 'HANDLE_TAKEN';

const REFUSAL_STATUS: Readonly<Record<SignUpRefusal, number>> = {
  BAD_REQUEST: 400,
  INVALID_EMAIL: 400,
  PASSWORD_TOO_SHORT: 400,
  PASSWORD_TOO_LONG: 400,
  AGE_NOT_CONFIRMED: 422,
  TERMS_NOT_ACCEPTED: 422,
  HANDLE_INVALID: 422,
  HANDLE_TAKEN: 409,
};

function refusal(code: SignUpRefusal, message: string): Response {
  return Response.json({ code, message }, { status: REFUSAL_STATUS[code], headers: { 'cache-control': 'no-store' } });
}

interface SignUpScope {
  /** The user the library created in this sign-up, once it has. */
  createdUserId: string | null;
}

const signUp = new AsyncLocalStorage<SignUpScope>();

/** True while the calling code runs inside a sign-up that came through `signUpInOneTransaction`. */
export function insideSignUp(): boolean {
  return signUp.getStore() !== undefined;
}

/** For `databaseHooks.user.create.after`: notes the user a sign-up created. */
export function noteCreatedUser(created: Record<string, unknown>): void {
  const scope = signUp.getStore();
  if (scope === undefined || created['isAnonymous'] === true || typeof created['id'] !== 'string') return;
  scope.createdUserId = created['id'];
}

/** True for a request that asks the library for a new account with email and password. */
export function isEmailSignUp(request: Request, basePath: string): boolean {
  if (request.method.toUpperCase() !== 'POST') return false;
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  return path === `${basePath}${SIGN_UP_PATH}`;
}

/** An error answer of the library, or a taken handle, carried out of the transaction so that it rolls back. */
class RolledBack {
  readonly response: Response;
  constructor(response: Response) {
    const headers = new Headers(response.headers);
    for (const name of ['set-cookie', 'set-auth-token']) headers.delete(name);
    this.response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

export interface SignUpOptions {
  readonly db: Database;
  readonly basePath: string;
  readonly rules: SignUpRules;
  /** Called after the transaction committed, for a new account only: starts the verification mail. */
  readonly onCreated: (account: { userId: string; email: string; verificationToken: string }) => void;
  /** `SIGN_UP_FLOOR_MS` unless given; tests of other things may shorten it. */
  readonly floorMs?: number | undefined;
}

const HANDLE_TAKEN_MESSAGE = 'That handle is taken. Choose another one.';

/**
 * Wraps the library's request handler so that a sign-up is checked, is one transaction with its
 * profile, and is answered the same for a new and for a known address (see the top of this file).
 * Every other request goes to the handler as it is.
 */
export function signUpInOneTransaction(handler: (request: Request) => Promise<Response>, options: SignUpOptions): (request: Request) => Promise<Response> {
  const { db, rules } = options;
  const floorMs = options.floorMs ?? SIGN_UP_FLOOR_MS;

  return async (request) => {
    if (!isEmailSignUp(request, options.basePath)) return handler(request);
    const arrived = Date.now();

    let raw: unknown;
    try {
      raw = await request.clone().json();
    } catch {
      return refusal('BAD_REQUEST', 'The request was not understood.');
    }
    const parsed = signUpBody.safeParse(raw);
    if (!parsed.success) return refusal('BAD_REQUEST', 'The request was not understood.');
    const body = parsed.data;

    // The order is fixed and none of it looks at whether the address has an account.
    const email = storableAddress(body.email);
    if (email === null) return refusal('INVALID_EMAIL', 'Use another email address.');
    if (body.password.length < PASSWORD_MIN_LENGTH) return refusal('PASSWORD_TOO_SHORT', `The password must have at least ${PASSWORD_MIN_LENGTH} characters.`);
    if (body.password.length > PASSWORD_MAX_LENGTH) return refusal('PASSWORD_TOO_LONG', `The password must have at most ${PASSWORD_MAX_LENGTH} characters.`);
    if (body.ageConfirmed !== true) return refusal('AGE_NOT_CONFIRMED', `Confirm that you are at least ${rules.minAccountAge} years old.`);
    if (body.termsVersion !== rules.termsVersion || body.privacyVersion !== rules.privacyVersion) {
      return refusal('TERMS_NOT_ACCEPTED', 'Accept the current terms and privacy policy.');
    }
    const claim = await checkHandleClaim(db, body.handle);
    if (!claim.ok) {
      if (claim.reason === 'invalid') return refusal('HANDLE_INVALID', 'A handle has 3 to 20 letters, digits, underscores or hyphens and starts with a letter.');
      if (claim.reason === 'reserved') return refusal('HANDLE_INVALID', 'That handle is not available. Choose another one.');
      return refusal('HANDLE_TAKEN', HANDLE_TAKEN_MESSAGE);
    }

    // The library gets the address, the password and an empty name; the rest is the platform's.
    const forLibrary = new Request(request.url, {
      method: 'POST',
      headers: withJsonBody(request.headers),
      body: JSON.stringify({ name: '', email, password: body.password }),
    });

    const scope: SignUpScope = { createdUserId: null };
    const outcome: { created: { userId: string; email: string; verificationToken: string } | null } = { created: null };
    let answer: Response;
    try {
      answer = await db.transaction(() =>
        signUp.run(scope, async () => {
          const response = await handler(forLibrary);
          if (response.status >= 400) throw new RolledBack(response);
          const userId = scope.createdUserId;
          // No new user: the address has an account already. Nothing is written and nothing is said.
          if (userId === null) return accepted();
          try {
            await db.transaction(async (tx) => {
              await tx.insert(profiles).values({
                userId,
                handle: claim.handle,
                avatarSeed: userId,
                isGuest: false,
                termsVersion: rules.termsVersion,
                privacyVersion: rules.privacyVersion,
                termsAcceptedAt: sql`now()`,
                ageConfirmedAt: sql`now()`,
                lastSeenAt: sql`now()`,
              });
            });
          } catch (error) {
            // Someone took the handle between the check and the write: the unique index decides.
            if (isHandleCollision(error)) throw new RolledBack(refusal('HANDLE_TAKEN', HANDLE_TAKEN_MESSAGE));
            throw error;
          }
          const verificationToken = await issueEmailLink(db, { userId, kind: 'verify', email });
          outcome.created = { userId, email, verificationToken };
          return accepted();
        }),
      );
    } catch (error) {
      if (!(error instanceof RolledBack)) throw error;
      outcome.created = null;
      answer = error.response;
    }

    if (outcome.created !== null) options.onCreated(outcome.created);
    const wait = floorMs - (Date.now() - arrived);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    return answer;
  };
}

/** The one answer to a sign-up that was accepted, for a new and for a known address alike. */
function accepted(): Response {
  return Response.json({ status: true }, { status: 200, headers: { 'cache-control': 'no-store' } });
}

function withJsonBody(original: Headers): Headers {
  const headers = new Headers(original);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return headers;
}
