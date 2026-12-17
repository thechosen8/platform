import { fail } from '@sveltejs/kit';
import { post, refusalText } from '../../../lib/server/ask.ts';
import type { Actions } from './$types';

// The page of a verification link (a new account's address, or a changed one). Opening it uses
// nothing: a mail scanner that fetches the link must not confirm the address, so the page asks
// and only the form's post uses the token. The token is in the address: see `hooks.server.ts`.

export const actions: Actions = {
  default: async (event) => {
    const answer = await post(event, '/api/auth/verify-email', { token: event.params.token });
    if (answer.status === 200) return { confirmed: true, changed: answer.body['kind'] === 'change' };
    if (answer.code === 'INVALID_TOKEN') return fail(400, { confirmed: false, changed: false, refused: true, problem: '' });
    return fail(400, { confirmed: false, changed: false, refused: false, problem: refusalText(answer.code) });
  },
};
