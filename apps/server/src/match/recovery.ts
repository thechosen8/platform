// Boot recovery (specs/004-live-play/tasks.md T047; research R4; FR-021 to FR-023), run by start.ts
// before the server listens.
//
// Every match that is waiting, counting down or running is looked at, oldest first. One whose lease
// is free, or already this node's (a process restarted with the same `NODE_ID` after a crash), is
// taken up through the manager's `obtain`, the path a failed room takes (manager.ts):
//
// - a waiting room is made again from its rows: seats, bots, settings (its clock preset from
//   `matches.clock_preset`), removed players and code;
// - a started match is rebuilt with `resumeHost` from its newest snapshot, the later steps and every
//   leave. The open decision starts again with its full time and never less than `resumeMinMs`
//   (15 s); a match that had not resolved its first step counts down again. The pending submissions
//   are fed again as `submit` inputs (room.ts, T038). A match whose stored steps ended it but whose
//   end was not stored is finished or aborted here, by the `finish` or `abort` that `resumeHost`
//   returns, stored once. A delayed spectator's feed starts from the match as it stood `delay` steps
//   back and is never ahead (ruling on PR #46).
//
// A match whose lease another node holds is left to it: two nodes never run one room (FR-023). One
// that cannot be taken up now (storage, Redis, a game this server does not have) is logged and left;
// the next `connect` to it tries again.

import type { ObtainResult } from './manager.ts';

export interface RecoveryDeps {
  /** The open matches, oldest first (`RoomQueries.openMatchIds`). */
  openMatchIds(): Promise<string[]>;
  /** The node holding a match's lease, or null (`RoomDirectory.holder`). */
  holder(matchId: string): Promise<string | null>;
  /** This node's `NODE_ID`. */
  readonly nodeId: string;
  /** Takes a match up from storage (`RoomManager.obtain`). */
  obtain(matchId: string): Promise<ObtainResult>;
  log(line: string): void;
}

export interface RecoveryReport {
  /** Rooms this node holds now. */
  readonly taken: number;
  /** Matches another node holds. */
  readonly elsewhere: number;
  /** Matches that could not be taken up now. */
  readonly failed: number;
}

/** How many matches are taken up at once. */
const AT_ONCE = 8;

export async function recoverRooms(deps: RecoveryDeps): Promise<RecoveryReport> {
  const log = (level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown>): void => {
    try {
      deps.log(JSON.stringify({ level, msg, ...fields }));
    } catch {
      // A log that cannot be written stops no recovery.
    }
  };
  let ids: string[];
  try {
    ids = await deps.openMatchIds();
  } catch (error) {
    log('error', 'recovery_failed', { error: error instanceof Error ? error.name : 'unknown' });
    return { taken: 0, elsewhere: 0, failed: 0 };
  }
  let taken = 0;
  let elsewhere = 0;
  let failed = 0;
  const one = async (matchId: string): Promise<void> => {
    try {
      const holder = await deps.holder(matchId);
      if (holder !== null && holder !== deps.nodeId) {
        elsewhere += 1;
        return;
      }
      const obtained = await deps.obtain(matchId);
      if (obtained.ok) taken += 1;
      else if (obtained.reason === 'elsewhere') elsewhere += 1;
      else if (obtained.reason === 'unavailable') {
        failed += 1;
        log('warn', 'recovery_room_failed', { matchId });
      }
      // `not-found` and `over`: the match ended between the scan and now; nothing to take up.
    } catch (error) {
      failed += 1;
      log('warn', 'recovery_room_failed', { matchId, error: error instanceof Error ? error.name : 'unknown' });
    }
  };
  for (let i = 0; i < ids.length; i += AT_ONCE) await Promise.all(ids.slice(i, i + AT_ONCE).map(one));
  log('info', 'recovery_done', { open: ids.length, taken, elsewhere, failed });
  return { taken, elsewhere, failed };
}
