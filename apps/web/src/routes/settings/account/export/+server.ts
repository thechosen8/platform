import { apiUrl, serverFetch, setCookieLines } from '../../../../lib/server/api.ts';
import { logServerUnreachable } from '../../../../lib/server/log.ts';
import type { RequestHandler } from './$types';

/** What the settings page says when the file could not be made; the address carries only the key. */
const REFUSED: Readonly<Record<number, string>> = { 403: 'export-guest', 429: 'export-limit' };

/**
 * "Download your data" (spec FR-026; tasks T065): a plain link, so it works with JavaScript off.
 * The server makes the file for the session of this request (`GET /api/me/export`); it is passed
 * on as it came, with the server's file name, and kept by nobody in between. A request without a
 * session goes to sign-in; a refusal goes back to the settings page with a note.
 */
export const GET: RequestHandler = async (event) => {
  let response: Response;
  try {
    response = await serverFetch(event)(`${apiUrl()}/api/me/export`, { method: 'GET' });
  } catch (error) {
    logServerUnreachable(error);
    return new Response(null, { status: 303, headers: { location: '/settings/account?done=export-failed', 'cache-control': 'no-store' } });
  }
  event.locals.cookieLines.push(...setCookieLines(response));
  if (response.status === 200) {
    const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' });
    const disposition = response.headers.get('content-disposition');
    if (disposition !== null && /^attachment; filename="chosen8-export-\d{4}-\d{2}-\d{2}\.json"$/.test(disposition)) headers.set('content-disposition', disposition);
    else headers.set('content-disposition', 'attachment; filename="chosen8-export.json"');
    return new Response(await response.arrayBuffer(), { status: 200, headers });
  }
  await response.body?.cancel();
  const target = response.status === 401 ? '/signin?done=account' : `/settings/account?done=${REFUSED[response.status] ?? 'export-failed'}`;
  return new Response(null, { status: 303, headers: { location: target, 'cache-control': 'no-store' } });
};
