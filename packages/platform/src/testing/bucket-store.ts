import assert from 'node:assert/strict';
import type { BucketStore } from '../ratelimit.ts';

/**
 * A bucket store in memory, for unit tests. It keeps the same contract as the Redis store, and
 * `bucketStoreContract` below is run against both to show it.
 */
export function createMemoryBucketStore(): BucketStore & { readonly keys: () => string[] } {
  const spends = new Map<string, number[]>();
  return {
    keys: () => [...spends.keys()],
    take: async (key, limit, windowMs, now) => {
      const live = (spends.get(key) ?? []).filter((at) => at > now - windowMs);
      if (live.length < limit) {
        live.push(now);
        spends.set(key, live);
        return { allowed: true, remaining: limit - live.length, retryAfterMs: 0 };
      }
      spends.set(key, live);
      return { allowed: false, remaining: 0, retryAfterMs: Math.min(...live) + windowMs - now };
    },
  };
}

export interface BucketStoreCase {
  readonly name: string;
  /** `key` makes a key no other case or run uses. */
  run(store: BucketStore, key: (label: string) => string): Promise<void>;
}

const T0 = 1_800_000_000_000;

/** What every bucket store must do. Run against the memory store and against Redis. */
export const bucketStoreContract: readonly BucketStoreCase[] = [
  {
    name: 'allows `limit` takes and refuses the next, saying when to come back',
    run: async (store, key) => {
      const k = key('basic');
      assert.deepEqual(await store.take(k, 3, 60_000, T0, 'a'), { allowed: true, remaining: 2, retryAfterMs: 0 });
      assert.deepEqual(await store.take(k, 3, 60_000, T0 + 1000, 'b'), { allowed: true, remaining: 1, retryAfterMs: 0 });
      assert.deepEqual(await store.take(k, 3, 60_000, T0 + 2000, 'c'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      assert.deepEqual(await store.take(k, 3, 60_000, T0 + 3000, 'd'), { allowed: false, remaining: 0, retryAfterMs: 57_000 });
    },
  },
  {
    name: 'gives a token back one window after it was taken, not earlier',
    run: async (store, key) => {
      const k = key('return');
      await store.take(k, 2, 60_000, T0, 'a');
      await store.take(k, 2, 60_000, T0 + 30_000, 'b');
      assert.equal((await store.take(k, 2, 60_000, T0 + 59_999, 'c')).allowed, false);
      assert.deepEqual(await store.take(k, 2, 60_000, T0 + 60_000, 'd'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      assert.deepEqual(await store.take(k, 2, 60_000, T0 + 60_001, 'e'), { allowed: false, remaining: 0, retryAfterMs: 29_999 });
    },
  },
  {
    name: 'never allows more than `limit` inside any window',
    run: async (store, key) => {
      const k = key('window');
      const allowedAt: number[] = [];
      for (let step = 0; step < 240; step += 1) {
        const now = T0 + step * 5_000;
        if ((await store.take(k, 3, 60_000, now, `s${step}`)).allowed) allowedAt.push(now);
      }
      assert.ok(allowedAt.length >= 9, 'takes are allowed again as tokens return');
      for (const start of allowedAt) {
        const inWindow = allowedAt.filter((at) => at >= start && at < start + 60_000).length;
        assert.ok(inWindow <= 3, `${inWindow} takes within one window`);
      }
    },
  },
  {
    name: 'does not count a refused take against the bucket',
    run: async (store, key) => {
      const k = key('refused');
      await store.take(k, 1, 60_000, T0, 'a');
      for (let i = 1; i <= 5; i += 1) assert.equal((await store.take(k, 1, 60_000, T0 + i * 1000, `r${i}`)).allowed, false);
      assert.equal((await store.take(k, 1, 60_000, T0 + 60_000, 'b')).allowed, true);
    },
  },
  {
    name: 'keeps keys apart',
    run: async (store, key) => {
      await store.take(key('one'), 1, 60_000, T0, 'a');
      assert.equal((await store.take(key('one'), 1, 60_000, T0, 'b')).allowed, false);
      assert.equal((await store.take(key('two'), 1, 60_000, T0, 'c')).allowed, true);
    },
  },
  {
    name: 'allows exactly `limit` of many takes made at the same moment',
    run: async (store, key) => {
      const k = key('race');
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => store.take(k, 5, 60_000, T0, `p${i}`)));
      assert.equal(results.filter((result) => result.allowed).length, 5);
    },
  },
];
