// A recent sign-in (spec FR-027, research.md D3): what a deletion and a provider link ask for.

/** Refusal code for a request that needs a sign-in made within the last 5 minutes. */
export const REAUTH_REQUIRED = 'REAUTH_REQUIRED';

/** A deletion, or a provider link to an account, asks for a sign-in at most this old (spec FR-027). */
export const REAUTH_WINDOW_MS = 5 * 60 * 1000;

/**
 * True when the session was made within the last 5 minutes (spec FR-027, research.md D3).
 * Entering the password again, or going through the provider again, signs in and makes a new
 * session, so one rule covers every sign-in method. A refresh does not change when a session was
 * made, so a session in use for longer is not "recent".
 */
export function isRecentSignIn(sessionCreatedAt: Date, nowMs: number): boolean {
  return nowMs - sessionCreatedAt.getTime() <= REAUTH_WINDOW_MS;
}
