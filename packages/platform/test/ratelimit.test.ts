import { describe, expect, it } from 'vitest';
import {
  createRateLimiter,
  createRedisBucketStore,
  DEFAULT_LIMITS,
  RateLimitUnavailableError,
  type BucketStore,
  type RedisEvalClient,
} from '../src/ratelimit.ts';
import { bucketStoreContract, createMemoryBucketStore } from '../src/testing/index.ts';

const T0 = 1_800_000_000_000;

describe('the memory bucket store keeps the store contract', () => {
  let run = 0;
  for (const scenario of bucketStoreContract) {
    it(scenario.name, async () => {
      run += 1;
      const prefix = `unit-${run}`;
      await scenario.run(createMemoryBucketStore(), (label) => `${prefix}:${label}`);
    });
  }
});

describe('createRateLimiter', () => {
  it('has the limits of the spec as defaults: 3 guests an hour, 5 sign-ins a minute, 1 resend a minute', () => {
    expect(DEFAULT_LIMITS.guestCreation).toEqual({ name: 'guest-creation', limit: 3, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.signIn).toEqual({ name: 'sign-in', limit: 5, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.verificationResend).toEqual({ name: 'verification-resend', limit: 1, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.upgrade).toEqual({ name: 'upgrade', limit: 5, windowMs: 60_000 });
  });

  it('refuses the 4th guest from one address within an hour and allows another address', async () => {
    let now = T0;
    const limiter = createRateLimiter({ store: createMemoryBucketStore(), now: () => now });
    for (let i = 0; i < 3; i += 1) {
      expect((await limiter.take('guestCreation', '203.0.113.7')).allowed).toBe(true);
      now += 60_000;
    }
    const fourth = await limiter.take('guestCreation', '203.0.113.7');
    expect(fourth).toEqual({ allowed: false, remaining: 0, retryAfterMs: 3_600_000 - 180_000 });
    expect((await limiter.take('guestCreation', '203.0.113.8')).allowed).toBe(true);
    now = T0 + 3_600_000;
    expect((await limiter.take('guestCreation', '203.0.113.7')).allowed).toBe(true);
  });

  it('takes its numbers from the configuration it is given', async () => {
    const limiter = createRateLimiter({
      store: createMemoryBucketStore(),
      now: () => T0,
      limits: { signIn: { limit: 2, windowMs: 10_000 } },
    });
    expect(limiter.limits.signIn).toEqual({ name: 'sign-in', limit: 2, windowMs: 10_000 });
    expect(limiter.limits.guestCreation).toEqual(DEFAULT_LIMITS.guestCreation);
    expect((await limiter.take('signIn', 'a')).allowed).toBe(true);
    expect((await limiter.take('signIn', 'a')).allowed).toBe(true);
    expect((await limiter.take('signIn', 'a')).allowed).toBe(false);
  });

  it('refuses a configuration that would switch a limit off or make no sense', () => {
    const store = createMemoryBucketStore();
    for (const bad of [{ limit: 0, windowMs: 1000 }, { limit: 1.5, windowMs: 1000 }, { limit: 1, windowMs: 0 }, { limit: Number.NaN, windowMs: 1000 }, { limit: 1, windowMs: Number.POSITIVE_INFINITY }]) {
      expect(() => createRateLimiter({ store, limits: { signIn: bad } }), JSON.stringify(bad)).toThrow(RangeError);
    }
  });

  it('keeps limits apart: the same subject under two limits has two buckets', async () => {
    const limiter = createRateLimiter({ store: createMemoryBucketStore(), now: () => T0 });
    expect((await limiter.take('verificationResend', 'user-1')).allowed).toBe(true);
    expect((await limiter.take('verificationResend', 'user-1')).allowed).toBe(false);
    expect((await limiter.take('signIn', 'user-1')).allowed).toBe(true);
  });

  it('never puts the subject itself into a key: an address or an email is stored as a hash', async () => {
    const store = createMemoryBucketStore();
    const limiter = createRateLimiter({ store, now: () => T0 });
    await limiter.take('signIn', 'Someone@chosen8.example');
    await limiter.take('guestCreation', '203.0.113.7');
    const keys = store.keys();
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^c8:rl:(sign-in|guest-creation):[0-9a-f]{64}$/);
      expect(key.toLowerCase()).not.toContain('someone');
      expect(key).not.toContain('203.0.113.7');
    }
  });

  it('refuses an empty subject instead of putting everyone into one bucket by accident', async () => {
    const limiter = createRateLimiter({ store: createMemoryBucketStore() });
    await expect(limiter.take('signIn', '')).rejects.toThrow(RangeError);
  });

  it('takeAll allows only when every bucket allows, counts the attempt in each, and waits for the slowest', async () => {
    let now = T0;
    const limiter = createRateLimiter({ store: createMemoryBucketStore(), now: () => now, limits: { signIn: { limit: 2, windowMs: 60_000 } } });
    // Two attempts on one account from one address, then a third from another address.
    expect((await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:1']])).allowed).toBe(true);
    now += 1000;
    expect((await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:1']])).allowed).toBe(true);
    now += 1000;
    const third = await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:2']]);
    expect(third).toEqual({ allowed: false, remaining: 0, retryAfterMs: 58_000 });
    // The refused attempt still used the other address's bucket.
    now += 1000;
    expect((await limiter.take('signIn', 'address:2')).remaining).toBe(0);
  });

  it('fails closed: when the store cannot answer, the take is an error and not an allowance', async () => {
    const broken: BucketStore = { take: () => Promise.reject(new Error('redis://:fixture-redis-password@cache:6379 unreachable')) };
    const limiter = createRateLimiter({ store: broken });
    const attempt = limiter.take('signIn', 'a');
    await expect(attempt).rejects.toBeInstanceOf(RateLimitUnavailableError);
    await attempt.catch((err: unknown) => {
      expect(String(err)).not.toContain('fixture-redis-password');
      expect(String((err as Error).message)).toBe('rate limit store unavailable');
    });
  });
});

describe('createRedisBucketStore', () => {
  it('sends one script with the key and the numbers, and reads its three-number answer', async () => {
    const calls: unknown[][] = [];
    const client: RedisEvalClient = {
      eval: async (...args) => {
        calls.push(args);
        return [0, 0, 1234];
      },
    };
    const store = createRedisBucketStore(client);
    expect(await store.take('c8:rl:x:abc', 3, 60_000, T0, 'id-1')).toEqual({ allowed: false, remaining: 0, retryAfterMs: 1234 });
    expect(calls).toHaveLength(1);
    expect(typeof calls[0]?.[0]).toBe('string');
    expect(calls[0]?.slice(1)).toEqual([1, 'c8:rl:x:abc', String(T0), '60000', '3', 'id-1']);
  });

  it('rejects an answer it does not understand instead of allowing', async () => {
    const store = createRedisBucketStore({ eval: async () => 'OK' });
    await expect(store.take('k', 1, 1000, T0, 'id')).rejects.toThrow();
  });
});
