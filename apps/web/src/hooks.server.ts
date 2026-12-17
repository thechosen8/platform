import type { Handle } from '@sveltejs/kit/hooks';
import { apiFor, setCookieLines } from './lib/server/api.ts';
import { logServerUnreachable } from './lib/server/log.ts';
import { refuseCrossSite } from './lib/server/origin.ts';

/**
 * Runs before every route.
 *
 * - A request that can change something is refused unless it comes from this app's own origin
 *   (`lib/server/origin.ts`).
 * - It asks the server who the request's session belongs to, once per page request, so every
 *   page is rendered with the identity already in it and works with JavaScript off. A request
 *   without any cookie is a visitor and costs no call.
 * - The server renews a session in use once a day and answers with a new cookie line; that line
 *   is passed on to the browser as it is, or the cookie would run out while the session lives on.
 * - An answer to a request that carried a cookie, or for which an identity was found, is one
 *   player's own: it may hold their identity and a renewed session cookie, so it is marked
 *   `private, no-store` and nothing between the app and the player keeps it for another request.
 */
export const handle: Handle = async ({ event, resolve }) => {
  event.locals.identity = null;
  const refused = refuseCrossSite(event);
  if (refused !== null) return refused;

  let renewed: string[] = [];
  const carriedCookie = (event.request.headers.get('cookie') ?? '') !== '';
  const isPage = event.request.method === 'GET' && !event.url.pathname.startsWith('/healthz');
  if (isPage && carriedCookie) {
    try {
      const answer = await apiFor(event).api.me.$get();
      if (answer.status === 200) event.locals.identity = await answer.json();
      renewed = setCookieLines(answer);
    } catch (error) {
      // The server cannot be reached: the page is shown as to a visitor.
      logServerUnreachable(error);
    }
  }
  const response = await resolve(event);
  for (const line of renewed) response.headers.append('set-cookie', line);
  if (carriedCookie || event.locals.identity !== null) response.headers.set('cache-control', 'private, no-store');
  return response;
};
