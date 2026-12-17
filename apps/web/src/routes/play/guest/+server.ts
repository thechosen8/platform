import { apiUrl, serverFetch, setCookieLines } from '../../../lib/server/api.ts';
import { logServerUnreachable } from '../../../lib/server/log.ts';
import type { RequestHandler } from './$types';

/** Why a guest could not be made, as the home page words it. Only these values are ever put in the address. */
const REASON_BY_CODE: Readonly<Record<string, string>> = {
  RATE_LIMITED: 'limit',
  UNAVAILABLE: 'unavailable',
};

function back(target: string, cookies: readonly string[] = []): Response {
  const headers = new Headers({ location: target, 'cache-control': 'no-store' });
  for (const line of cookies) headers.append('set-cookie', line);
  return new Response(null, { status: 303, headers });
}

/**
 * "Play as a guest": the target of the home page's form, so it works as a plain form post with
 * JavaScript off (spec Story 1, scenario 1). It asks the server for a guest identity on the
 * player's behalf, hands the server's session cookie to the browser exactly as the server wrote
 * it, and sends the browser back to the home page.
 *
 * The server decides everything: the limit per client address, and that a browser which already
 * has a session keeps it.
 *
 * The route reads nothing of the request's body, so it must not act on a request from another
 * site: `hooks.server.ts` refuses every mutating request whose `Origin` is not this app's own
 * before it gets here (`lib/server/origin.ts`).
 */
export const POST: RequestHandler = async (event) => {
  let answer: Response;
  try {
    answer = await serverFetch(event)(`${apiUrl()}/api/auth/sign-in/anonymous`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
  } catch (error) {
    logServerUnreachable(error);
    return back('/?guest=unavailable');
  }
  if (answer.status === 200) return back('/', setCookieLines(answer));

  let code = '';
  try {
    const body: unknown = await answer.json();
    if (typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string') code = (body as { code: string }).code;
  } catch {
    // An answer without a JSON body.
  }
  // This browser already has an identity: show it.
  if (code === 'ALREADY_SIGNED_IN') return back('/');
  return back(`/?guest=${REASON_BY_CODE[code] ?? 'failed'}`);
};
