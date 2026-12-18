import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createRateLimiter,
  createRedisBucketStore,
  DEFAULT_LIMITS,
  DEFAULT_STORE_TIMEOUT_MS,
  RateLimitUnavailableError,
  type BucketStore,
  type RedisEvalClient,
} from '../src/ratelimit.ts';
import { bucketStoreContract, createMemoryBucketStore } from '../src/testing/index.ts';

const T0 = 1_800_000_000_000;
/** A made-up key for the subject hashes; the server derives the real one from its secret. */
const KEY = new TextEncoder().encode('fixture-rate-limit-key-0123456789abcdef');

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
    // FR-011 as written: 5 a minute per account and per address. The bucket per account and
    // address is there so that the owner's answer (research.md D8) changes numbers only.
    expect(DEFAULT_LIMITS.signInAccount).toEqual({ name: 'sign-in-account', limit: 5, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.signInAccountFromAddress).toEqual({ name: 'sign-in-account-address', limit: 5, windowMs: 60_000 });
  });

  it('has the limits the review of PR #38 ruled: sign-ups, reset requests and the notice to a known address, by the hour', () => {
    expect(DEFAULT_LIMITS.signUp).toEqual({ name: 'sign-up', limit: 5, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.resetRequest).toEqual({ name: 'reset-request', limit: 5, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.resetRequestAccount).toEqual({ name: 'reset-request-account', limit: 3, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.signUpNotice).toEqual({ name: 'sign-up-notice', limit: 1, windowMs: 3_600_000 });
    // Wave 5 (T048): the handle availability question, per client address.
    expect(DEFAULT_LIMITS.handleAvailability).toEqual({ name: 'handle-availability', limit: 30, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.upgradeRefusedHourly).toEqual({ name: 'upgrade-refused-hourly', limit: 20, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.profileChange).toEqual({ name: 'profile-change', limit: 10, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.dataExport).toEqual({ name: 'data-export', limit: 10, windowMs: 3_600_000 });
    // 004 (contracts/realtime-protocol.md section 1): 10 rooms an hour; 10 code lookups a minute.
    expect(DEFAULT_LIMITS.roomCreation).toEqual({ name: 'room-creation', limit: 10, windowMs: 3_600_000 });
    expect(DEFAULT_LIMITS.codeLookup).toEqual({ name: 'code-lookup', limit: 10, windowMs: 60_000 });
    expect(DEFAULT_LIMITS.matchConnect).toEqual({ name: 'match-connect', limit: 30, windowMs: 60_000 });
    // No two limits share a bucket name.
    const names = Object.values(DEFAULT_LIMITS).map((limit) => limit.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('counts only failed attempts when the tokens of a successful one are given back (T037)', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => T0 });
    const buckets = [['signInAccount', 'user:a'], ['signIn', '203.0.113.7']] as const;
    // Twenty attempts that succeed leave the buckets full.
    for (let i = 0; i < 20; i += 1) {
      const attempt = await limiter.takeRefundable(buckets);
      expect(attempt.allowed).toBe(true);
      await attempt.giveBack();
      await attempt.giveBack();
    }
    // Five that fail use them up, and the sixth is refused, whatever it would have been.
    for (let i = 0; i < 5; i += 1) expect((await limiter.takeRefundable(buckets)).allowed).toBe(true);
    const sixth = await limiter.takeRefundable(buckets);
    expect(sixth).toMatchObject({ allowed: false, remaining: 0, retryAfterMs: 60_000 });
    // Giving back a refused take changes nothing.
    await sixth.giveBack();
    expect((await limiter.takeRefundable(buckets)).allowed).toBe(false);
  });

  it('counts attempts made at the same moment while they are undecided', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => T0 });
    const attempts = await Promise.all(Array.from({ length: 30 }, () => limiter.takeRefundable([['signInAccount', 'user:a']])));
    expect(attempts.filter((attempt) => attempt.allowed)).toHaveLength(5);
  });

  it('keeps a successful attempt when the tokens cannot be given back: giveBack never rejects', async () => {
    const store: BucketStore = { take: async () => ({ allowed: true, remaining: 4, retryAfterMs: 0 }), giveBack: () => Promise.reject(new Error('unreachable')) };
    const attempt = await createRateLimiter({ keySecret: KEY, store }).takeRefundable([['signIn', 'a']]);
    await expect(attempt.giveBack()).resolves.toBeUndefined();
    const silent: BucketStore = { take: async () => ({ allowed: true, remaining: 4, retryAfterMs: 0 }), giveBack: () => new Promise(() => {}) };
    const slow = await createRateLimiter({ keySecret: KEY, store: silent, timeoutMs: 30 }).takeRefundable([['signIn', 'a']]);
    await expect(slow.giveBack()).resolves.toBeUndefined();
  });

  it('refuses the 4th guest from one address within an hour and allows another address', async () => {
    let now = T0;
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => now });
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
      keySecret: KEY,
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
      expect(() => createRateLimiter({ keySecret: KEY, store, limits: { signIn: bad } }), JSON.stringify(bad)).toThrow(RangeError);
    }
  });

  it('keeps limits apart: the same subject under two limits has two buckets', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => T0 });
    expect((await limiter.take('verificationResend', 'user-1')).allowed).toBe(true);
    expect((await limiter.take('verificationResend', 'user-1')).allowed).toBe(false);
    expect((await limiter.take('signIn', 'user-1')).allowed).toBe(true);
  });

  it('never puts the subject itself into a key, and the key cannot be found by hashing guesses (finding 11)', async () => {
    const store = createMemoryBucketStore();
    const limiter = createRateLimiter({ keySecret: KEY, store, now: () => T0 });
    await limiter.take('signIn', 'Someone@chosen8.example');
    await limiter.take('guestCreation', '203.0.113.7');
    const keys = store.keys();
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^c8:rl:(sign-in|guest-creation):[0-9a-f]{64}$/);
      expect(key.toLowerCase()).not.toContain('someone');
      expect(key).not.toContain('203.0.113.7');
    }
    // A plain hash of the address, which anyone can compute, is not the key.
    const plain = createHash('sha256').update('203.0.113.7').digest('hex');
    expect(keys.join(' ')).not.toContain(plain);
    // The key is the HMAC of the subject under the secret it was given.
    expect(keys).toContain(`c8:rl:guest-creation:${createHmac('sha256', KEY).update('203.0.113.7').digest('hex')}`);

    const other = createMemoryBucketStore();
    await createRateLimiter({ keySecret: new TextEncoder().encode('another-fixture-key-0123456789abcdef'), store: other, now: () => T0 }).take('guestCreation', '203.0.113.7');
    expect(other.keys()[0]).not.toBe(keys.find((key) => key.includes('guest-creation')));
  });

  it('needs a key of at least 32 bytes', () => {
    const store = createMemoryBucketStore();
    expect(() => createRateLimiter({ keySecret: new Uint8Array(8), store })).toThrow(RangeError);
    expect(() => createRateLimiter({ store } as unknown as Parameters<typeof createRateLimiter>[0])).toThrow(RangeError);
  });

  it('refuses an empty subject instead of putting everyone into one bucket by accident', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore() });
    await expect(limiter.take('signIn', '')).rejects.toThrow(RangeError);
  });

  it('takeAll spends in no bucket unless every bucket allows (finding 12)', async () => {
    let now = T0;
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => now, limits: { signIn: { limit: 2, windowMs: 60_000 } } });
    // Two attempts on one account from one address use up both buckets.
    expect((await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:1']])).allowed).toBe(true);
    now += 1000;
    expect((await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:1']])).allowed).toBe(true);
    now += 1000;
    // A third on that account from another address is refused by the account's bucket ...
    const third = await limiter.takeAll([['signIn', 'account:a'], ['signIn', 'address:2']]);
    expect(third).toEqual({ allowed: false, remaining: 0, retryAfterMs: 58_000 });
    // ... and the other address has lost nothing by it.
    now += 1000;
    expect((await limiter.take('signIn', 'address:2')).remaining).toBe(1);
  });

  it('takeAll: a caller refused by address does not use up the account\'s tokens', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore(), now: () => T0, limits: { signIn: { limit: 5, windowMs: 60_000 }, guestCreation: { limit: 1, windowMs: 60_000 } } });
    expect((await limiter.takeAll([['guestCreation', '203.0.113.7'], ['signIn', 'account:a']])).allowed).toBe(true);
    for (let i = 0; i < 20; i += 1) expect((await limiter.takeAll([['guestCreation', '203.0.113.7'], ['signIn', 'account:a']])).allowed).toBe(false);
    expect((await limiter.take('signIn', 'account:a')).remaining).toBe(3);
  });

  it('takeAll refuses an empty list', async () => {
    const limiter = createRateLimiter({ keySecret: KEY, store: createMemoryBucketStore() });
    await expect(limiter.takeAll([])).rejects.toThrow(RangeError);
  });

  it('passes no time to the store unless it was given a clock, so the store\'s own clock counts (finding 10)', async () => {
    const seen: Array<number | null> = [];
    const store: BucketStore = { take: async (_buckets, now) => (seen.push(now), { allowed: true, remaining: 0, retryAfterMs: 0 }), giveBack: async () => {} };
    await createRateLimiter({ keySecret: KEY, store }).take('signIn', 'a');
    await createRateLimiter({ keySecret: KEY, store, now: () => T0 }).take('signIn', 'a');
    expect(seen).toEqual([null, T0]);
  });

  it('gives up on a store that does not answer in time, and refuses (finding 9)', async () => {
    const silent: BucketStore = { take: () => new Promise(() => {}), giveBack: () => new Promise(() => {}) };
    const limiter = createRateLimiter({ keySecret: KEY, store: silent, timeoutMs: 50 });
    const started = Date.now();
    await expect(limiter.take('signIn', 'a')).rejects.toBeInstanceOf(RateLimitUnavailableError);
    await expect(limiter.takeAll([['signIn', 'a'], ['signIn', 'b']])).rejects.toBeInstanceOf(RateLimitUnavailableError);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('waits one second for the store unless told otherwise, and refuses a timeout that makes no sense', () => {
    const store = createMemoryBucketStore();
    expect(DEFAULT_STORE_TIMEOUT_MS).toBe(1000);
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createRateLimiter({ keySecret: KEY, store, timeoutMs }), String(timeoutMs)).toThrow(RangeError);
    }
  });

  it('fails closed: when the store cannot answer, the take is an error and not an allowance', async () => {
    const broken: BucketStore = { take: () => Promise.reject(new Error('redis://:fixture-redis-password@cache:6379 unreachable')), giveBack: () => Promise.reject(new Error('unreachable')) };
    const limiter = createRateLimiter({ keySecret: KEY, store: broken });
    const attempt = limiter.take('signIn', 'a');
    await expect(attempt).rejects.toBeInstanceOf(RateLimitUnavailableError);
    await attempt.catch((err: unknown) => {
      expect(String(err)).not.toContain('fixture-redis-password');
      expect(String((err as Error).message)).toBe('rate limit store unavailable');
    });
  });
});

describe('createRedisBucketStore', () => {
  it('sends one script for all buckets, with the time when it is given one, and reads the three-number answer', async () => {
    const calls: unknown[][] = [];
    const client: RedisEvalClient = {
      eval: async (...args) => {
        calls.push(args);
        return [0, 0, 1234];
      },
    };
    const store = createRedisBucketStore(client);
    const answer = await store.take(
      [
        { key: 'c8:rl:x:abc', limit: 3, windowMs: 60_000 },
        { key: 'c8:rl:y:def', limit: 5, windowMs: 1000 },
      ],
      T0,
      'id-1',
    );
    expect(answer).toEqual({ allowed: false, remaining: 0, retryAfterMs: 1234 });
    expect(calls).toHaveLength(1);
    expect(typeof calls[0]?.[0]).toBe('string');
    expect(calls[0]?.slice(1)).toEqual([2, 'c8:rl:x:abc', 'c8:rl:y:def', String(T0), 'id-1', '60000', '3', '1000', '5']);
  });

  it('sends no time of its own, so the script uses the clock of Redis (finding 10)', async () => {
    const calls: unknown[][] = [];
    const store = createRedisBucketStore({ eval: async (...args) => (calls.push(args), [1, 0, 0]) });
    await store.take([{ key: 'k', limit: 1, windowMs: 1000 }], null, 'id');
    expect(calls[0]?.slice(1)).toEqual([1, 'k', '', 'id', '1000', '1']);
    expect(String(calls[0]?.[0])).toContain("redis.call('TIME')");
  });

  it('rejects an answer it does not understand instead of allowing', async () => {
    const store = createRedisBucketStore({ eval: async () => 'OK' });
    await expect(store.take([{ key: 'k', limit: 1, windowMs: 1000 }], T0, 'id')).rejects.toThrow();
  });
});
