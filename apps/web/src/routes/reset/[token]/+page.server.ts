import { fail, redirect } from '@sveltejs/kit';
import { field, post, refusalText } from '../../../lib/server/ask.ts';
import type { Actions } from './$types';

// The page of a reset link. The token is in the address, so `hooks.server.ts` keeps this page out
// of every store and out of the referrer; nothing here logs it or puts it into the page's text.

const OWN: Readonly<Record<string, string>> = {
  PASSWORD_TOO_SHORT: 'The password needs at least 8 characters.',
  PASSWORD_TOO_LONG: 'The password can have at most 128 characters.',
};

export const actions: Actions = {
  default: async (event) => {
    const form = await event.request.formData();
    const answer = await post(event, '/api/auth/reset-password', { token: event.params.token, newPassword: field(form, 'password') });
    if (answer.status === 200) redirect(303, '/signin?done=reset');
    if (Object.hasOwn(OWN, answer.code)) return fail(400, { error: OWN[answer.code] ?? '', expired: false, problem: '' });
    if (answer.code === 'INVALID_TOKEN') return fail(400, { error: '', expired: true, problem: '' });
    return fail(400, { error: '', expired: false, problem: refusalText(answer.code) });
  },
};
