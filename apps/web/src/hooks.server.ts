import type { Handle } from '@sveltejs/kit/hooks';
import { apiFor, setCookieLines } from './lib/server/api.ts';

/**
 * Asks the server who the request's session belongs to, once per page request, so every page is
 * rendered with the identity already in it and works with JavaScript off.
 *
 * The server renews a session in use once a day and answers with a new cookie line; that line is
 * passed on to the browser as it is, or the cookie would run out while the session lives on.
 * A request without any cookie is a visitor and costs no call.
 */
export const handle: Handle = async ({ event, resolve }) => {
  event.locals.identity = null;
  let renewed: string[] = [];
  const isPage = event.request.method === 'GET' && !event.url.pathname.startsWith('/healthz');
  if (isPage && (event.request.headers.get('cookie') ?? '') !== '') {
    try {
      const answer = await apiFor(event).api.me.$get();
      if (answer.status === 200) event.locals.identity = await answer.json();
      renewed = setCookieLines(answer);
    } catch {
      // The server cannot be reached: the page is shown as to a visitor.
    }
  }
  const response = await resolve(event);
  for (const line of renewed) response.headers.append('set-cookie', line);
  return response;
};
