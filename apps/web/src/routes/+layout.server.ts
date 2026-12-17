import { identify } from '../lib/server/identity.ts';
import type { LayoutServerLoad } from './$types';

/** The identity the server gives for this request, for every page. */
export const load: LayoutServerLoad = async (event) => {
  return { identity: await identify(event) };
};
