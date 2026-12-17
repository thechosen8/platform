import type { LayoutServerLoad } from './$types';

/** The identity the server gave for this request (hooks.server.ts), for every page. */
export const load: LayoutServerLoad = ({ locals }) => {
  return { identity: locals.identity };
};
