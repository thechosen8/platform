import { RateLimitUnavailableError, type LimitName, type TakeResult } from '@chosen8/platform/ratelimit';
import type { Context } from 'hono';
import { errorResponse } from './errors.ts';
import type { AppEnv } from './middleware/session.ts';

/**
 * Takes from the limiter, or answers for it: `UNAVAILABLE` when it cannot count (research.md
 * D8: the request is refused, nothing changes), `RATE_LIMITED` with `Retry-After` in whole
 * seconds, at least 1, when a bucket is empty. The log line names the limit and nothing else.
 */
export async function takeOrRefuse<Take extends TakeResult>(
  c: Context<AppEnv>,
  log: (line: string) => void,
  limit: LimitName,
  take: () => Promise<Take>,
  message?: string,
): Promise<Take | Response> {
  let taken: Take;
  try {
    taken = await take();
  } catch (error) {
    if (!(error instanceof RateLimitUnavailableError)) throw error;
    log(JSON.stringify({ level: 'warn', msg: 'rate_limit_unavailable', limit }));
    return errorResponse(c, 'UNAVAILABLE');
  }
  if (taken.allowed) return taken;
  c.header('Retry-After', String(Math.max(1, Math.ceil(taken.retryAfterMs / 1000))));
  return errorResponse(c, 'RATE_LIMITED', message);
}
