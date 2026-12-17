import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRoomDirectory, LEASE_TTL_MS, leaseKey, socketOrigin } from '../../src/match/directory.ts';

// T019 against a real Redis: the lease `room:{matchId}` held by one node at a time.

const redisUrl = process.env['REDIS_URL'];
const skip = !redisUrl && process.env['REQUIRE_DB_TESTS'] !== '1';

describe.skipIf(skip)('the room directory in Redis (T019)', () => {
  let redis: Redis;
  const matches: string[] = [];
  const fresh = (): string => {
    const id = `test-lease-${randomBytes(6).toString('hex')}`;
    matches.push(id);
    return id;
  };

  beforeAll(async () => {
    if (!redisUrl) throw new Error('REDIS_URL must be set in CI for the directory test');
    redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0 });
    await redis.connect();
  });

  afterAll(async () => {
    if (matches.length > 0) await redis.del(...matches.map(leaseKey));
    redis.disconnect();
  }, 30_000);

  it('gives a lease to one node at a time, for 15 s, renewed and released by its holder only', async () => {
    const a = createRoomDirectory({ redis, nodeId: 'a', webOrigin: 'https://web.fixture.example' });
    const b = createRoomDirectory({ redis, nodeId: 'b', webOrigin: 'https://web.fixture.example' });
    const match = fresh();

    expect(await a.holder(match)).toBeNull();
    expect(await a.acquire(match)).toEqual({ ok: true });
    expect(await a.acquire(match)).toEqual({ ok: true });
    expect(await b.acquire(match)).toEqual({ ok: false, holder: 'a' });
    expect(await b.holder(match)).toBe('a');
    const ttl = await redis.pttl(leaseKey(match));
    expect(ttl).toBeGreaterThan(LEASE_TTL_MS - 2000);
    expect(ttl).toBeLessThanOrEqual(15_000);

    expect(await b.renew(match)).toBe(false);
    await redis.pexpire(leaseKey(match), 1000);
    expect(await a.renew(match)).toBe(true);
    expect(await redis.pttl(leaseKey(match))).toBeGreaterThan(LEASE_TTL_MS - 2000);

    await b.release(match);
    expect(await a.holder(match)).toBe('a');
    await a.release(match);
    expect(await a.holder(match)).toBeNull();
    expect(await a.renew(match)).toBe(false);
    expect(await b.acquire(match)).toEqual({ ok: true });
    expect(await a.acquire(match)).toEqual({ ok: false, holder: 'b' });
  });

  it('lets another node take a lease that ran out', async () => {
    const a = createRoomDirectory({ redis, nodeId: 'a', webOrigin: 'http://127.0.0.1:3000' });
    const b = createRoomDirectory({ redis, nodeId: 'b', webOrigin: 'http://127.0.0.1:3000' });
    const match = fresh();
    await a.acquire(match);
    await redis.pexpire(leaseKey(match), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await b.acquire(match)).toEqual({ ok: true });
    expect(await a.renew(match)).toBe(false);
  });

  it('makes the socket address from the web origin', () => {
    const secure = createRoomDirectory({ redis, nodeId: 'a', webOrigin: 'https://web.fixture.example' });
    expect(secure.socketUrl('01MATCH', 'a')).toBe('wss://web.fixture.example/ws/m/a/01MATCH');
    const local = createRoomDirectory({ redis, nodeId: 'a', webOrigin: 'http://127.0.0.1:3000' });
    expect(local.socketUrl('01MATCH', 'b2')).toBe('ws://127.0.0.1:3000/ws/m/b2/01MATCH');
    expect(socketOrigin('https://web.fixture.example/')).toBe('wss://web.fixture.example');
    expect(() => socketOrigin('ftp://web.fixture.example')).toThrow();
  });
});
