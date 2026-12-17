import { fail, redirect } from '@sveltejs/kit';
import { field, post, refusalText } from '../../lib/server/ask.ts';
import { identify } from '../../lib/server/identity.ts';
import type { Actions, PageServerLoad } from './$types';

/** Fixed texts for what just happened on another page; the address carries only the key. */
const NOTICES: Readonly<Record<string, string>> = {
  reset: 'Your password is changed. Sign in with the new one.',
  verified: 'Your email address is confirmed. Sign in to go on.',
  account: 'Sign in to see your account settings.',
};

const OWN: Readonly<Record<string, string>> = {
  // One text for a wrong password and for an address without an account (spec FR-010).
  INVALID_EMAIL_OR_PASSWORD: 'The email address or the password is not right.',
  INVALID_EMAIL: 'The email address or the password is not right.',
  BAD_REQUEST: 'Enter your email address and your password.',
  RATE_LIMITED: 'Too many failed attempts. Wait a minute, then try again.',
};

export const load: PageServerLoad = async (event) => {
  const identity = await identify(event);
  if (identity !== null && !identity.isGuest) redirect(303, '/');
  const key = event.url.searchParams.get('done') ?? '';
  // A guest who signs in to an account it already has leaves the guest behind (research.md D1);
  // the page says so, and points to the upgrade instead.
  return { notice: Object.hasOwn(NOTICES, key) ? (NOTICES[key] ?? null) : null, isGuest: identity?.isGuest === true };
};

export const actions: Actions = {
  default: async (event) => {
    const form = await event.request.formData();
    const email = field(form, 'email').trim();
    const password = field(form, 'password');
    // The password is never sent back to the page.
    if (email === '' || password === '') return fail(400, { email, problem: OWN['BAD_REQUEST'] ?? '' });
    const answer = await post(event, '/api/auth/sign-in/email', { email, password });
    if (answer.status !== 200) return fail(answer.status === 429 ? 429 : 400, { email, problem: refusalText(answer.code, OWN) });
    redirect(303, '/');
  },
};
