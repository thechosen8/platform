import type { Context } from 'hono';

/** The body of every error answer of the platform's routes (contracts/http-api.md). Codes are stable; messages may change. */
export interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

/** The errors this layer answers with. Routes add their own codes beside these. */
export const ERRORS = {
  BAD_REQUEST: { status: 400, message: 'The request was not understood.' },
  UNAUTHENTICATED: { status: 401, message: 'Sign in to continue.' },
  FORBIDDEN: { status: 403, message: 'Not allowed.' },
  ORIGIN_NOT_ALLOWED: { status: 403, message: 'This request did not come from an allowed origin.' },
  NOT_FOUND: { status: 404, message: 'Not found.' },
  CONFLICT: { status: 409, message: 'That is not possible right now.' },
  UNPROCESSABLE: { status: 422, message: 'The request could not be processed.' },
  RATE_LIMITED: { status: 429, message: 'Too many attempts. Try again later.' },
  INTERNAL: { status: 500, message: 'Something went wrong. Try again.' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** Answers with `{ code, message }` and the status that belongs to the code. */
export function errorResponse<Code extends ErrorCode>(c: Context, code: Code) {
  const body: ErrorBody = { code, message: ERRORS[code].message };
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
