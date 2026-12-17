import { redirect } from '@sveltejs/kit';
import { field } from '../../../lib/server/ask.ts';
import { identify } from '../../../lib/server/identity.ts';
import { changeProfile } from '../../../lib/server/profile-change.ts';
import type { Actions, PageServerLoad } from './$types';

// The account's own profile: its handle, at most once every 30 days, and its display name (spec
// FR-021, FR-022; tasks T051). The page names no account in what it sends; the server changes the
// profile of the session's own identity.

const NOTICES: Readonly<Record<string, string>> = {
  saved: 'Your profile is saved.',
};

export const load: PageServerLoad = async (event) => {
  const identity = await identify(event);
  if (identity === null) redirect(303, '/signin?done=account');
  if (identity.isGuest) redirect(303, '/signup');
  const key = event.url.searchParams.get('done') ?? '';
  const allowedAt = identity.handleChangeAllowedAt;
  return {
    notice: Object.hasOwn(NOTICES, key) ? (NOTICES[key] ?? null) : null,
    handle: identity.handle ?? '',
    displayName: identity.displayName ?? '',
    // Only a date still to come is worth saying.
    handleChangeAllowedAt: allowedAt !== null && Date.parse(allowedAt) > Date.now() ? allowedAt : null,
  };
};

export const actions: Actions = {
  default: async (event) => {
    const identity = await identify(event);
    if (identity === null) redirect(303, '/signin?done=account');
    if (identity.isGuest) redirect(303, '/signup');
    const form = await event.request.formData();
    const handle = field(form, 'handle').trim();
    const displayName = field(form, 'displayName');
    // Only what changed is sent: an unchanged handle must not meet the 30-day rule.
    const change: { handle?: string; displayName?: string | null } = {};
    if (handle !== (identity.handle ?? '')) change.handle = handle;
    if (displayName.trim() !== (identity.displayName ?? '')) change.displayName = displayName.trim() === '' ? null : displayName;
    if (Object.keys(change).length === 0) redirect(303, '/settings/profile?done=saved');
    return changeProfile(event, change, '/settings/profile?done=saved', { handle, displayName });
  },
};
