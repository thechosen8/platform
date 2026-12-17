import type { Context } from 'hono';

/** The body of every error answer of the platform's routes (contracts/http-api.md). Codes are stable; messages may change. */
export interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

/** The errors this layer answers with. Routes add their own codes beside these. */
export const ERRORS = {
  BAD_REQUEST: { status: 400, message: 'The request was not understood.' },
  /** The proxy named no client address, so a limit by address cannot be kept (tasks T024). */
  CLIENT_ADDRESS_MISSING: { status: 400, message: 'This request cannot be accepted. Try again later.' },
  UNAUTHENTICATED: { status: 401, message: 'Sign in to continue.' },
  FORBIDDEN: { status: 403, message: 'Not allowed.' },
  ORIGIN_NOT_ALLOWED: { status: 403, message: 'This request did not come from an allowed origin.' },
  NOT_FOUND: { status: 404, message: 'Not found.' },
  CONFLICT: { status: 409, message: 'That is not possible right now.' },
  /** A verification link that is unknown, used, replaced by a newer one or older than its 24 hours. One answer for all of them. */
  INVALID_TOKEN: { status: 400, message: 'This link does not work any more. Ask for a new one.' },
  /** An address that is not one, or that nobody may have (a placeholder). The library's own code for a malformed one. */
  INVALID_EMAIL: { status: 400, message: 'Use another email address.' },
  /** An email change to the address the account already has. */
  EMAIL_UNCHANGED: { status: 400, message: 'That is the address your account already has.' },
  /** A wrong current password where one is asked for again (an email change). The library's own code on a password change. */
  INVALID_PASSWORD: { status: 400, message: 'That is not your current password.' },
  /** A new verification link asked for by an account whose address is confirmed. */
  EMAIL_ALREADY_VERIFIED: { status: 400, message: 'Your email address is already confirmed.' },
  /** What a guest is told where an account is needed: the guest upgrades instead (research.md D1). */
  GUEST_USE_UPGRADE: { status: 403, message: 'You are playing as a guest. Create your account from the guest session to keep your progress.' },
  /** A request about the account's address from an account that has none (a provider account without one). */
  EMAIL_MISSING: { status: 409, message: 'This account has no email address.' },
  /** The library's own code for a guest sign-in from a request that has a session. */
  ALREADY_SIGNED_IN: { status: 409, message: 'This browser already has a session.' },
  UNPROCESSABLE: { status: 422, message: 'The request could not be processed.' },
  RATE_LIMITED: { status: 429, message: 'Too many attempts. Try again later.' },
  INTERNAL: { status: 500, message: 'Something went wrong. Try again.' },
  /** A limit could not be counted (the store is down), so the request is refused (research.md D8). */
  UNAVAILABLE: { status: 503, message: 'This is not available right now. Try again in a moment.' },

  // The room routes (004, contracts/realtime-protocol.md section 1).
  /** A room request the game refuses; `detail.field` names the field. */
  ROOM_INVALID: { status: 422, message: 'The room cannot be made with these settings.' },
  /** One answer for a code that is unknown, malformed or of a room that has closed. */
  ROOM_NOT_FOUND: { status: 404, message: 'There is no open room with that code.' },
  MATCH_NOT_FOUND: { status: 404, message: 'There is no such match.' },
  SPECTATORS_OFF: { status: 403, message: 'This match is not open to spectators.' },
  /** The match has ended: there is nothing to connect to. */
  MATCH_OVER: { status: 409, message: 'This match has ended.' },
  MATCH_RUNNING: { status: 403, message: 'The match is still running.' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** Answers with `{ code, message }` and the status that belongs to the code. `message` replaces the code's usual text. */
export function errorResponse<Code extends ErrorCode>(c: Context, code: Code, message?: string) {
  const body: ErrorBody = { code, message: message ?? ERRORS[code].message };
  return c.json(body, ERRORS[code].status as (typeof ERRORS)[Code]['status']);
}

/**
 * `errorResponse` with a `detail`: what the refusal says beyond its code (the room routes' `ROOM_INVALID`
 * names the failing field). A separate function, so the routes without a detail keep their body type.
 */
export function errorResponseWithDetail<Code extends ErrorCode, Detail>(c: Context, code: Code, detail: Detail, message?: string) {
  const body: ErrorBody & { detail: Detail } = { code, message: message ?? ERRORS[code].message, detail };
  return c.json(body, ERRORS[code].status as (typeof ERRORS)[Code]['status']);
}

/** The code an error answer gets when whoever made it gave none: by its status. */
const CODE_BY_STATUS: Readonly<Record<number, ErrorCode>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
};

/**
 * Gives an error answer of the authentication library the shared body. The library answers most
 * errors with `{ code, message }` already, and those pass unchanged; but some have a message
 * only, and a closed or unknown route and an internal error have no JSON body at all. Those get a
 * `code` by their status, and a message when there was none. Headers (cookies among them) are kept.
 */
export async function withErrorBody(response: Response): Promise<Response> {
  if (response.status < 400) return response;
  let given: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await response.clone().text());
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) given = parsed as Record<string, unknown>;
  } catch {
    // No body, or one that is not JSON.
  }
  if (typeof given['code'] === 'string' && given['code'].length > 0 && typeof given['message'] === 'string') return response;
  const code: string =
    typeof given['code'] === 'string' && given['code'].length > 0 ? given['code'] : (CODE_BY_STATUS[response.status] ?? (response.status >= 500 ? 'INTERNAL' : `HTTP_${response.status}`));
  const fallback = code in ERRORS ? ERRORS[code as ErrorCode].message : 'The request failed.';
  const message = typeof given['message'] === 'string' && given['message'].length > 0 ? given['message'] : fallback;
  const headers = new Headers(response.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const body: ErrorBody = { code, message };
  return new Response(JSON.stringify({ ...given, ...body }), { status: response.status, headers });
}
