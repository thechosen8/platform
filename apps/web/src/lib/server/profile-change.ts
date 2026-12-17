import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { patch, refusalText, type Answer } from './ask.ts';

// The one way the pages change an account's own profile: `PATCH /api/me/profile` with the fields
// the form changed (contracts/http-api.md section 2). Used by `/settings/profile` and `/welcome`.

/** Which field a refusal is about, and what to say there. */
export const PROFILE_REFUSALS: Readonly<Record<string, readonly ['handle' | 'displayName', string]>> = {
  HANDLE_INVALID: ['handle', 'A handle has 3 to 20 letters, digits, underscores or hyphens and starts with a letter. Some names are not available.'],
  HANDLE_TAKEN: ['handle', 'That handle is taken. Choose another one.'],
  HANDLE_CHANGE_TOO_SOON: ['handle', 'You changed your handle less than 30 days ago.'],
  DISPLAY_NAME_INVALID: ['displayName', 'A display name has 1 to 32 characters, with at least one that can be seen, and no control or blank-looking characters.'],
};

type Asker = Pick<RequestEvent, 'request' | 'url' | 'getClientAddress' | 'locals'>;

/**
 * Sends the change and redirects to `done` when it went through; otherwise the refusal for the
 * form, with what was typed and the date from which the handle may change when that is why.
 */
export async function changeProfile(event: Asker, change: { handle?: string; displayName?: string | null }, done: string, values: Record<string, string>) {
  const answer: Answer = await patch(event, '/api/me/profile', change);
  if (answer.status === 200) redirect(303, done);
  if (answer.status === 401) redirect(303, '/signin?done=account');
  const about = PROFILE_REFUSALS[answer.code];
  const allowedAt = typeof answer.body['allowedAt'] === 'string' ? answer.body['allowedAt'] : null;
  const errors: Record<string, string> = {};
  if (about !== undefined) errors[about[0]] = allowedAt === null ? about[1] : `${about[1]} You can change it again from ${allowedAt.slice(0, 10)}.`;
  return fail(answer.status === 429 && allowedAt === null ? 429 : 400, { values, errors, problem: about === undefined ? refusalText(answer.code) : '' });
}
