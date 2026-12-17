import type { Database } from '@chosen8/db/client';
import type { Auth } from '@chosen8/platform/auth';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { withErrorBody } from '../src/errors.ts';

describe('withErrorBody: the library\'s error answers get the shared body (review of PR #33, finding 14)', () => {
  it('leaves an answer that is not an error alone', async () => {
    const ok = Response.json({ token: null });
    expect(await withErrorBody(ok)).toBe(ok);
    const redirect = new Response(null, { status: 302, headers: { location: '/welcome' } });
    expect(await withErrorBody(redirect)).toBe(redirect);
  });

  it('leaves an error that already has a code and a message alone', async () => {
    const given = Response.json({ code: 'GUEST_USE_UPGRADE', message: 'Upgrade instead.' }, { status: 403 });
    expect(await withErrorBody(given)).toBe(given);
  });

  it('adds a code by status to an error with a message only, and keeps the message', async () => {
    const answer = await withErrorBody(Response.json({ message: 'Invalid body' }, { status: 400 }));
    expect(answer.status).toBe(400);
    expect(answer.headers.get('content-type')).toContain('application/json');
    expect(await answer.json()).toEqual({ code: 'BAD_REQUEST', message: 'Invalid body' });
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [422, 'UNPROCESSABLE'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL'],
    [503, 'INTERNAL'],
    [418, 'HTTP_418'],
  ] as Array<[number, string]>)('gives an empty %i answer the code %s and a message', async (status, code) => {
    const answer = await withErrorBody(new Response(null, { status }));
    expect(answer.status).toBe(status);
    const body = (await answer.json()) as { code: string; message: string };
    expect(body.code).toBe(code);
    expect(body.message.length).toBeGreaterThan(0);
  });

  it('gives a text answer (a closed route says "Not Found") the shared body', async () => {
    const answer = await withErrorBody(new Response('Not Found', { status: 404 }));
    expect(await answer.json()).toEqual({ code: 'NOT_FOUND', message: 'Not found.' });
  });

  it('keeps the headers of the answer, cookies among them', async () => {
    const headers = new Headers({ 'content-type': 'text/plain', 'x-kept': 'yes' });
    headers.append('set-cookie', 'a=1; Path=/');
    headers.append('set-cookie', 'b=2; Path=/');
    const answer = await withErrorBody(new Response('nope', { status: 401, headers }));
    expect(answer.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(answer.headers.get('x-kept')).toBe('yes');
    expect(answer.headers.get('content-type')).toBe('application/json');
  });
});

/** These requests never reach a limit. */
const NO_LIMITER = {} as RateLimiter;
const SIGN_UP = { termsVersion: 'draft-1', privacyVersion: 'draft-1', minAccountAge: 16 };

describe('an error nobody handled (findings 2, 19)', () => {
  const SECRET_TEXT = 'select "id" from "user" where "email" = reader@chosen8.example -- params: fixture-token';

  function appThatFails(lines: string[]) {
    const failing = Object.assign(new Error(SECRET_TEXT), { name: 'DrizzleQueryError', query: SECRET_TEXT, params: ['reader@chosen8.example'] });
    const auth = {
      handler: async () => {
        throw failing;
      },
      api: { getSession: async () => ({ response: null, headers: new Headers() }) },
    } as unknown as Auth;
    return createApp({
      runtime: 'node',
      accounts: { auth, db: {} as Database, allowedOrigins: ['https://chosen8.example'], rateLimiter: NO_LIMITER, signUp: SIGN_UP },
      log: (line) => lines.push(line),
    });
  }

  it('answers INTERNAL and logs the name of the error, never its message or what it carries', async () => {
    const lines: string[] = [];
    // A route of the library that no limit stands in front of, so the request reaches the handler.
    const response = await appThatFails(lines).request('/api/auth/request-password-reset', {
      method: 'POST',
      headers: { origin: 'https://chosen8.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'reader@chosen8.example', password: 'fixture-password-1' }),
    });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ code: 'INTERNAL', message: expect.any(String) as string });
    expect(lines).toEqual([JSON.stringify({ level: 'error', msg: 'request_failed', error: 'DrizzleQueryError' })]);
    for (const secret of ['reader@chosen8.example', 'select', 'params', 'fixture-token', 'fixture-password-1']) {
      expect(`${text}\n${lines.join('\n')}`).not.toContain(secret);
    }
  });

  it('does the same when the session cannot be read', async () => {
    const lines: string[] = [];
    const auth = {
      handler: async () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => {
          throw new TypeError(SECRET_TEXT);
        },
      },
    } as unknown as Auth;
    const app = createApp({ runtime: 'node', accounts: { auth, db: {} as Database, allowedOrigins: ['https://chosen8.example'], rateLimiter: NO_LIMITER, signUp: SIGN_UP }, log: (line) => lines.push(line) });
    const response = await app.request('/api/me');
    expect(response.status).toBe(500);
    expect(lines).toEqual([JSON.stringify({ level: 'error', msg: 'request_failed', error: 'TypeError' })]);
  });
});

describe('last seen cannot fail a request (T025)', () => {
  const at = new Date('2026-12-17T00:00:00.000Z');

  it('leaves no rejection unhandled, even when the failure cannot be logged (review of PR #35, finding 6)', async () => {
    const auth = {
      handler: async () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          headers: new Headers(),
          response: {
            session: { id: 'fixture-session', createdAt: at, updatedAt: new Date() },
            user: { id: 'fixture-user', email: 'reader@chosen8.example', emailVerified: false, createdAt: at, isAnonymous: true },
          },
        }),
      },
    } as unknown as Auth;
    const db = new Proxy({}, { get: () => () => { throw new RangeError('refused in a test'); } }) as unknown as Database;
    let asked = 0;
    const app = createApp({
      runtime: 'node',
      accounts: { auth, db, allowedOrigins: ['https://chosen8.example'], rateLimiter: NO_LIMITER, signUp: SIGN_UP },
      log: () => {
        asked += 1;
        throw new Error('the log is closed in a test');
      },
    });
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      const response = await app.request('/api/auth/get-session');
      expect(response.status).toBe(204);
      // Rejections are reported after the microtasks have run: wait two turns of the event loop.
      await new Promise((next) => setTimeout(next, 20));
      await new Promise((next) => setImmediate(next));
      expect(asked).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });

  it('logs the name of the error and goes on to the route', async () => {
    const lines: string[] = [];
    const auth = {
      handler: async () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          headers: new Headers(),
          response: {
            session: { id: 'fixture-session', createdAt: at, updatedAt: new Date() },
            user: { id: 'fixture-user', email: 'reader@chosen8.example', emailVerified: false, createdAt: at, isAnonymous: true },
          },
        }),
      },
    } as unknown as Auth;
    // A database handle on which every statement throws.
    const db = new Proxy({}, { get: () => () => { throw new RangeError('select "id" from "user" -- reader@chosen8.example'); } }) as unknown as Database;
    const app = createApp({ runtime: 'node', accounts: { auth, db, allowedOrigins: ['https://chosen8.example'], rateLimiter: NO_LIMITER, signUp: SIGN_UP }, log: (line) => lines.push(line) });
    const response = await app.request('/api/auth/get-session');
    expect(response.status).toBe(204);
    await new Promise((next) => setImmediate(next));
    expect(lines).toEqual([JSON.stringify({ level: 'warn', msg: 'last_seen_failed', error: 'RangeError' })]);
  });
});
