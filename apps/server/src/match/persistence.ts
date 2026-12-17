// What a match room writes to PostgreSQL (specs/004-live-play/tasks.md T008; data-model.md; research
// R4) and what recovery reads back. Each function is one transaction.
//
// The room (room.ts) calls these as the match host's effects ask (002 host contract, section 10): a
// step, a leave and the start are durable before anything that depends on them is sent, and the end
// is stored before it is announced. Two rules are held here rather than trusted to the caller:
//
// - Steps have no gap. `persistStep` stores step `n` only while the match's last stored step is
//   `n - 1`; anything else is refused with `STEP_OUT_OF_ORDER` and changes nothing.
// - The end is written once (constitution V). `finish` and `abort` change a match only while it is
//   still open; a second call, with the same result or another, changes nothing and says so.
//
// The seed, the snapshots and the stored steps are secret while a match runs (a step's batch holds
// every seat's action). No function here returns them in a type a route could send: `load` wraps
// what recovery needs in `ServerOnly`, which refuses to be turned into JSON and prints as a mark.

import type { Database, DatabaseHandle } from '@chosen8/db/client';
import { matchLeaves, matchSeats, matchSnapshots, matchSteps, matches } from '@chosen8/db/schema';
import type { GameFault, GameTypes, HostState, LeaveRecord, MatchResult, Snapshot, StepRecord } from '@chosen8/engine';
import type { Lobby } from '@chosen8/platform/lobby';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';

/** The statuses of `matches.status` (data-model.md). */
export type MatchStatus = 'waiting' | 'countdown' | 'running' | 'finished' | 'aborted';

const OPEN_MATCH: MatchStatus[] = ['countdown', 'running'];

const INSPECT = Symbol.for('nodejs.util.inspect.custom');

/**
 * A value that stays on the server: the match seed, a snapshot of the host, the stored steps of a
 * running match. `reveal()` gives it to the room and to recovery. It cannot be sent by accident:
 * `JSON.stringify` (and so every JSON response and socket frame) throws on it, and printing it, as
 * a log line or a test failure would, shows only `[server-only]`.
 */
export class ServerOnly<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  reveal(): T {
    return this.#value;
  }

  toJSON(): never {
    throw new TypeError('A server-only value is never serialised.');
  }

  toString(): string {
    return '[server-only]';
  }

  [INSPECT](): string {
    return '[server-only]';
  }
}

/** What `resumeHost` takes from storage (002 host contract, section 11), without `now`. */
export interface StoredRun {
  snapshot: Snapshot<GameTypes>;
  steps: StepRecord<unknown>[];
  leaves: LeaveRecord[];
}

/** A match as recovery finds it. Only the public columns are plain; everything secret is in `run`. */
export interface StoredMatch {
  matchId: string;
  gameId: string;
  rulesVersion: number;
  status: MatchStatus;
  spectatorDelaySteps: number;
  /** The lobby's clock preset key; null only for a room made before migration 0003. */
  clockPreset: string | null;
  /** The last stored step. */
  step: number;
  /** For an ended match: the host's end kind (`finished`) or the abort reason (`aborted`); else null. */
  endReason: string | null;
  /** For an ended match, when it ended; else null. */
  endedAt: number | null;
  /** The newest snapshot, the steps after it in order, and every leave; null before the start. */
  run: ServerOnly<StoredRun> | null;
}

export type PersistenceErrorCode = 'STEP_OUT_OF_ORDER' | 'NOT_WAITING' | 'BAD_RECORD';

/** A write refused by a rule of this module. Its message names the match and the step, nothing secret. */
export class PersistenceError extends Error {
  readonly code: PersistenceErrorCode;

  constructor(code: PersistenceErrorCode, message: string) {
    super(message);
    this.name = 'PersistenceError';
    this.code = code;
  }
}

export type CreateRoomResult = { ok: true } | { ok: false; reason: 'CODE_TAKEN' };

/** The writes and the one read of a match. The room is given this interface; tests give it a fake. */
export interface MatchPersistence {
  /** A new room: the match row and a seat row for every seat of the lobby, the empty ones too. */
  createRoom(lobby: Lobby): Promise<CreateRoomResult>;
  /** A lobby change of a waiting room: its settings, host, removals, last change and every seat. */
  saveLobby(lobby: Lobby): Promise<void>;
  /** A waiting room closed without a match (`lobby.closed`): status `aborted` with the reason. */
  closeRoom(lobby: Lobby, at: number): Promise<{ written: boolean }>;
  /** The start: the seats as started, the seed, status `countdown` and the step-0 snapshot. */
  start(lobby: Lobby, start: { seed: string; snapshot: Snapshot<GameTypes>; at: number; nextDeadlineAt: number | null }): Promise<void>;
  /** A resolved step; it must follow the last stored one. Also `matches.step` and the next deadline. */
  persistStep(matchId: string, record: StepRecord<unknown>, nextDeadlineAt: number | null): Promise<void>;
  /** A leave. A seat is left once: a second record for it changes nothing (`written: false`). */
  persistLeave(matchId: string, record: LeaveRecord): Promise<{ written: boolean }>;
  /** A checkpoint of the host after a step. Storing the same step twice changes nothing. */
  snapshot(matchId: string, snapshot: Snapshot<GameTypes>): Promise<void>;
  /** The result. Written once: a later call changes nothing (`written: false`). */
  finish(matchId: string, result: MatchResult<GameTypes>): Promise<{ written: boolean }>;
  /**
   * A match ended without a result. Written once, like `finish`. A `game-fault` abort also stores
   * the host's fault in `end_fault`, which nothing reads back (it can quote hidden state).
   */
  abort(matchId: string, end: { reason: string; at: number; fault?: GameFault }): Promise<{ written: boolean }>;
  /** What recovery needs, or null for an unknown match. */
  load(matchId: string): Promise<StoredMatch | null>;
}

const date = (ms: number): Date => new Date(ms);

function lobbyColumns(lobby: Lobby) {
  return {
    hostUserId: lobby.hostUserId,
    options: lobby.options,
    clock: lobby.clock,
    clockPreset: lobby.clockPreset,
    spectatorsAllowed: lobby.spectatorsAllowed,
    spectatorDelaySteps: lobby.spectatorDelaySteps,
    removedUserIds: [...lobby.removedUserIds],
    lobbyChangedAt: date(lobby.changedAt),
  };
}

function seatRows(lobby: Lobby) {
  return lobby.seats.map((seat) => ({
    matchId: lobby.matchId,
    seat: seat.seat,
    userId: seat.occupant?.kind === 'human' ? seat.occupant.userId : null,
    botId: seat.occupant?.kind === 'bot' ? seat.occupant.botId : null,
    team: seat.team,
    joinedAt: seat.joinedAt === null ? null : date(seat.joinedAt),
  }));
}

/**
 * Writes every seat of the lobby. The seats are emptied first and then filled, so that a player who
 * moved from one seat to another never holds two rows at once for the unique index on the user.
 */
async function writeSeats(tx: Database, lobby: Lobby): Promise<void> {
  await tx.update(matchSeats).set({ userId: null, botId: null }).where(eq(matchSeats.matchId, lobby.matchId));
  await tx
    .insert(matchSeats)
    .values(seatRows(lobby))
    .onConflictDoUpdate({
      target: [matchSeats.matchId, matchSeats.seat],
      set: {
        userId: sql`excluded.user_id`,
        botId: sql`excluded.bot_id`,
        team: sql`excluded.team`,
        joinedAt: sql`excluded.joined_at`,
      },
    });
}

/** The PostgreSQL error under a Drizzle error, if there is one. */
function pgError(error: unknown): { code?: unknown; constraint_name?: unknown } | null {
  for (let current: unknown = error, depth = 0; current !== null && typeof current === 'object' && depth < 4; depth += 1) {
    const candidate = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code)) return candidate;
    current = candidate.cause;
  }
  return null;
}

function isCodeTaken(error: unknown): boolean {
  const pg = pgError(error);
  return pg?.code === '23505' && pg.constraint_name === 'matches_open_room_code_uidx';
}

function checkRecord(record: StepRecord<unknown>): void {
  if (!Number.isInteger(record.step) || record.step < 1 || !Number.isInteger(record.at)) {
    throw new PersistenceError('BAD_RECORD', 'A step record has a whole step number from 1 and a whole time.');
  }
}

/** The persistence of matches over the platform's database handle. */
export function createMatchPersistence(database: DatabaseHandle): MatchPersistence {
  const { db } = database;

  return {
    async createRoom(lobby) {
      try {
        await database.transaction(async (tx) => {
          await tx.insert(matches).values({
            id: lobby.matchId,
            gameId: lobby.gameId,
            rulesVersion: lobby.rulesVersion,
            rated: lobby.rated,
            seatCount: lobby.seatCount,
            status: 'waiting',
            roomCode: lobby.code,
            createdAt: date(lobby.createdAt),
            ...lobbyColumns(lobby),
          });
          await tx.insert(matchSeats).values(seatRows(lobby));
        });
        return { ok: true };
      } catch (error) {
        // Another open room holds the code; the caller draws another (research R12).
        if (isCodeTaken(error)) return { ok: false, reason: 'CODE_TAKEN' };
        throw error;
      }
    },

    async saveLobby(lobby) {
      await database.transaction(async (tx) => {
        // The row is locked by the update, so a start cannot slip in before the seats are written.
        const saved = await tx
          .update(matches)
          .set(lobbyColumns(lobby))
          .where(and(eq(matches.id, lobby.matchId), eq(matches.status, 'waiting')))
          .returning({ id: matches.id });
        if (saved.length === 0) throw new PersistenceError('NOT_WAITING', `Match ${lobby.matchId} is not a waiting room.`);
        await writeSeats(tx, lobby);
      });
    },

    async closeRoom(lobby, at) {
      const closed = await db
        .update(matches)
        .set({
          status: 'aborted',
          endReason: lobby.closed ?? 'empty',
          endedAt: date(at),
          hostUserId: lobby.hostUserId,
          lobbyChangedAt: date(lobby.changedAt),
        })
        .where(and(eq(matches.id, lobby.matchId), eq(matches.status, 'waiting')))
        .returning({ id: matches.id });
      return { written: closed.length === 1 };
    },

    async start(lobby, start) {
      await database.transaction(async (tx) => {
        const [current] = await tx
          .select({ status: matches.status })
          .from(matches)
          .where(eq(matches.id, lobby.matchId))
          .for('update');
        if (current?.status !== 'waiting') throw new PersistenceError('NOT_WAITING', `Match ${lobby.matchId} is not a waiting room.`);
        // The seats first, while the match is still waiting: the trigger of the migration refuses a
        // started match with an empty seat.
        await writeSeats(tx, lobby);
        const started = await tx
          .update(matches)
          .set({
            ...lobbyColumns(lobby),
            status: 'countdown',
            seed: start.seed,
            startedAt: date(start.at),
            step: 0,
            nextDeadlineAt: start.nextDeadlineAt === null ? null : date(start.nextDeadlineAt),
          })
          .where(and(eq(matches.id, lobby.matchId), eq(matches.status, 'waiting')))
          .returning({ id: matches.id });
        if (started.length === 0) throw new PersistenceError('NOT_WAITING', `Match ${lobby.matchId} is not a waiting room.`);
        await tx.insert(matchSnapshots).values({ matchId: lobby.matchId, step: 0, hostState: start.snapshot.host });
      });
    },

    async persistStep(matchId, record, nextDeadlineAt) {
      checkRecord(record);
      await database.transaction(async (tx) => {
        const moved = await tx
          .update(matches)
          .set({ step: record.step, nextDeadlineAt: nextDeadlineAt === null ? null : date(nextDeadlineAt) })
          .where(and(eq(matches.id, matchId), eq(matches.step, record.step - 1), inArray(matches.status, OPEN_MATCH)))
          .returning({ id: matches.id });
        if (moved.length === 0) {
          throw new PersistenceError('STEP_OUT_OF_ORDER', `Step ${record.step} of match ${matchId} does not follow its last stored step.`);
        }
        // The first stored step is when a match counts as running (research.md, wave 4).
        if (record.step === 1) {
          await tx.update(matches).set({ status: 'running' }).where(and(eq(matches.id, matchId), eq(matches.status, 'countdown')));
        }
        await tx.insert(matchSteps).values({
          matchId,
          step: record.step,
          batch: record.batch,
          seats: record.seats,
          resolvedAt: date(record.at),
        });
      });
    },

    async persistLeave(matchId, record) {
      const written = await db
        .insert(matchLeaves)
        .values({ matchId, seat: record.seat, how: record.how, step: record.step, leftAt: date(record.at), acted: record.acted })
        .onConflictDoNothing({ target: [matchLeaves.matchId, matchLeaves.seat] })
        .returning({ seat: matchLeaves.seat });
      return { written: written.length === 1 };
    },

    async snapshot(matchId, snapshot) {
      await db
        .insert(matchSnapshots)
        .values({ matchId, step: snapshot.step, hostState: snapshot.host })
        .onConflictDoNothing({ target: [matchSnapshots.matchId, matchSnapshots.step] });
    },

    async finish(matchId, result) {
      return database.transaction(async (tx) => {
        const ended = await tx
          .update(matches)
          .set({
            status: 'finished',
            endedAt: date(result.at),
            endReason: result.end,
            outcome: result.outcome,
            result,
            step: result.step,
            nextDeadlineAt: null,
          })
          .where(and(eq(matches.id, matchId), inArray(matches.status, OPEN_MATCH)))
          .returning({ id: matches.id });
        if (ended.length === 0) return { written: false };
        for (const seat of result.seats) {
          const placement = result.outcome.placements.find((entry) => entry.seat === seat.seat)?.place ?? null;
          await tx
            .update(matchSeats)
            .set({
              placement,
              controllerFinal: seat.controller,
              missedTotal: seat.missedTotal,
              leftHow: seat.left?.how ?? null,
              leftAtStep: seat.left?.step ?? null,
            })
            .where(and(eq(matchSeats.matchId, matchId), eq(matchSeats.seat, seat.seat)));
        }
        return { written: true };
      });
    },

    async abort(matchId, end) {
      const ended = await db
        .update(matches)
        .set({
          status: 'aborted',
          endReason: end.reason,
          endedAt: date(end.at),
          nextDeadlineAt: null,
          // Only the two named fields, so nothing else the caller holds is stored with them.
          ...(end.fault === undefined ? {} : { endFault: { fn: end.fault.fn, message: end.fault.message } }),
        })
        .where(and(eq(matches.id, matchId), inArray(matches.status, ['waiting', ...OPEN_MATCH])))
        .returning({ id: matches.id });
      return { written: ended.length === 1 };
    },

    async load(matchId) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select({
            id: matches.id,
            gameId: matches.gameId,
            rulesVersion: matches.rulesVersion,
            status: matches.status,
            spectatorDelaySteps: matches.spectatorDelaySteps,
            clockPreset: matches.clockPreset,
            step: matches.step,
            endReason: matches.endReason,
            endedAt: matches.endedAt,
          })
          .from(matches)
          .where(eq(matches.id, matchId));
        if (row === undefined) return null;
        const found: Omit<StoredMatch, 'run'> = {
          matchId: row.id,
          gameId: row.gameId,
          rulesVersion: row.rulesVersion,
          status: row.status as MatchStatus,
          spectatorDelaySteps: row.spectatorDelaySteps,
          clockPreset: row.clockPreset,
          step: row.step,
          endReason: row.endReason,
          endedAt: row.endedAt === null ? null : row.endedAt.getTime(),
        };
        const [newest] = await tx
          .select({ step: matchSnapshots.step, hostState: matchSnapshots.hostState })
          .from(matchSnapshots)
          .where(eq(matchSnapshots.matchId, matchId))
          .orderBy(desc(matchSnapshots.step))
          .limit(1);
        if (newest === undefined) return { ...found, run: null };
        const steps = await tx
          .select()
          .from(matchSteps)
          .where(and(eq(matchSteps.matchId, matchId), gt(matchSteps.step, newest.step)))
          .orderBy(asc(matchSteps.step));
        const leaves = await tx.select().from(matchLeaves).where(eq(matchLeaves.matchId, matchId)).orderBy(asc(matchLeaves.seat));
        const run: StoredRun = {
          snapshot: { step: newest.step, host: newest.hostState as HostState<GameTypes> },
          steps: steps.map((step) => ({
            step: step.step,
            at: step.resolvedAt.getTime(),
            batch: step.batch as StepRecord<unknown>['batch'],
            seats: step.seats as StepRecord<unknown>['seats'],
          })),
          leaves: leaves.map((leave) => ({
            seat: leave.seat,
            how: leave.how as LeaveRecord['how'],
            step: leave.step,
            at: leave.leftAt.getTime(),
            acted: leave.acted,
          })),
        };
        return { ...found, run: new ServerOnly(run) };
      });
    },
  };
}
