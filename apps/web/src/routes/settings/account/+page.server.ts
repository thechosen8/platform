import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { field, get, post, refusalText, type Answer } from '../../../lib/server/ask.ts';
import { identify } from '../../../lib/server/identity.ts';
import type { Actions, PageServerLoad } from './$types';

// The account's own settings: its address, its password, and the devices signed in to it.
// Everything shown comes from the server for the session of this request; the page names no
// account in what it sends, so there is nothing to point at another one.

interface SessionEntry {
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

/** Fixed texts for what an action just did; the address carries only the key. */
const NOTICES: Readonly<Record<string, string>> = {
  email: 'A mail with a link is on its way to the new address, and a note to the old one. Your address changes when you open the link.',
  password: 'Your password is changed, and your other devices are signed out.',
  resend: 'A new mail with a link is on its way. Earlier links no longer work.',
  sessions: 'Your other devices are signed out.',
};

const EMAIL_TEXTS: Readonly<Record<string, string>> = {
  INVALID_EMAIL: 'Enter an email address you can read mail at.',
  EMAIL_UNCHANGED: 'That is your address already.',
  INVALID_PASSWORD: 'That is not your password.',
  RATE_LIMITED: 'Too many attempts, or a mail was sent a moment ago. Wait a minute, then try again.',
};

/** The field of the email form a refusal is about. */
const EMAIL_FIELDS: Readonly<Record<string, string>> = {
  INVALID_EMAIL: 'newEmail',
  EMAIL_UNCHANGED: 'newEmail',
  INVALID_PASSWORD: 'emailPassword',
};

const PASSWORD_TEXTS: Readonly<Record<string, readonly ['current' | 'new' | 'form', string]>> = {
  INVALID_PASSWORD: ['current', 'That is not your current password.'],
  PASSWORD_TOO_SHORT: ['new', 'The password needs at least 8 characters.'],
  PASSWORD_TOO_LONG: ['new', 'The password can have at most 128 characters.'],
  RATE_LIMITED: ['form', 'Too many failed attempts. Wait a minute, then try again.'],
};

function isSessionEntry(value: unknown): value is SessionEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry['current'] === 'boolean' && typeof entry['createdAt'] === 'string' && typeof entry['lastUsedAt'] === 'string';
}

/** A signed-out request has nothing to change here: back to sign-in, as the page's own load does. */
function signedOut(answer: Answer): void {
  if (answer.status === 401) redirect(303, '/signin?done=account');
}

export const load: PageServerLoad = async (event) => {
  const identity = await identify(event);
  if (identity === null) redirect(303, '/signin?done=account');
  const key = event.url.searchParams.get('done') ?? '';
  const notice = Object.hasOwn(NOTICES, key) ? (NOTICES[key] ?? null) : null;
  if (identity.isGuest) return { notice, isGuest: true, email: null, emailVerified: false, sessions: [] as SessionEntry[] };

  const [account, sessions] = await Promise.all([get(event, '/api/me/account'), get(event, '/api/me/sessions')]);
  const email = account.body['email'];
  const listed = sessions.body['sessions'];
  return {
    notice,
    isGuest: false,
    email: typeof email === 'string' ? email : null,
    emailVerified: account.body['emailVerified'] === true,
    sessions: Array.isArray(listed) ? listed.filter(isSessionEntry) : [],
  };
};

async function simple(event: RequestEvent, path: string, done: string, form: 'resend' | 'sessions', own: Readonly<Record<string, string>> = {}) {
  const answer = await post(event, path);
  if (answer.status === 200) redirect(303, `/settings/account?done=${done}`);
  signedOut(answer);
  return fail(answer.status === 429 ? 429 : 400, { form, problem: refusalText(answer.code, own), errors: {} as Record<string, string>, newEmail: '' });
}

export const actions: Actions = {
  email: async (event) => {
    const form = await event.request.formData();
    const newEmail = field(form, 'newEmail').trim();
    // The server asks for the password again before it changes where the account's mail goes.
    // It is never sent back to the page.
    const answer = await post(event, '/api/auth/change-email', { newEmail, currentPassword: field(form, 'emailPassword') });
    if (answer.status === 200) redirect(303, '/settings/account?done=email');
    signedOut(answer);
    const onField = Object.hasOwn(EMAIL_FIELDS, answer.code) ? (EMAIL_FIELDS[answer.code] ?? '') : '';
    return fail(answer.status === 429 ? 429 : 400, {
      form: 'email' as const,
      newEmail,
      errors: (onField !== '' ? { [onField]: EMAIL_TEXTS[answer.code] ?? '' } : {}) as Record<string, string>,
      problem: onField !== '' ? '' : refusalText(answer.code, EMAIL_TEXTS),
    });
  },

  password: async (event) => {
    const form = await event.request.formData();
    // Changing the password signs the other devices out: whoever knew the old one is out.
    const answer = await post(event, '/api/auth/change-password', {
      currentPassword: field(form, 'currentPassword'),
      newPassword: field(form, 'newPassword'),
      revokeOtherSessions: true,
    });
    if (answer.status === 200) redirect(303, '/settings/account?done=password');
    signedOut(answer);
    const about = PASSWORD_TEXTS[answer.code];
    const errors: Record<string, string> = {};
    if (about?.[0] === 'current') errors['currentPassword'] = about[1];
    if (about?.[0] === 'new') errors['newPassword'] = about[1];
    return fail(answer.status === 429 ? 429 : 400, {
      form: 'password' as const,
      newEmail: '',
      errors,
      problem: about === undefined ? refusalText(answer.code) : about[0] === 'form' ? about[1] : '',
    });
  },

  resend: (event) =>
    simple(event, '/api/auth/send-verification-email', 'resend', 'resend', {
      RATE_LIMITED: 'A mail was sent a moment ago. Wait a minute before asking for another.',
      EMAIL_ALREADY_VERIFIED: 'Your address is confirmed already.',
    }),

  sessions: (event) => simple(event, '/api/auth/revoke-other-sessions', 'sessions', 'sessions'),
};
