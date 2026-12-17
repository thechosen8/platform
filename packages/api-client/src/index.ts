import { hc } from 'hono/client';
// The one import from an app, and only its types (spec 001 FR-009; the boundary check enforces it).
import type { AppType } from '../../../apps/server/src/app.ts';

export type { AppType };

export interface ApiClientOptions {
  /** Another `fetch`, for server-side rendering and for tests. */
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /**
   * For a client on another allow-listed origin: the signed session token the server gave in the
   * `set-auth-token` header (research R10, D2). Asked for on every request. A page on the
   * platform's own origin leaves this out; its session is the cookie.
   */
  readonly token?: () => string | null | undefined;
}

/**
 * The typed client of the platform's HTTP routes: paths, inputs and answers come from the
 * server's own route types.
 */
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}) {
  const readToken = options.token;
  return hc<AppType>(baseUrl, {
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(readToken !== undefined
      ? {
          headers: (): Record<string, string> => {
            const token = readToken();
            return token ? { Authorization: `Bearer ${token}` } : {};
          },
        }
      : {}),
  });
}

export type ApiClient = ReturnType<typeof createApiClient>;
