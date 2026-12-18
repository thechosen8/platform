import type { PageServerLoad } from './$types';

/** Fixed texts for a refused "play as a guest"; the address carries only the key. */
const REFUSALS: Readonly<Record<string, string>> = {
  limit: 'Too many guests have started from your network in the last hour. Try again later, or create an account.',
  unavailable: 'Playing as a guest is not available right now. Try again in a moment.',
  failed: 'That did not work. Try again.',
};

/** Fixed texts for what just happened on another page; the address carries only the key. */
const NOTICES: Readonly<Record<string, string>> = {
  'signed-out': 'You are signed out.',
  deleted: 'Your account is deleted, and you are signed out everywhere.',
};

export const load: PageServerLoad = ({ url }) => {
  const key = url.searchParams.get('guest') ?? '';
  const done = url.searchParams.get('done') ?? '';
  return {
    refusal: Object.hasOwn(REFUSALS, key) ? (REFUSALS[key] ?? null) : null,
    notice: Object.hasOwn(NOTICES, done) ? (NOTICES[done] ?? null) : null,
  };
};
