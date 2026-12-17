import type { Database } from '@chosen8/db/client';
import type { Auth } from '@chosen8/platform/auth';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { ROOM_HTTP_ERROR_CODES } from '@chosen8/protocol';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ERRORS, withErrorBody } from '../src/errors.ts';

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

describe('the clean-up after a password change cannot cost the answer (review of PR #38, round 2, finding 3)', () => {
  const at = new Date('2026-12-17T00:00:00.000Z');
  const NEW_COOKIE = 'chosen8.session_token=fixture-new.made-up; Path=/; HttpOnly';

  /** An app whose library answers every request 200 with a new cookie, and whose database fails the first `failures` deletes. */
  function appWhoseCleanUpFails(failures: number, lines: string[], log: (line: string) => void = (line) => void lines.push(line)) {
    const counted = { deletes: 0, givenBack: 0 };
    const auth = {
      handler: async () => Response.json({ token: null }, { status: 200, headers: { 'set-cookie': NEW_COOKIE } }),
      api: {
        getSession: async () => ({
          headers: new Headers(),
          response: {
            session: { id: 'fixture-session', createdAt: at, updatedAt: new Date() },
            user: { id: 'fixture-user', email: 'reader@chosen8.example', emailVerified: true, createdAt: at, isAnonymous: false },
          },
        }),
      },
    } as unknown as Auth;
    const db = new Proxy(
      {},
      {
        get: (_target, name) => () => {
          if (name !== 'delete') throw new RangeError('not this test\'s');
          counted.deletes += 1;
          if (counted.deletes <= failures) throw new RangeError('delete from "verification" -- reader@chosen8.example');
          return { where: () => ({ returning: async () => [] }) };
        },
      },
    ) as unknown as Database;
    const rateLimiter = {
      takeRefundable: async () => ({ allowed: true, remaining: 4, retryAfterMs: 0, giveBack: async () => void (counted.givenBack += 1) }),
    } as unknown as RateLimiter;
    const app = createApp({ runtime: 'node', accounts: { auth, db, allowedOrigins: ['https://chosen8.example'], rateLimiter, signUp: { termsVersion: 'draft-1', privacyVersion: 'draft-1', minAccountAge: 16 } }, log });
    const post = (path: string, body: unknown) =>
      app.request(path, { method: 'POST', headers: { origin: 'https://chosen8.example', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { post, counted };
  }
  const notEnded = (lines: string[]) => lines.filter((line) => line.includes('email_links_not_ended'));
  const CHANGE = { currentPassword: 'fixture-password-1', newPassword: 'fixture-password-2' };

  it.each([
    ['/api/auth/change-password', CHANGE],
    ['/api/auth/revoke-other-sessions', {}],
    ['/api/auth/revoke-sessions', {}],
  ] as const)('%s keeps the library\'s answer and its new cookie when the clean-up fails, logs it by name and tries once more', async (path, body) => {
    const lines: string[] = [];
    const { post, counted } = appWhoseCleanUpFails(1, lines);
    const response = await post(path, body);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([NEW_COOKIE]);
    expect(await response.json()).toEqual({ token: null });
    // The first try failed and was logged; the second went through.
    expect(notEnded(lines)).toEqual([JSON.stringify({ level: 'error', msg: 'email_links_not_ended', attempt: 1, error: 'RangeError' })]);
    expect(counted.deletes).toBe(2);
    expect(lines.join('\n')).not.toContain('reader@chosen8.example');
  });

  it('gives up after the second failure, with the answer and the cookie still the library\'s, and the limit token given back', async () => {
    const lines: string[] = [];
    const { post, counted } = appWhoseCleanUpFails(Number.POSITIVE_INFINITY, lines);
    const response = await post('/api/auth/change-password', CHANGE);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([NEW_COOKIE]);
    expect(notEnded(lines).map((line) => (JSON.parse(line) as { attempt: number }).attempt)).toEqual([1, 2]);
    expect(counted.deletes).toBe(2);
    expect(counted.givenBack).toBe(1);
  });

  it('keeps the answer even when the failure cannot be logged', async () => {
    const { post } = appWhoseCleanUpFails(Number.POSITIVE_INFINITY, [], () => {
      throw new Error('the log is closed in a test');
    });
    const response = await post('/api/auth/change-password', CHANGE);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([NEW_COOKIE]);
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
    const response = await appThatFails(lines).request('/api/auth/sign-out', {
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

describe('the room routes\' codes (004, contracts/realtime-protocol.md section 1)', () => {
  it('each has its status and text here', () => {
    const statuses = { ROOM_INVALID: 422, RATE_LIMITED: 429, ROOM_NOT_FOUND: 404, MATCH_NOT_FOUND: 404, SPECTATORS_OFF: 403, MATCH_OVER: 409, MATCH_RUNNING: 403 };
    for (const code of ROOM_HTTP_ERROR_CODES) {
      expect(ERRORS[code].status, code).toBe(statuses[code]);
      expect(ERRORS[code].message.length, code).toBeGreaterThan(0);
    }
  });
});
