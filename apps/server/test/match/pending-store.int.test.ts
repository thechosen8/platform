import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPendingStore, pendingKey } from '../../src/match/pending.ts';
import { createRoomDirectory } from '../../src/match/directory.ts';
import { createSessionBus } from '../../src/match/session-bus.ts';

// T038 against a real Redis: the hash `m:{matchId}:pending`, every entry in order, its expiry, and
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

  it('keeps every entry in the order accepted, revisions included, until the deadline plus the grace', async () => {
    const store = createPendingStore({ redis });
    const matchId = fresh();
    const expiresAt = Date.now() + 60_000;
    await store.put(matchId, { seat: 1, step: 3, cmdId: 'c-1', action: { bid: 4 }, at: 30 }, expiresAt);
    await store.put(matchId, { seat: 0, step: 3, cmdId: 'c-2', action: { bid: 2 }, at: 20 }, expiresAt);
    await store.put(matchId, { seat: 1, step: 3, cmdId: 'c-3', action: { bid: 6 }, at: 10 }, expiresAt + 1000);
    // In the order the room accepted them, whatever their times say.
    const entries = (await store.list(matchId)).reveal();
    expect(entries).toEqual([
      { seat: 1, step: 3, cmdId: 'c-1', action: { bid: 4 }, at: 30 },
      { seat: 0, step: 3, cmdId: 'c-2', action: { bid: 2 }, at: 20 },
      { seat: 1, step: 3, cmdId: 'c-3', action: { bid: 6 }, at: 10 },
    ]);
    expect((await redis.hkeys(pendingKey(matchId))).sort()).toEqual(['#seq', '0:2', '1:1', '1:3']);
    const ttl = await redis.pttl(pendingKey(matchId));
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(61_000);
    // A rebuilt room moves the expiry to its new deadline.
    await store.extend(matchId, Date.now() + 600_000);
    expect(await redis.pttl(pendingKey(matchId))).toBeGreaterThan(599_000);
    // A key that is gone stays gone.
    const empty = fresh();
    await store.extend(empty, Date.now() + 600_000);
    expect(await redis.exists(pendingKey(empty))).toBe(0);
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
    await redis.hset(pendingKey(matchId), '2:9', 'not json');
    await store.resolved(matchId, 4);
    expect((await store.list(matchId)).reveal().map((entry) => entry.cmdId)).toEqual(['new']);
    expect((await redis.hkeys(pendingKey(matchId))).sort()).toEqual(['#seq', '1:2']);
    // The count goes on after a clean-up.
    await store.put(matchId, { seat: 0, step: 4, cmdId: 'next', action: { bid: 2 }, at: 3 }, expiresAt);
    expect((await store.list(matchId)).reveal().map((entry) => entry.cmdId)).toEqual(['new', 'next']);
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
  it('a subscriber that Redis drops connects again and makes the node read its sockets\' sessions again (T048)', async () => {
    const subscriber = new Redis(redisUrl!, { lazyConnect: true, maxRetriesPerRequest: null });
    subscriber.on('error', () => {});
    try {
      await subscriber.connect();
      const id = Number(await subscriber.client('ID'));
      let rechecks = 0;
      const bus = createSessionBus({
        nodeId: 'a',
        publisher: redis,
        subscriber,
        ended: () => {},
        recheck: () => {
          rechecks += 1;
        },
        log: () => {},
      });
      await bus.start();
      await redis.client('KILL', 'ID', String(id));
      const deadline = Date.now() + 10_000;
      while (rechecks === 0) {
        if (Date.now() > deadline) throw new Error('the subscriber did not connect again');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(rechecks).toBeGreaterThanOrEqual(1);
    } finally {
      subscriber.disconnect();
    }
  });
});

