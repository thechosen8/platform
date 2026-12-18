import type { RequestEvent } from '@sveltejs/kit';
import { apiUrl, serverFetch, setCookieLines } from './api.ts';
import { logServerUnreachable } from './log.ts';

// One call to the server made for a form or a page, and what came back of it.
//
// The call carries what `lib/server/api.ts` says and nothing else of the player's request: this
// app's origin, the player's cookie, the client address. The body is JSON written here from the
// form's own fields. Every `Set-Cookie` line of the answer is kept for `hooks.server.ts`, which
// hands it to the browser exactly as the server wrote it.

export interface Answer {
  /** The HTTP status, or 0 when no answer came. */
  readonly status: number;
  /** The server's error code (contracts/http-api.md), `''` for a success, `UNREACHABLE` when no answer came. */
  readonly code: string;
  readonly body: Readonly<Record<string, unknown>>;
  /** The answer's `Set-Cookie` lines. */
  readonly setCookies: readonly string[];
}

/** How one call differs from the usual. */
export interface AskOptions {
  /** `name=value` of the session cookie to send instead of the request's. */
  readonly cookie?: string | undefined;
  /** False: the answer's `Set-Cookie` lines are not handed to the browser (they are in the answer only). */
  readonly keepCookies?: boolean | undefined;
}

type Asker = Pick<RequestEvent, 'request' | 'url' | 'getClientAddress' | 'locals'>;

async function send(event: Asker, path: string, init: RequestInit, options: AskOptions = {}): Promise<Answer> {
  let response: Response;
  try {
    response = await serverFetch(event, options.cookie)(`${apiUrl()}${path}`, init);
  } catch (error) {
    logServerUnreachable(error);
    return { status: 0, code: 'UNREACHABLE', body: {}, setCookies: [] };
  }
  const setCookies = setCookieLines(response);
  if (options.keepCookies !== false) event.locals.cookieLines.push(...setCookies);
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    // An answer without a JSON body.
  }
  const code = response.ok ? '' : typeof body['code'] === 'string' ? body['code'] : 'FAILED';
  return { status: response.status, code, body, setCookies };
}

/** `POST path` with a JSON body. */
export function post(event: Asker, path: string, body: Record<string, unknown> = {}, options: AskOptions = {}): Promise<Answer> {
  return send(event, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, options);
}

/** `PATCH path` with a JSON body. */
export function patch(event: Asker, path: string, body: Record<string, unknown> = {}): Promise<Answer> {
  return send(event, path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** `GET path`. */
export function get(event: Asker, path: string): Promise<Answer> {
  return send(event, path, { method: 'GET' });
}

/** A form field as text: a missing field, or a file, is the empty text. */
export function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** What a form says when the refusal is not about one of its fields. */
const GENERAL: Readonly<Record<string, string>> = {
  RATE_LIMITED: 'Too many attempts. Wait a minute, then try again.',
  UNAVAILABLE: 'That is not available right now. Try again in a moment.',
  UNREACHABLE: 'That is not available right now. Try again in a moment.',
  ALREADY_SIGNED_IN: 'You are signed in already.',
  UNAUTHENTICATED: 'Sign in first.',
};

/** The text for a refusal: the form's own text for the code when it has one, else the general one. */
export function refusalText(code: string, own: Readonly<Record<string, string>> = {}): string {
  if (Object.hasOwn(own, code)) return own[code] ?? '';
  if (Object.hasOwn(GENERAL, code)) return GENERAL[code] ?? '';
  return 'That did not work. Try again.';
}
