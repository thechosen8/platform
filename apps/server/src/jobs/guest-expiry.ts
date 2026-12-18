import type { Database } from '@chosen8/db/client';
import { deleteIdentity, DeletionHookError, findUnusedGuests, type DeletionHooks } from '@chosen8/platform/privacy';

// Guests unused for 90 days are deleted (spec FR-005; tasks T064), through the same tombstone as
// an account's own deletion (packages/platform/src/privacy/delete.ts): their match results stay,
// under a deleted player. A guest whose owner signed in to an existing account instead of
// upgrading is one of them once it has gone unused that long (research.md D1).
//
// The job runs in the server process (research.md, wave 7): the deletion's callbacks are there,
// and live play's would act on rooms that run in this process. Several server processes may run
// it at once: each deletion locks the guest's row and checks it again, so a guest is deleted once
// and one used in the meantime is left alone.

const HOUR_MS = 60 * 60 * 1000;

export interface GuestExpiryDeps {
  readonly db: Database;
  readonly hooks: DeletionHooks;
  readonly log: (line: string) => void;
}

export interface GuestExpiryRun {
  /** Guests deleted by this run. */
  readonly deleted: number;
  /** Guests whose deletion failed; they are tried again on the next run. */
  readonly failed: number;
}

/** Guests looked at per batch. */
export const GUEST_EXPIRY_BATCH = 100;
/** Batches per run at most, so one run ends; the next goes on where it stopped. */
export const GUEST_EXPIRY_MAX_BATCHES = 50;

function warn(log: (line: string) => void, line: Record<string, unknown>): void {
  try {
    log(JSON.stringify(line));
  } catch {
    // A log that cannot be written is not a reason to stop the job.
  }
}

/** Never asks the run to stop. */
const NEVER = (): boolean => false;

/**
 * Deletes every guest unused for 90 days, a batch at a time. A failed deletion is logged (the
 * error's name, or the callback's, never an id) and left for the next run; the run goes on.
 * `shouldStop` is asked before each deletion: once it answers true the run ends after the
 * deletion in progress, and the rest wait for the next run (review of PR #50, finding 5).
 */
export async function expireUnusedGuests(
  deps: GuestExpiryDeps,
  batchSize = GUEST_EXPIRY_BATCH,
  maxBatches = GUEST_EXPIRY_MAX_BATCHES,
  shouldStop: () => boolean = NEVER,
): Promise<GuestExpiryRun> {
  let deleted = 0;
  let failed = 0;
  const failedIds = new Set<string>();
  for (let batch = 0; batch < maxBatches; batch += 1) {
    if (shouldStop()) break;
    // Those that failed in this run are skipped by asking for more than the batch.
    const asked = batchSize + failedIds.size;
    const rows = await findUnusedGuests(deps.db, asked);
    const found = rows.filter((id) => !failedIds.has(id)).slice(0, batchSize);
    if (found.length === 0) break;
    for (const userId of found) {
      if (shouldStop()) return { deleted, failed };
      try {
        const outcome = await deleteIdentity({ db: deps.db, hooks: deps.hooks }, userId, 'guestExpired', 'unusedGuest');
        if (outcome.ok) deleted += 1;
      } catch (error) {
        failed += 1;
        failedIds.add(userId);
        warn(deps.log, {
          level: 'warn',
          msg: 'guest_expiry_failed',
          ...(error instanceof DeletionHookError ? { hook: error.hook } : { error: error instanceof Error ? error.name : 'unknown' }),
        });
      }
    }
    if (rows.length < asked) break;
  }
  return { deleted, failed };
}

export interface GuestExpirySchedule {
  /** Stops the schedule and waits for the deletion in progress, if any; the run ends after it. */
  stop(): Promise<void>;
}

export interface GuestExpiryScheduleOptions {
  /** Between the end of one run and the start of the next; an hour unless given. */
  readonly intervalMs?: number | undefined;
  /** Before the first run, so a start is not slowed by it; a minute unless given. */
  readonly firstRunDelayMs?: number | undefined;
  /**
   * The run itself; `expireUnusedGuests` unless given (for tests of the schedule). It is given
   * `shouldStop`, which answers true once `stop()` was called.
   */
  readonly run?: ((deps: GuestExpiryDeps, shouldStop: () => boolean) => Promise<GuestExpiryRun>) | undefined;
}

/**
 * Runs the job on a timer: first after `firstRunDelayMs`, then `intervalMs` after each run ends,
 * so two runs of one process never overlap. `stop()` ends a run in progress after its current
 * deletion, so a shutdown waits for one deletion, not for a whole run, and no callback runs after
 * it. A run that throws (the database away) is logged and
 * the schedule goes on. The timers do not keep the process alive.
 */
export function scheduleGuestExpiry(deps: GuestExpiryDeps, options: GuestExpiryScheduleOptions = {}): GuestExpirySchedule {
  const intervalMs = options.intervalMs ?? HOUR_MS;
  const run = options.run ?? ((given: GuestExpiryDeps, shouldStop: () => boolean) => expireUnusedGuests(given, GUEST_EXPIRY_BATCH, GUEST_EXPIRY_MAX_BATCHES, shouldStop));
  let stopped = false;
  const shouldStop = (): boolean => stopped;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  const next = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      running = (async () => {
        try {
          const result = await run(deps, shouldStop);
          if (result.deleted > 0 || result.failed > 0) warn(deps.log, { level: 'info', msg: 'guest_expiry_done', deleted: result.deleted, failed: result.failed });
        } catch (error) {
          warn(deps.log, { level: 'warn', msg: 'guest_expiry_run_failed', error: error instanceof Error ? error.name : 'unknown' });
        }
      })().finally(() => {
        running = undefined;
        next(intervalMs);
      });
    }, delayMs);
    timer.unref?.();
  };
  next(options.firstRunDelayMs ?? 60_000);

  return {
    async stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      await running;
    },
  };
}
