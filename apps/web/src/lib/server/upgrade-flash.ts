import type { Cookies } from '@sveltejs/kit';

// The one-time note that a guest's progress was saved (review of PR #47, finding 8). The
// save-progress action sets it on its redirect to `/welcome`, with the user id the server answered
// for the upgraded account; `/welcome` shows the note once, for that account only, and removes it.
// Opening `/welcome` any other way, or as another account, shows nothing.

const NAME = 'chosen8_upgraded';
const PATH = '/welcome';
/** Long enough for the redirect to be followed, short enough not to linger. */
const MAX_AGE_SECONDS = 60;

/** Sets the note for the account `userId`, on the answer that redirects to `/welcome`. */
export function noteUpgrade(cookies: Cookies, userId: string, secure: boolean): void {
  cookies.set(NAME, userId, { path: PATH, httpOnly: true, sameSite: 'lax', secure, maxAge: MAX_AGE_SECONDS });
}

/** Whether the note is there for `userId`; it is removed either way, so it is shown once. */
export function takeUpgradeNote(cookies: Cookies, userId: string, secure: boolean): boolean {
  const noted = cookies.get(NAME);
  if (noted === undefined) return false;
  cookies.delete(NAME, { path: PATH, httpOnly: true, sameSite: 'lax', secure });
  return noted === userId;
}
