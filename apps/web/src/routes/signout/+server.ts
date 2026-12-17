import { post } from '../../lib/server/ask.ts';
import type { RequestHandler } from './$types';

/**
 * "Sign out": the target of the header's form, so it works as a plain form post. The server ends
 * the session and answers with the cookie lines that remove it from the browser; they are passed
 * on by `hooks.server.ts`. A request from another site never gets here (`lib/server/origin.ts`).
 */
export const POST: RequestHandler = async (event) => {
  const answer = await post(event, '/api/auth/sign-out');
  // Without an answer the session may still be there: say so instead of "you are signed out".
  const target = answer.status === 0 ? '/' : '/?done=signed-out';
  return new Response(null, { status: 303, headers: { location: target, 'cache-control': 'no-store' } });
};
