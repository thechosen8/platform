import { redirect } from '@sveltejs/kit';
import { field } from '../../lib/server/ask.ts';
import { identify } from '../../lib/server/identity.ts';
import { changeProfile } from '../../lib/server/profile-change.ts';
import { takeUpgradeNote } from '../../lib/server/upgrade-flash.ts';
import type { Actions, PageServerLoad } from './$types';

// Where a new account lands (contracts/http-api.md section 3): after a guest saved its progress,
// and to choose a handle when the account still has none of its own. A guest upgraded through a
// provider keeps its generated guest handle until it chooses one here; that choice is its first,
// not a change (spec edge case). An account never chooses a `guest-` handle (FR-020), so that
// prefix says the handle is still the generated one.

const GUEST_PREFIX = 'guest-';

export const load: PageServerLoad = async (event) => {
  const identity = await identify(event);
  if (identity === null) redirect(303, '/signin');
  if (identity.isGuest) redirect(303, '/signup');
  const needsHandle = identity.handle === null || identity.handle.startsWith(GUEST_PREFIX);
  // Right after a guest's upgrade only, once (lib/server/upgrade-flash.ts).
  const upgraded = takeUpgradeNote(event.cookies, identity.userId, event.url.protocol === 'https:');
  return { needsHandle, upgraded, handle: identity.handle ?? '' };
};

export const actions: Actions = {
  default: async (event) => {
    const identity = await identify(event);
    if (identity === null) redirect(303, '/signin');
    if (identity.isGuest) redirect(303, '/signup');
    const handle = field(await event.request.formData(), 'handle').trim();
    return changeProfile(event, { handle }, '/welcome', { handle, displayName: '' });
  },
};
