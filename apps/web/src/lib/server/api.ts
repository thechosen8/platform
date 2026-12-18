import { createApiClient, type ApiClient } from '@chosen8/api-client';
import type { RequestEvent } from '@sveltejs/kit';

// The web app's own calls to the server, made while it renders a page or handles a form.
//
// Such a call is not a browser request, so it says itself where it comes from (the HTTP
// contract's header): `Origin` is this app's origin, the player's cookie is passed on as it
// arrived, and so is the client address this app was told by the proxy. Nothing else of the
// player's request is forwarded.

/** Where the server listens, as this app reaches it (inside the stack: `http://server:3000`). */
export function apiUrl(): string {
  return (process.env['API_URL'] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
}

/** The header in which the server reads the client address; the proxy sets the same one for the browser's own calls. */
const CLIENT_ADDRESS_HEADER = 'x-forwarded-for';

/**
 * The headers of a server-side call made for `event`. Without a client address the header is
 * left out, and the server refuses whatever it limits by address.
 */
export function forwardedHeaders(event: Pick<RequestEvent, 'request' | 'url' | 'getClientAddress'>, cookieOverride?: string): Headers {
  const headers = new Headers({ origin: event.url.origin });
  const cookie = cookieOverride ?? event.request.headers.get('cookie');
  if (cookie !== null && cookie.length > 0) headers.set('cookie', cookie);
  let address: string | null = null;
  try {
    address = event.getClientAddress();
  } catch {
    // The adapter was told which header names the address and the request has none.
  }
  if (address !== null && address.length > 0) headers.set(CLIENT_ADDRESS_HEADER, address);
  return headers;
}

/**
 * A `fetch` to the server that carries the headers above; redirects are handed back, not followed.
 * `cookieOverride` sends another session's cookie instead of the request's (one the action just
 * signed in with, for a step that asks for a recent sign-in).
 */
export function serverFetch(event: Pick<RequestEvent, 'request' | 'url' | 'getClientAddress'>, cookieOverride?: string) {
  const forwarded = forwardedHeaders(event, cookieOverride);
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    forwarded.forEach((value, name) => headers.set(name, value));
    return fetch(input, { ...init, headers, redirect: 'manual' });
  };
}

/** The typed client of the server's routes, for one request of a player. */
export function apiFor(event: Pick<RequestEvent, 'request' | 'url' | 'getClientAddress'>): ApiClient {
  return createApiClient(apiUrl(), { fetch: serverFetch(event) });
}

/** The answer of `GET /api/me` (contracts/http-api.md section 2). */
export type Identity = Awaited<ReturnType<Awaited<ReturnType<ApiClient['api']['me']['$get']>>['json']>> extends infer Body
  ? Body extends { userId: string }
    ? Body
    : never
  : never;

/** The session cookie lines of a server answer, to hand to the browser unchanged. */
export function setCookieLines(response: Response): string[] {
  return response.headers.getSetCookie();
}
