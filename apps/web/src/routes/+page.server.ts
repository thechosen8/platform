import type { PageServerLoad } from './$types';

/** Fixed texts for a refused "play as a guest"; the address carries only the key. */
const REFUSALS: Readonly<Record<string, string>> = {
  limit: 'Too many guests have started from your network in the last hour. Try again later, or create an account.',
  unavailable: 'Playing as a guest is not available right now. Try again in a moment.',
  failed: 'That did not work. Try again.',
};

export const load: PageServerLoad = ({ url }) => {
  const key = url.searchParams.get('guest') ?? '';
  return { refusal: Object.hasOwn(REFUSALS, key) ? (REFUSALS[key] ?? null) : null };
};
