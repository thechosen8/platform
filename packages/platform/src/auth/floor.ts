// Answers that must not be timed (spec FR-010): a request for a password reset is answered the
// same whether the address has an account or not, and the library does a little more for one
// that has (it writes the reset token). The answer is held back until a fixed time after the
// request arrived, so that difference cannot be measured. The mail itself is not waited for
// (./account-mail.ts).

/** The library's route that asks for a reset link, below its base path. */
export const RESET_REQUEST_PATH = '/request-password-reset';

/** No answer to a reset request leaves earlier than this after the request arrived. */
export const RESET_REQUEST_FLOOR_MS = 400;

/** No answer to a request for an email change leaves earlier than this after the request got to `requestEmailChange`. */
export const EMAIL_CHANGE_FLOOR_MS = 400;

/** Waits until `floorMs` have passed since `arrived` (a `Date.now()`). */
export async function heldUntil(arrived: number, floorMs: number): Promise<void> {
  const wait = floorMs - (Date.now() - arrived);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/** Wraps the library's request handler: an answer to a `POST` on one of `paths` is held back until `floorMs` have passed. */
export function withAnswerFloor(
  handler: (request: Request) => Promise<Response>,
  basePath: string,
  paths: readonly string[],
  floorMs: number,
): (request: Request) => Promise<Response> {
  const floored = new Set(paths.map((path) => `${basePath}${path}`));
  return async (request) => {
    if (request.method.toUpperCase() !== 'POST' || !floored.has(new URL(request.url).pathname.replace(/\/+$/, ''))) return handler(request);
    const arrived = Date.now();
    try {
      return await handler(request);
    } finally {
      await heldUntil(arrived, floorMs);
    }
  };
}
