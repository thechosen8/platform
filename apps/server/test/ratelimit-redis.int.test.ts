import { randomBytes } from 'node:crypto';
import { createRateLimiter, createRedisBucketStore, RateLimitUnavailableError } from '@chosen8/platform/ratelimit';
import { bucketStoreContract } from '@chosen8/platform/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
    await createRedisBucketStore(redis).take(key, 1, 60_000, Date.now(), 'a');
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('keeps no address or account name in a key', async () => {
    const limiter = createRateLimiter({ store: createRedisBucketStore(redis) });
    expect((await limiter.take('signIn', 'player@chosen8.example')).allowed).toBe(true);
    const keys = await redis.keys('c8:rl:sign-in:*');
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toMatch(/^c8:rl:sign-in:[0-9a-f]{64}$/);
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
    const limiter = createRateLimiter({ store: createRedisBucketStore(down) });
    await expect(limiter.take('signIn', '203.0.113.7')).rejects.toBeInstanceOf(RateLimitUnavailableError);
    down.disconnect();
  });
});
