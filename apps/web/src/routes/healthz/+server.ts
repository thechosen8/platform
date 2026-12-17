import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
  return new Response(JSON.stringify({ status: 'ok' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
