import { createHash, randomBytes } from 'node:crypto';
import { createRedisBucketStore, RateLimitUnavailableError } from '@chosen8/platform/ratelimit';
import { bucketStoreContract } from '@chosen8/platform/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerRateLimiter } from '../src/ratelimit.ts';

const SECRET = 'fixture-auth-secret-0123456789-abcdef';

// T015 against a real Redis: the script of the Redis bucket store keeps the same contract as the
// memory store the unit tests use (packages/platform/test/ratelimit.test.ts).

const redisUrl = process.env['REDIS_URL'];
const skip = !redisUrl && process.env['REQUIRE_DB_TESTS'] !== '1';

describe.skipIf(skip)('rate-limit buckets in Redis (T015)', () => {
  const prefix = `c8:test:rl:${randomBytes(4).toString('hex')}`;
  let redis: Redis;

  beforeAll(async () => {
    if (!redisUrl) throw new Error('REDIS_URL must be set in CI for the rate-limit test');
    redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0 });
    await redis.connect();
  });

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    redis.disconnect();
  });

  for (const scenario of bucketStoreContract) {
    it(scenario.name, async () => {
      await scenario.run(createRedisBucketStore(redis), (label) => `${prefix}:${scenario.name.length}:${label}`);
    });
  }

  it('lets a bucket go from Redis once its window has passed', async () => {
    const key = `${prefix}:expiry`;
    await createRedisBucketStore(redis).take([{ key, limit: 1, windowMs: 60_000 }], null, 'a');
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('counts by the clock of Redis, so a server whose clock is 61 s ahead empties no bucket (finding 10)', async () => {
    const key = `${prefix}:clock`;
    const store = createRedisBucketStore(redis);
    const [seconds] = await redis.time();
    expect((await store.take([{ key, limit: 1, windowMs: 60_000 }], null, 'a')).allowed).toBe(true);
    const [[, score]] = (await redis.zrange(key, 0, -1, 'WITHSCORES')).reduce<string[][]>((pairs, value, index, all) => (index % 2 === 0 ? [...pairs, [value, all[index + 1] ?? '']] : pairs), []) as [[string, string]];
    expect(Math.abs(Number(score) - Number(seconds) * 1000)).toBeLessThan(5000);

    // The limiter of a running server passes no time at all, whatever its own clock says.
    const realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try {
      const limiter = createServerRateLimiter(redis, SECRET);
      const subject = `clock-${prefix}`;
      expect((await limiter.take('verificationResend', subject)).allowed).toBe(true);
      expect((await limiter.take('verificationResend', subject)).allowed).toBe(false);
    } finally {
      Date.now = realNow;
    }
    const limiter = createServerRateLimiter(redis, SECRET);
    const refused = await limiter.take('verificationResend', `clock-${prefix}`);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBeGreaterThan(50_000);
    await redis.del(...(await redis.keys('c8:rl:verification-resend:*')));
  });

  it('a caller refused by address spends none of the account\'s tokens (finding 12)', async () => {
    const limiter = createServerRateLimiter(redis, SECRET);
    const address = `address-${prefix}`;
    const account = `account-${prefix}`;
    // Empty the address's sign-in bucket (5 a minute).
    for (let i = 0; i < 5; i += 1) expect((await limiter.take('signIn', address)).allowed).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      expect((await limiter.takeAll([['signIn', account], ['signIn', address]])).allowed).toBe(false);
    }
    // The account's bucket still has all five.
    expect((await limiter.take('signIn', account)).remaining).toBe(4);
    await redis.del(...(await redis.keys('c8:rl:sign-in:*')));
  });

  it('keeps no address or account name in a key, and no plain hash of one (finding 11)', async () => {
    const limiter = createServerRateLimiter(redis, SECRET);
    expect((await limiter.take('signIn', 'player@chosen8.example')).allowed).toBe(true);
    const keys = await redis.keys('c8:rl:sign-in:*');
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toMatch(/^c8:rl:sign-in:[0-9a-f]{64}$/);
    expect(keys.join(' ')).not.toContain(createHash('sha256').update('player@chosen8.example').digest('hex'));
    await redis.del(...keys);
  });

  it('refuses, and does not allow, when Redis cannot be reached', async () => {
    const down = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      connectTimeout: 500,
      retryStrategy: () => null,
    });
    down.on('error', () => {});
    const limiter = createServerRateLimiter(down, SECRET);
    await expect(limiter.take('signIn', '203.0.113.7')).rejects.toBeInstanceOf(RateLimitUnavailableError);
    down.disconnect();
  });

  it('refuses within about a second on a client with default settings while Redis is down (finding 9)', async () => {
    // A default client queues commands and keeps retrying the connection; the take must not wait for it.
    const down = new Redis('redis://127.0.0.1:1');
    down.on('error', () => {});
    try {
      const limiter = createServerRateLimiter(down, SECRET);
      const started = Date.now();
      await expect(limiter.take('signIn', '203.0.113.7')).rejects.toBeInstanceOf(RateLimitUnavailableError);
      await expect(limiter.takeAll([['signIn', 'a'], ['signIn', 'b']])).rejects.toBeInstanceOf(RateLimitUnavailableError);
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      down.disconnect();
    }
  }, 15_000);
});
