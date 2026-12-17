import type { Context } from 'hono';

/** The body of every error answer of the platform's routes (contracts/http-api.md). Codes are stable; messages may change. */
export interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

/** The errors this layer answers with. Routes add their own codes beside these. */
export const ERRORS = {
  UNAUTHENTICATED: { status: 401, message: 'Sign in to continue.' },
  ORIGIN_NOT_ALLOWED: { status: 403, message: 'This request did not come from an allowed origin.' },
  NOT_FOUND: { status: 404, message: 'Not found.' },
  INTERNAL: { status: 500, message: 'Something went wrong. Try again.' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** Answers with `{ code, message }` and the status that belongs to the code. */
export function errorResponse<Code extends ErrorCode>(c: Context, code: Code) {
  const body: ErrorBody = { code, message: ERRORS[code].message };
  return c.json(body, ERRORS[code].status as (typeof ERRORS)[Code]['status']);
}
