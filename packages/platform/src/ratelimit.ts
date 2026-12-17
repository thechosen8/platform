// Rate limits of the accounts feature (spec FR-003, FR-008, FR-011; research.md R8, D4, D8).
//
// Each limit is a bucket of `limit` tokens per subject (an address, an account). A take spends one
// token, and a spent token comes back `windowMs` after it was taken. So no subject ever gets more
// than `limit` takes inside any window of that length, which is what the spec's "3 per hour" and
// "5 per minute" say. The buckets live in Redis, so every server process shares them and a
// restart does not reset a count; the authentication library's own limiter is off.
//
// This file imports nothing: the Redis client is handed in by the server.

/** One limit: at most `limit` takes per subject inside any `windowMs`. */
export interface RateLimit {
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
}

export type LimitName = 'guestCreation' | 'signIn' | 'verificationResend' | 'upgrade';

const MINUTE_MS = 60_000;

/** The spec's numbers. A deployment may change a number, never switch a limit off. */
export const DEFAULT_LIMITS: Readonly<Record<LimitName, RateLimit>> = {
  /** Guests per network address (FR-003). */
  guestCreation: { name: 'guest-creation', limit: 3, windowMs: 60 * MINUTE_MS },
  /** Sign-in attempts, per account and per address (FR-011). */
  signIn: { name: 'sign-in', limit: 5, windowMs: MINUTE_MS },
  /** Verification mails per account (FR-008). */
  verificationResend: { name: 'verification-resend', limit: 1, windowMs: MINUTE_MS },
  /** Upgrade attempts, per guest and per address, like sign-in (research.md D8). */
  upgrade: { name: 'upgrade', limit: 5, windowMs: MINUTE_MS },
};

export interface TakeResult {
  readonly allowed: boolean;
  /** Tokens left after this take; 0 when refused. */
  readonly remaining: number;
  /** When refused: how long until a token is back. 0 when allowed. */
  readonly retryAfterMs: number;
}

/**
 * Where the buckets are kept. `take` is atomic: of many takes at the same moment exactly as many
 * are allowed as there are tokens. A refused take spends nothing. `id` tells two takes at the
 * same millisecond apart.
 */
export interface BucketStore {
  take(key: string, limit: number, windowMs: number, now: number, id: string): Promise<TakeResult>;
}

/** The store could not answer. The limiter does not guess: the caller refuses the request. */
export class RateLimitUnavailableError extends Error {
  constructor() {
    // No cause and no detail: a Redis error can carry the connection address with its password.
    super('rate limit store unavailable');
    this.name = 'RateLimitUnavailableError';
  }
}

export interface RateLimiterOptions {
  readonly store: BucketStore;
  /** Other numbers for some limits. */
  readonly limits?: Partial<Record<LimitName, { readonly limit: number; readonly windowMs: number }>> | undefined;
  readonly now?: (() => number) | undefined;
}

export interface RateLimiter {
  readonly limits: Readonly<Record<LimitName, RateLimit>>;
  /** Spends one token of `subject`'s bucket for this limit. Rejects with `RateLimitUnavailableError` when the store fails. */
  take(limit: LimitName, subject: string): Promise<TakeResult>;
  /**
   * Spends one token in each bucket (for example per account and per address). Allowed only when
   * every bucket allows; the attempt counts in each of them either way.
   */
  takeAll(takes: ReadonlyArray<readonly [limit: LimitName, subject: string]>): Promise<TakeResult>;
}

const KEY_PREFIX = 'c8:rl';

function checkedLimit(base: RateLimit, override: { readonly limit: number; readonly windowMs: number } | undefined): RateLimit {
  const merged = { name: base.name, limit: override?.limit ?? base.limit, windowMs: override?.windowMs ?? base.windowMs };
  if (!Number.isSafeInteger(merged.limit) || merged.limit < 1) {
    throw new RangeError(`rate limit ${base.name}: limit must be a whole number of at least 1`);
  }
  if (!Number.isSafeInteger(merged.windowMs) || merged.windowMs < 1) {
    throw new RangeError(`rate limit ${base.name}: windowMs must be a whole number of at least 1`);
  }
  return merged;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const now = options.now ?? Date.now;
  const limits = Object.fromEntries(
    (Object.keys(DEFAULT_LIMITS) as LimitName[]).map((name) => [name, checkedLimit(DEFAULT_LIMITS[name], options.limits?.[name])]),
  ) as Record<LimitName, RateLimit>;

  const take = async (name: LimitName, subject: string): Promise<TakeResult> => {
    if (typeof subject !== 'string' || subject.length === 0) {
      throw new RangeError('rate limit: the subject must not be empty');
    }
    const limit = limits[name];
    // The subject is an address or names an account; only its hash is stored.
    const key = `${KEY_PREFIX}:${limit.name}:${await sha256Hex(subject)}`;
    try {
      return await options.store.take(key, limit.limit, limit.windowMs, now(), crypto.randomUUID());
    } catch {
      throw new RateLimitUnavailableError();
    }
  };

  return {
    limits,
    take,
    takeAll: async (takes) => {
      const results: TakeResult[] = [];
      for (const [name, subject] of takes) results.push(await take(name, subject));
      const allowed = results.every((result) => result.allowed);
      return {
        allowed,
        remaining: allowed ? Math.min(...results.map((result) => result.remaining)) : 0,
        retryAfterMs: Math.max(0, ...results.map((result) => result.retryAfterMs)),
      };
    },
  };
}

/** The one Redis command the store needs; an `ioredis` client has it. */
export interface RedisEvalClient {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

// KEYS[1] the bucket. ARGV: now (ms), window (ms), limit, id of this take.
// The bucket is a sorted set of the takes still inside the window, scored by their time.
const TAKE_SCRIPT = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local used = redis.call('ZCARD', KEYS[1])
if used < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[1], window)
  return {1, limit - used - 1, 0}
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, 0, tonumber(oldest[2]) + window - now}
`;

/** Buckets in Redis. One script call per take, so a take is atomic across server processes. */
export function createRedisBucketStore(client: RedisEvalClient): BucketStore {
  return {
    take: async (key, limit, windowMs, now, id) => {
      const answer = await client.eval(TAKE_SCRIPT, 1, key, String(now), String(windowMs), String(limit), id);
      if (!Array.isArray(answer) || answer.length !== 3 || !answer.every((part) => typeof part === 'number')) {
        throw new Error('rate limit: unexpected answer from the store');
      }
      const [allowed, remaining, retryAfterMs] = answer as [number, number, number];
      return { allowed: allowed === 1, remaining, retryAfterMs };
    },
  };
}
