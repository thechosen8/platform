import type { Handle } from '@sveltejs/kit/hooks';
import { refuseCrossSite } from './lib/server/origin.ts';

/** Pages whose address holds a link's token. */
const TOKEN_PAGES: ReadonlySet<string> = new Set(['/reset/[token]', '/verify/[token]']);

/**
 * Runs before every route.
 *
 * - A request that can change something is refused unless it comes from this app's own origin
 *   (`lib/server/origin.ts`).
 * - Who the request's session belongs to is asked of the server when a page is rendered
 *   (`lib/server/identity.ts`, called by the root layout), so every page has the identity already
 *   in it and works with JavaScript off.
 * - Every `Set-Cookie` line the server answered with while this request was handled (a sign-in,
 *   a sign-out, the daily renewal of a session in use) is passed on to the browser as it is.
 * - An answer to a request that carried a cookie, that sets one, or for which an identity was
 *   found, is one player's own: it is marked `private, no-store` and nothing between the app and
 *   the player keeps it for another request.
 * - A page with a token in its address (a reset or verification link) is never stored, and tells
 *   the browser to name only this site, not the address, when the page leads elsewhere. Not
 *   `no-referrer`: with that a form on the page would post `Origin: null` and be refused
 *   (contracts/http-api.md).
 */
export const handle: Handle = async ({ event, resolve }) => {
  event.locals.identity = null;
  event.locals.cookieLines = [];
  const refused = refuseCrossSite(event);
  if (refused !== null) return refused;

  const carriedCookie = (event.request.headers.get('cookie') ?? '') !== '';
  const response = await resolve(event);
  for (const line of event.locals.cookieLines) response.headers.append('set-cookie', line);
  if (carriedCookie || event.locals.identity !== null || event.locals.cookieLines.length > 0) response.headers.set('cache-control', 'private, no-store');
  if (event.route.id !== null && TOKEN_PAGES.has(event.route.id)) {
    response.headers.set('cache-control', 'private, no-store');
    response.headers.set('referrer-policy', 'strict-origin');
  }
  return response;
};
