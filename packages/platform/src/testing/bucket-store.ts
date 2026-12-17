import assert from 'node:assert/strict';
import type { BucketStore } from '../ratelimit.ts';

/**
 * A bucket store in memory, for unit tests. It keeps the same contract as the Redis store, and
 * `bucketStoreContract` below is run against both to show it.
 */
export function createMemoryBucketStore(clock: () => number = Date.now): BucketStore & { readonly keys: () => string[] } {
  const spends = new Map<string, Array<{ at: number; id: string }>>();
  return {
    keys: () => [...spends.keys()],
    take: async (buckets, givenNow, id) => {
      const now = givenNow ?? clock();
      let retryAfterMs = 0;
      let remaining = Number.POSITIVE_INFINITY;
      const live = buckets.map((bucket) => (spends.get(bucket.key) ?? []).filter((spent) => spent.at > now - bucket.windowMs));
      buckets.forEach((bucket, index) => {
        const taken = live[index] ?? [];
        spends.set(bucket.key, taken);
        if (taken.length >= bucket.limit) retryAfterMs = Math.max(retryAfterMs, Math.min(...taken.map((spent) => spent.at)) + bucket.windowMs - now);
        else remaining = Math.min(remaining, bucket.limit - taken.length - 1);
      });
      if (retryAfterMs > 0) return { allowed: false, remaining: 0, retryAfterMs };
      for (const taken of live) taken.push({ at: now, id });
      return { allowed: true, remaining, retryAfterMs: 0 };
    },
    giveBack: async (keys, id) => {
      for (const key of keys) spends.set(key, (spends.get(key) ?? []).filter((spent) => spent.id !== id));
    },
  };
}

export interface BucketStoreCase {
  readonly name: string;
  /** `key` makes a key no other case or run uses. */
  run(store: BucketStore, key: (label: string) => string): Promise<void>;
}

const T0 = 1_800_000_000_000;

const one = (store: BucketStore, key: string, limit: number, windowMs: number, now: number, id: string) =>
  store.take([{ key, limit, windowMs }], now, id);

/** What every bucket store must do. Run against the memory store and against Redis. */
export const bucketStoreContract: readonly BucketStoreCase[] = [
  {
    name: 'allows `limit` takes and refuses the next, saying when to come back',
    run: async (store, key) => {
      const k = key('basic');
      assert.deepEqual(await one(store, k, 3, 60_000, T0, 'a'), { allowed: true, remaining: 2, retryAfterMs: 0 });
      assert.deepEqual(await one(store, k, 3, 60_000, T0 + 1000, 'b'), { allowed: true, remaining: 1, retryAfterMs: 0 });
      assert.deepEqual(await one(store, k, 3, 60_000, T0 + 2000, 'c'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      assert.deepEqual(await one(store, k, 3, 60_000, T0 + 3000, 'd'), { allowed: false, remaining: 0, retryAfterMs: 57_000 });
    },
  },
  {
    name: 'gives a token back one window after it was taken, not earlier',
    run: async (store, key) => {
      const k = key('return');
      await one(store, k, 2, 60_000, T0, 'a');
      await one(store, k, 2, 60_000, T0 + 30_000, 'b');
      assert.equal((await one(store, k, 2, 60_000, T0 + 59_999, 'c')).allowed, false);
      assert.deepEqual(await one(store, k, 2, 60_000, T0 + 60_000, 'd'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      assert.deepEqual(await one(store, k, 2, 60_000, T0 + 60_001, 'e'), { allowed: false, remaining: 0, retryAfterMs: 29_999 });
    },
  },
  {
    name: 'never allows more than `limit` inside any window',
    run: async (store, key) => {
      const k = key('window');
      const allowedAt: number[] = [];
      for (let step = 0; step < 240; step += 1) {
        const now = T0 + step * 5_000;
        if ((await one(store, k, 3, 60_000, now, `s${step}`)).allowed) allowedAt.push(now);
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
      await one(store, k, 1, 60_000, T0, 'a');
      for (let i = 1; i <= 5; i += 1) assert.equal((await one(store, k, 1, 60_000, T0 + i * 1000, `r${i}`)).allowed, false);
      assert.equal((await one(store, k, 1, 60_000, T0 + 60_000, 'b')).allowed, true);
    },
  },
  {
    name: 'keeps keys apart',
    run: async (store, key) => {
      await one(store, key('one'), 1, 60_000, T0, 'a');
      assert.equal((await one(store, key('one'), 1, 60_000, T0, 'b')).allowed, false);
      assert.equal((await one(store, key('two'), 1, 60_000, T0, 'c')).allowed, true);
    },
  },
  {
    name: 'allows exactly `limit` of many takes made at the same moment',
    run: async (store, key) => {
      const k = key('race');
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => one(store, k, 5, 60_000, T0, `p${i}`)));
      assert.equal(results.filter((result) => result.allowed).length, 5);
    },
  },
  {
    name: 'takes from several buckets only when every one of them has a token',
    run: async (store, key) => {
      const address = { key: key('address'), limit: 1, windowMs: 60_000 };
      const account = { key: key('account'), limit: 3, windowMs: 60_000 };
      assert.deepEqual(await store.take([account, address], T0, 'a'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      // The address has no token left: refused, and the account's bucket keeps its two.
      for (let i = 1; i <= 4; i += 1) {
        assert.deepEqual(await store.take([account, address], T0 + i * 1000, `r${i}`), { allowed: false, remaining: 0, retryAfterMs: 60_000 - i * 1000 });
      }
      assert.deepEqual(await store.take([account], T0 + 5000, 'b'), { allowed: true, remaining: 1, retryAfterMs: 0 });
      assert.deepEqual(await store.take([account], T0 + 5000, 'c'), { allowed: true, remaining: 0, retryAfterMs: 0 });
    },
  },
  {
    name: 'gives back what one take spent, in every bucket it names, and nothing else',
    run: async (store, key) => {
      const address = { key: key('back-address'), limit: 2, windowMs: 60_000 };
      const account = { key: key('back-account'), limit: 2, windowMs: 60_000 };
      await store.take([account, address], T0, 'a');
      await store.take([account, address], T0 + 1000, 'b');
      assert.equal((await store.take([account, address], T0 + 2000, 'c')).allowed, false);
      await store.giveBack([account.key, address.key], 'b');
      // Giving back twice, a refused take, or a take nobody made changes nothing.
      await store.giveBack([account.key, address.key], 'b');
      await store.giveBack([account.key, address.key], 'c');
      await store.giveBack([account.key, address.key], 'nobody');
      assert.deepEqual(await store.take([account, address], T0 + 3000, 'd'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      // The first take still counts: its token comes back a window after it was taken.
      assert.deepEqual(await store.take([account, address], T0 + 4000, 'e'), { allowed: false, remaining: 0, retryAfterMs: 56_000 });
    },
  },
  {
    name: 'when several buckets refuse, says the longest wait',
    run: async (store, key) => {
      const short = { key: key('short'), limit: 1, windowMs: 10_000 };
      const long = { key: key('long'), limit: 1, windowMs: 60_000 };
      await store.take([short, long], T0, 'a');
      assert.deepEqual(await store.take([short, long], T0 + 1000, 'b'), { allowed: false, remaining: 0, retryAfterMs: 59_000 });
    },
  },
  {
    name: 'uses its own clock when it is given no time',
    run: async (store, key) => {
      const bucket = { key: key('own-clock'), limit: 1, windowMs: 60_000 };
      assert.deepEqual(await store.take([bucket], null, 'a'), { allowed: true, remaining: 0, retryAfterMs: 0 });
      const refused = await store.take([bucket], null, 'b');
      assert.equal(refused.allowed, false);
      assert.ok(refused.retryAfterMs > 55_000 && refused.retryAfterMs <= 60_000, `retry after ${refused.retryAfterMs}`);
    },
  },
];
