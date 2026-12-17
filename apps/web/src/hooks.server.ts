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
 * - A public profile (`/u/...`) is never stored, by anyone: its page, its redirect to the handle's
 *   own letter case and its 404 alike (review of PR #47, finding 1). A browser keeps a 301 with no
 *   `Cache-Control` for good, so after a handle changed only in letter case a visitor would be
 *   sent back and forth between the two addresses; and a renamed or deleted profile is gone at
 *   once (FR-028).
 * - A page with a token in its address (a reset or verification link) is never stored, and tells
 *   the browser to name only this site, not the address, when the page leads elsewhere. Not
 *   `no-referrer`: with that a form on the page would post `Origin: null` and be refused
 *   (contracts/http-api.md).
 */
/** `/u/<handle>` and everything under `/u/`. */
function isProfilePath(pathname: string): boolean {
  return pathname === '/u' || pathname.startsWith('/u/');
}

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.identity = null;
  event.locals.cookieLines = [];
  const refused = refuseCrossSite(event);
  if (refused !== null) return refused;

  const carriedCookie = (event.request.headers.get('cookie') ?? '') !== '';
  const response = await resolve(event);
  for (const line of event.locals.cookieLines) response.headers.append('set-cookie', line);
  if (carriedCookie || event.locals.identity !== null || event.locals.cookieLines.length > 0) response.headers.set('cache-control', 'private, no-store');
  else if (isProfilePath(event.url.pathname)) response.headers.set('cache-control', 'no-store');
  if (event.route.id !== null && TOKEN_PAGES.has(event.route.id)) {
    response.headers.set('cache-control', 'private, no-store');
    response.headers.set('referrer-policy', 'strict-origin');
  }
  return response;
};
