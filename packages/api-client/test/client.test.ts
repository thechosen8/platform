import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { createApiClient } from '../src/index.ts';

function recordingFetch(answer: () => Response) {
  const calls: Array<{ url: string; method: string; headers: Headers }> = [];
  const fetchLike = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    calls.push({
      url: request?.url ?? String(input),
      method: init?.method ?? request?.method ?? 'GET',
      headers: new Headers(init?.headers ?? request?.headers),
    });
    return answer();
  };
  return { calls, fetchLike };
}

const ME = {
  userId: 'fixture-user',
  handle: 'guest-abc123',
  displayName: null,
  isGuest: true,
  emailVerified: false,
  verified: false,
  avatarSeed: 'fixture-user',
  createdAt: '2026-12-17T00:00:00.000Z',
  handleChangeAllowedAt: null,
};

describe('createApiClient (T011)', () => {
  it('calls the server route by its path and gives the answer the route declares', async () => {
    const { calls, fetchLike } = recordingFetch(() => Response.json(ME));
    const client = createApiClient('https://chosen8.example', { fetch: fetchLike });

    const response = await client.api.me.$get();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://chosen8.example/api/me');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.has('authorization')).toBe(false);

    if (response.status === 200) {
      const body = await response.json();
      // The body of contracts/http-api.md section 2.
      expectTypeOf(body).toEqualTypeOf<{
        userId: string;
        handle: string | null;
        displayName: string | null;
        isGuest: boolean;
        emailVerified: boolean;
        verified: boolean;
        avatarSeed: string;
        createdAt: string;
        handleChangeAllowedAt: string | null;
      }>();
      expect(body).toEqual(ME);
    } else {
      expect.unreachable('the fixture answers 200');
    }
  });

  it('types the error answer as the shared error body', async () => {
    const { fetchLike } = recordingFetch(() => Response.json({ code: 'UNAUTHENTICATED', message: 'Sign in to continue.' }, { status: 401 }));
    const response = await createApiClient('https://chosen8.example', { fetch: fetchLike }).api.me.$get();
    expect(response.status).toBe(401);
    if (response.status === 401) {
      const body = await response.json();
      expectTypeOf(body).toEqualTypeOf<{ readonly code: string; readonly message: string }>();
      expect(body.code).toBe('UNAUTHENTICATED');
    }
  });

  it('knows the health route too', async () => {
    const { calls, fetchLike } = recordingFetch(() => Response.json({ status: 'ok', runtime: 'node', version: '0.1.0' }));
    await createApiClient('https://chosen8.example', { fetch: fetchLike }).api.health.$get();
    expect(calls[0]?.url).toBe('https://chosen8.example/api/health');
  });

  it('sends a token as a bearer header when one is given, asked for on every request', async () => {
    const { calls, fetchLike } = recordingFetch(() => Response.json(ME));
    let token: string | null = 'fixture-token.fixture-signature';
    const client = createApiClient('https://chosen8.example', { fetch: fetchLike, token: () => token });
    await client.api.me.$get();
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer fixture-token.fixture-signature');
    token = null;
    await client.api.me.$get();
    expect(calls[1]?.headers.has('authorization')).toBe(false);
  });

  it('imports from the server once, and only its types', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const fromApps = source.split('\n').filter((line) => /from\s+'[^']*apps\//.test(line) || /@chosen8\/(server|web|worker|demo)/.test(line));
    expect(fromApps).toHaveLength(1);
    expect(fromApps[0]).toMatch(/^import type \{ AppType \} from /);
  });
});
