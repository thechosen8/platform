import type { RequestEvent } from '@sveltejs/kit';

// Where a request that changes something may come from: this app's own pages, and nowhere else.
//
// The framework's own cross-site check covers form content types only. A `POST` with another
// content type, or with none, passes it, and a route that acts on a request without reading its
// body (as "play as a guest" does) would act on that one too. So the check is made here, on the
// `Origin` header, for every method that is not a read; `hooks.server.ts` applies it before any
// route runs, which is how a route added later gets it without asking.

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** True for a request that can change something: every method but the three that only read. */
export function isMutating(request: Request): boolean {
  return !READ_METHODS.has(request.method.toUpperCase());
}

/**
 * True when the request says it comes from one of this app's own pages. Every browser sends
 * `Origin` on such a request, so one without the header did not come from a page of ours.
 */
export function isSameOrigin(event: Pick<RequestEvent, 'request' | 'url'>): boolean {
  return event.request.headers.get('origin') === event.url.origin;
}

/** The refusal of a mutating request from elsewhere, or null when the request may go on. */
export function refuseCrossSite(event: Pick<RequestEvent, 'request' | 'url'>): Response | null {
  if (!isMutating(event.request) || isSameOrigin(event)) return null;
  return new Response('Cross-site requests are refused.', {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}
