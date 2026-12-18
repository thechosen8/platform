import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPendingStore, pendingKey } from '../../src/match/pending.ts';
import { createRoomDirectory } from '../../src/match/directory.ts';

// T038 against a real Redis: the hash `m:{matchId}:pending`, one entry per seat, its expiry, and
// what clears it. Also T048's lease of a test length (directory.ts). Values are made up.

const redisUrl = process.env['REDIS_URL'];
const skip = !redisUrl && process.env['REQUIRE_DB_TESTS'] !== '1';

describe.skipIf(skip)('pending submissions in Redis (T038)', () => {
  let redis: Redis;
  const keys: string[] = [];
  const fresh = (): string => {
    const id = `test-pending-${randomBytes(6).toString('hex')}`;
    keys.push(pendingKey(id), `room:${id}`);
    return id;
  };

  beforeAll(async () => {
    if (!redisUrl) throw new Error('REDIS_URL must be set in CI for the pending store test');
    redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0 });
    await redis.connect();
  });

  afterAll(async () => {
    if (keys.length > 0) await redis.del(...keys);
    redis.disconnect();
  }, 30_000);

  it('keeps one entry a seat, replaced by the next, until the deadline plus the grace', async () => {
    const store = createPendingStore({ redis });
    const matchId = fresh();
    const expiresAt = Date.now() + 60_000;
    await store.put(matchId, { seat: 1, step: 3, cmdId: 'c-1', action: { bid: 4 }, at: 10 }, expiresAt);
    await store.put(matchId, { seat: 0, step: 3, cmdId: 'c-2', action: { bid: 2 }, at: 20 }, expiresAt);
    await store.put(matchId, { seat: 1, step: 3, cmdId: 'c-3', action: { bid: 6 }, at: 30 }, expiresAt + 1000);
    const entries = (await store.list(matchId)).reveal();
    expect(entries).toEqual([
      { seat: 0, step: 3, cmdId: 'c-2', action: { bid: 2 }, at: 20 },
      { seat: 1, step: 3, cmdId: 'c-3', action: { bid: 6 }, at: 30 },
    ]);
    const ttl = await redis.pttl(pendingKey(matchId));
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(61_000);
    // What `list` gives cannot be sent by accident.
    const listed = await store.list(matchId);
    expect(() => JSON.stringify({ listed })).toThrow();
    expect(String(listed)).toBe('[server-only]');
  });

  it('a stored step removes the entries of decisions before it and keeps a later one; the end removes all', async () => {
    const store = createPendingStore({ redis });
    const matchId = fresh();
    const expiresAt = Date.now() + 60_000;
    await store.put(matchId, { seat: 0, step: 3, cmdId: 'old', action: null, at: 1 }, expiresAt);
    await store.put(matchId, { seat: 1, step: 4, cmdId: 'new', action: { bid: 1 }, at: 2 }, expiresAt);
    await redis.hset(pendingKey(matchId), '2', 'not json');
    await store.resolved(matchId, 4);
    expect((await store.list(matchId)).reveal().map((entry) => entry.cmdId)).toEqual(['new']);
    expect(await redis.hkeys(pendingKey(matchId))).toEqual(['1']);
    await store.drop(matchId);
    expect(await redis.exists(pendingKey(matchId))).toBe(0);
    expect((await store.list(matchId)).reveal()).toEqual([]);
  });

  it('a lease of a test length lives that long (T048)', async () => {
    const matchId = fresh();
    const directory = createRoomDirectory({ redis, nodeId: 'a', webOrigin: 'http://127.0.0.1:3000', leaseTtlMs: 2_000 });
    expect(directory.leaseTtlMs).toBe(2_000);
    expect(await directory.acquire(matchId)).toEqual({ ok: true });
    const ttl = await redis.pttl(`room:${matchId}`);
    expect(ttl).toBeGreaterThan(1_500);
    expect(ttl).toBeLessThanOrEqual(2_000);
  });
});

