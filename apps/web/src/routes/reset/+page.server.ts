import { fail, redirect } from '@sveltejs/kit';
import { field, post, refusalText } from '../../lib/server/ask.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
  return { sent: url.searchParams.get('done') === 'sent' };
};

export const actions: Actions = {
  default: async (event) => {
    const form = await event.request.formData();
    const email = field(form, 'email').trim();
    if (email === '') return fail(400, { email, problem: 'Enter your email address.' });
    const answer = await post(event, '/api/auth/request-password-reset', { email });
    // The server answers the same whether the address has an account; so does this page.
    if (answer.status === 200) redirect(303, '/reset?done=sent');
    return fail(answer.status === 429 ? 429 : 400, {
      email,
      problem: refusalText(answer.code, {
        INVALID_EMAIL: 'Enter your email address.',
        BAD_REQUEST: 'Enter your email address.',
        // Five requests an hour from one network.
        RATE_LIMITED: 'Too many requests from this network. Try again later.',
      }),
    });
  },
};
