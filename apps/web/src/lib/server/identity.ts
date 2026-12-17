import type { RequestEvent } from '@sveltejs/kit';
import { apiFor, setCookieLines, type Identity } from './api.ts';
import { logServerUnreachable } from './log.ts';

type Asker = Pick<RequestEvent, 'request' | 'url' | 'getClientAddress' | 'locals'>;

/** The one question per request, by the request's own `locals`: a layout and a page ask at the same moment. */
const asked = new WeakMap<App.Locals, Promise<Identity | null>>();

async function ask(event: Asker): Promise<Identity | null> {
  if ((event.request.headers.get('cookie') ?? '') === '') return null;
  try {
    const answer = await apiFor(event).api.me.$get();
    if (answer.status === 200) event.locals.identity = await answer.json();
    event.locals.cookieLines.push(...setCookieLines(answer));
  } catch (error) {
    // The server cannot be reached: the page is shown as to a visitor.
    logServerUnreachable(error);
  }
  return event.locals.identity;
}

/**
 * Who the request's session belongs to, asked of the server once per request and only when a
 * page is rendered (the root layout asks; a route that only redirects does not). A request
 * without any cookie is a visitor and costs no call.
 *
 * The server renews a session in use once a day and answers with a new cookie line; that line is
 * kept for `hooks.server.ts`, which passes it on to the browser as it is.
 */
export function identify(event: Asker): Promise<Identity | null> {
  let answer = asked.get(event.locals);
  if (answer === undefined) {
    answer = ask(event);
    asked.set(event.locals, answer);
  }
  return answer;
}
