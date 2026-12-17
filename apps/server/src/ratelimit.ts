import { hkdfSync } from 'node:crypto';
import { createRateLimiter, createRedisBucketStore, type RateLimiter, type RedisEvalClient } from '@chosen8/platform/ratelimit';

/** Names what the derived key is for; another use of the secret gets another label and so another key. */
const RATE_LIMIT_KEY_LABEL = 'chosen8 rate-limit bucket keys v1';

/**
 * The key under which the limiter hashes addresses and account names into its Redis keys,
 * derived from `AUTH_SECRET` (HKDF-SHA-256 with a fixed label). The secret itself is never
 * handed to the limiter, and the key says nothing about the secret.
 */
export function deriveRateLimitKey(authSecret: string): Uint8Array {
  if (authSecret.length === 0) throw new RangeError('rate limit: the secret must not be empty');
  return new Uint8Array(hkdfSync('sha256', authSecret, new Uint8Array(0), RATE_LIMIT_KEY_LABEL, 32));
}

/** The platform's limiter over this server's Redis. The routes that use it are T024, T037 and T043. */
export function createServerRateLimiter(redis: RedisEvalClient, authSecret: string): RateLimiter {
  return createRateLimiter({ store: createRedisBucketStore(redis), keySecret: deriveRateLimitKey(authSecret) });
}
