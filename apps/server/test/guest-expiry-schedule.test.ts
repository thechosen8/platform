import type { Database } from '@chosen8/db/client';
import { createDeletionHooks } from '@chosen8/platform/privacy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleGuestExpiry, type GuestExpiryDeps, type GuestExpiryRun } from '../src/jobs/guest-expiry.ts';

// T064: when the guest expiry job runs in the server process. The run itself is
// test/privacy/guest-expiry.int.test.ts. No database: the run is a stand-in.

const deps = (logs: string[]): GuestExpiryDeps => ({ db: {} as Database, hooks: createDeletionHooks(), log: (line) => logs.push(line) });

describe('the guest expiry schedule (T064)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs first after a minute, then an hour after each run ends', async () => {
    const logs: string[] = [];
    let runs = 0;
    const schedule = scheduleGuestExpiry(deps(logs), {
      run: async () => {
        runs += 1;
        return { deleted: 0, failed: 0 };
      },
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(runs).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(2);
    await schedule.stop();
    await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000);
    expect(runs).toBe(2);
    // A run that removed nothing logs nothing.
    expect(logs).toEqual([]);
  });

  it('never starts a run while one is going, and stop waits for it', async () => {
    let active = 0;
    let most = 0;
    let finish: (() => void) | undefined;
    const schedule = scheduleGuestExpiry(deps([]), {
      firstRunDelayMs: 10,
      intervalMs: 10,
      run: () =>
        new Promise<GuestExpiryRun>((resolve) => {
          active += 1;
          most = Math.max(most, active);
          finish = () => {
            active -= 1;
            resolve({ deleted: 0, failed: 0 });
          };
        }),
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(active).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(most).toBe(1);
    let stopped = false;
    const stopping = schedule.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish?.();
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(active).toBe(0);
  });

  it('stop asks a run in progress to end after its current deletion (review of PR #50, finding 5)', async () => {
    let deletions = 0;
    let nextDeletion: (() => void) | undefined;
    const schedule = scheduleGuestExpiry(deps([]), {
      firstRunDelayMs: 10,
      // A run of many deletions, each waiting to be let through; it asks `shouldStop` before each.
      run: async (_deps, shouldStop) => {
        for (let index = 0; index < 1000; index += 1) {
          if (shouldStop()) break;
          await new Promise<void>((resolve) => {
            nextDeletion = resolve;
          });
          deletions += 1;
        }
        return { deleted: deletions, failed: 0 };
      },
    });
    await vi.advanceTimersByTimeAsync(10);
    nextDeletion?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(deletions).toBe(1);
    let stopped = false;
    const stopping = schedule.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    // The deletion in progress ends, and the run with it.
    nextDeletion?.();
    await stopping;
    expect(stopped).toBe(true);
    expect(deletions).toBe(2);
  });

  it('logs what a run removed, and a run that throws, by the error name only, and goes on', async () => {
    const logs: string[] = [];
    const results: Array<GuestExpiryRun | Error> = [{ deleted: 3, failed: 1 }, new Error('made-up database detail'), { deleted: 0, failed: 0 }];
    let runs = 0;
    const schedule = scheduleGuestExpiry(deps(logs), {
      firstRunDelayMs: 5,
      intervalMs: 5,
      run: async () => {
        const next = results[runs] ?? { deleted: 0, failed: 0 };
        runs += 1;
        if (next instanceof Error) throw next;
        return next;
      },
    });
    await vi.advanceTimersByTimeAsync(30);
    await schedule.stop();
    expect(runs).toBeGreaterThanOrEqual(3);
    expect(logs.slice(0, 2).map((line) => JSON.parse(line) as unknown)).toEqual([
      { level: 'info', msg: 'guest_expiry_done', deleted: 3, failed: 1 },
      { level: 'warn', msg: 'guest_expiry_run_failed', error: 'Error' },
    ]);
    expect(logs.join('\n')).not.toContain('made-up database detail');
  });

  it('does not keep the process alive', () => {
    const unref = vi.fn();
    const original = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, ms?: number) => {
      const timer = original(handler, ms);
      return Object.assign(timer, { unref });
    }) as unknown as typeof setTimeout);
    const schedule = scheduleGuestExpiry(deps([]), { run: async () => ({ deleted: 0, failed: 0 }) });
    expect(unref).toHaveBeenCalled();
    spy.mockRestore();
    void schedule.stop();
  });
});
