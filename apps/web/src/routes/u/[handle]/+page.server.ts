import { error, redirect } from '@sveltejs/kit';
import { get } from '../../../lib/server/ask.ts';
import type { PageServerLoad } from './$types';

// A player's public profile, rendered on the server so that it is complete with JavaScript off
// and for search engines and link previews (spec FR-022, FR-023; research R6; tasks T050).
//
// The page shows what `GET /api/profiles/:handle` answers and nothing else: that route's answer is
// the allow-list (apps/server/src/routes/profiles.ts). Another letter case than the account's own
// is sent to the canonical address with a permanent redirect; an unknown, guest or deleted handle
// is a 404 page.

/** What the page shows; later features fill their places under `sections` (FR-025). */
export interface ShownProfile {
  readonly handle: string;
  readonly displayName: string | null;
  readonly avatarSeed: string;
  readonly createdAt: string;
  readonly verified: boolean;
}

function shown(body: Readonly<Record<string, unknown>>): ShownProfile | null {
  const { handle, displayName, avatarSeed, createdAt, verified } = body;
  if (typeof handle !== 'string' || typeof avatarSeed !== 'string' || typeof createdAt !== 'string' || typeof verified !== 'boolean') return null;
  if (displayName !== null && typeof displayName !== 'string') return null;
  return { handle, displayName, avatarSeed, createdAt, verified };
}

export const load: PageServerLoad = async (event) => {
  const asked = event.params.handle;
  const answer = await get(event, `/api/profiles/${encodeURIComponent(asked)}`);
  if (answer.status === 404) error(404, 'No player has this handle.');
  const profile = answer.status === 200 ? shown(answer.body) : null;
  if (profile === null) error(503, 'This profile cannot be shown right now. Try again in a moment.');
  const canonical = answer.body['canonicalHandle'];
  if (typeof canonical === 'string' && canonical !== asked) redirect(301, `/u/${encodeURIComponent(canonical)}`);
  // The page's own address, for the canonical link and the preview's `og:url`.
  return { profile, origin: event.url.origin };
};
