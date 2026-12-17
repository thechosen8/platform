import { isIP } from 'node:net';
import type { Database } from '@chosen8/db/client';
import {
  CLIENT_ADDRESS_HEADER,
  COOKIE_PREFIX,
  resolveSession,
  SESSION_REFRESH_SECONDS,
  type Auth,
  type LastSeenTracker,
  type SessionIdentity,
} from '@chosen8/platform/auth';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { errorResponse } from '../errors.ts';

/** What a route can read about the request once the middleware below has run. */
export interface AppEnv {
  Variables: {
    /** The session the request carries, or null. Never the token. */
    session: SessionIdentity | null;
    /** The player's address as the proxy reports it, or null when it reports none. */
    clientAddress: string | null;
  };
}

/** The eight 16-bit groups of an IPv6 address that `isIP` has accepted. */
function ipv6Groups(address: string): number[] {
  let text = address;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    // A dotted IPv4 tail counts as two groups.
    const [a = 0, b = 0, c = 0, d = 0] = tail.split('.').map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left = '', right] = text.split('::');
  const head = left === '' ? [] : left.split(':');
  const rest = right === undefined || right === '' ? [] : right.split(':');
  const zeros = right === undefined ? [] : Array<string>(8 - head.length - rest.length).fill('0');
  return [...head, ...zeros, ...rest].map((group) => Number.parseInt(group, 16));
}

/**
 * One address in the form the authentication library stores and compares
 * (`@better-auth/core` `dist/utils/ip.mjs`, `normalizeIP`), or null when it is not one address:
 * an IPv4 address as it is; an IPv4 address written inside IPv6 (`::ffff:203.0.113.7`) as that
 * IPv4 address; any other IPv6 address as its /64 network, eight groups of four lower-case hex
 * digits, because one customer line usually holds a whole /64 and could otherwise use a new
 * address for every request.
 */
export function normaliseAddress(value: string): string | null {
  const kind = isIP(value);
  if (kind === 4) return value;
  if (kind !== 6 || value.includes('%')) return null;
  const groups = ipv6Groups(value);
  if (groups.length !== 8 || groups.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff)) return null;
  const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  }
  return [g0, g1, g2, g3, 0, 0, 0, 0].map((group) => (group ?? 0).toString(16).padStart(4, '0')).join(':');
}

/**
 * The client's address, read here and nowhere else (research.md D4). The proxy in front of the
 * server replaces this header with the one address it saw, so a value that is not exactly one IP
 * address did not come from the proxy and counts as no address. The address is returned in the
 * library's form (see `normaliseAddress`), so a limit keyed by it and `session.ip_address` mean
 * the same thing; a test compares the two through the running server.
 */
export function clientAddress(headers: Headers): string | null {
  return normaliseAddress(headers.get(CLIENT_ADDRESS_HEADER)?.trim() ?? '');
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Lets a page on another allow-listed origin read answers and send a bearer token (research R10).
 * Credentials are not allowed, so the session cookie is never shared with another origin; an
 * origin outside the list gets no header at all.
 */
export function crossOriginAccess(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins);
  return cors({
    origin: (origin) => (allowed.has(origin) ? origin : null),
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowHeaders: ['Authorization', 'Content-Type'],
    exposeHeaders: ['set-auth-token'],
    credentials: false,
    maxAge: 600,
  });
}

/**
 * Refuses a request by where it came from (spec FR-016, FR-032):
 * - a mutating request must carry an `Origin` that is on the allow-list, compared as a string. One
 *   without the header is refused too: every browser sends it on such a request, and another
 *   client can.
 * - a request with an `Authorization` header and an `Origin` outside the list is refused, whatever
 *   its method: a token is for clients on allow-listed origins.
 */
export function originGuard(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins);
  return createMiddleware<AppEnv>(async (c, next) => {
    const origin = c.req.header('origin');
    const listed = origin !== undefined && allowed.has(origin);
    const mutating = !SAFE_METHODS.has(c.req.method.toUpperCase());
    const foreignToken = origin !== undefined && !listed && c.req.header('authorization') !== undefined;
    if ((mutating && !listed) || foreignToken) return errorResponse(c, 'ORIGIN_NOT_ALLOWED');
    return next();
  });
}

/**
 * No answer below the authentication routes may be kept by a cache: they carry sessions, say
 * whether a password was right, or answer for one person only (review of PR #38, finding 6). Put
 * first, so a refusal by the origin check, an error and the library's own answers are covered.
 */
export function noStore() {
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });
}

export interface SessionMiddlewareOptions {
  readonly auth: Auth;
  readonly db: Database;
  /** Paths under this prefix are the library's own routes; see below. */
  readonly libraryPathPrefix: string;
  /** Keeps `profiles.last_seen_at`, at most one write an hour per session (tasks T025). */
  readonly lastSeen: LastSeenTracker;
  readonly log: (line: string) => void;
}

/**
 * Starts the `last_seen_at` write and does not wait for it: a profile row that another
 * transaction holds locked must not hold up the answer (review of PR #35, finding 6).
 *
 * - It cannot leave a rejection unhandled: whatever the tracker throws or rejects with ends in
 *   `failed`, which logs the error's name and cannot throw itself.
 * - It runs outside any transaction: it is called by the session middleware, before the route,
 *   where no transaction is open, and the statement is bound to the connection pool at that
 *   moment (`@chosen8/db/client` picks the pool or the open transaction when the statement is
 *   built). A transaction the route opens afterwards does not take it in.
 */
function noteSeen(options: Pick<SessionMiddlewareOptions, 'lastSeen' | 'log'>, identity: SessionIdentity): void {
  const failed = (error: unknown): void => {
    try {
      options.log(JSON.stringify({ level: 'warn', msg: 'last_seen_failed', error: error instanceof Error ? error.name : 'unknown' }));
    } catch {
      // A log that cannot be written is not a reason to end the process.
    }
  };
  try {
    options.lastSeen.touch(identity.sessionId, identity.userId).catch(failed);
  } catch (error) {
    failed(error);
  }
}

/** Whether a `Set-Cookie` line sets one of the platform's session cookies (`__Secure-` in front over https). */
function isSessionCookieLine(line: string): boolean {
  return line.startsWith(`${COOKIE_PREFIX}.`) || line.startsWith(`__Secure-${COOKIE_PREFIX}.`);
}

/**
 * Finds the session of the request, from the cookie or from a signed bearer token, and puts what
 * routes may know about it in `c.var.session`.
 *
 * It runs before every `/api` route, the library's included: an account's session that has not
 * been refreshed for 30 days is ended here (research.md D6), so the library's own session route
 * cannot renew it. A session in use is refreshed once a day and its new cookie and token are
 * added to the answer. On the library's routes the refresh is left to the library, so an answer
 * that signs out is not followed by a fresh cookie.
 *
 * A request with a session also counts as the identity being seen: `profiles.last_seen_at` is
 * brought up to date, at most once an hour per session (tasks T025). The request does not wait
 * for that (`noteSeen` below).
 */
export function sessionMiddleware(options: SessionMiddlewareOptions) {
  return createMiddleware<AppEnv>(async (c, next) => {
    c.set('clientAddress', clientAddress(c.req.raw.headers));
    const libraryRoute = c.req.path.startsWith(options.libraryPathPrefix);
    const resolved = await resolveSession(options.auth, options.db, c.req.raw.headers, {
      refreshAfterMs: libraryRoute ? Number.POSITIVE_INFINITY : SESSION_REFRESH_SECONDS * 1000,
    });
    c.set('session', resolved.identity);
    if (resolved.identity !== null) noteSeen(options, resolved.identity);
    await next();
    // A route that started a session of its own (the guest upgrade replaces the guest's) has the
    // last word: the refreshed cookie of the session it replaced would otherwise follow its own
    // and overwrite it in the browser. Only the platform's own cookies count: a route that sets
    // some other cookie still gets the refreshed session.
    const routeStartedSession = c.res.headers.has('set-auth-token') || c.res.headers.getSetCookie().some(isSessionCookieLine);
    if (resolved.responseHeaders !== null && !routeStartedSession) {
      for (const cookie of resolved.responseHeaders.getSetCookie()) c.res.headers.append('set-cookie', cookie);
      const token = resolved.responseHeaders.get('set-auth-token');
      if (token !== null) c.res.headers.set('set-auth-token', token);
    }
  });
}

/** For routes that need a session of any kind: answers `401` without one. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('session') === null) return errorResponse(c, 'UNAUTHENTICATED');
  return next();
});
