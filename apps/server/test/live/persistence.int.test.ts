import { inspect } from 'node:util';
import { createDatabase, type DatabaseHandle } from '@chosen8/db/client';
import { runMigrations } from '@chosen8/db/migrate';
import { createScratchDatabase, type ScratchDatabase } from '@chosen8/db/testing';
import { DEFAULT_HOST_SETTINGS, startHost } from '@chosen8/engine';
import type { GameTypes, LeaveRecord, MatchResult, Snapshot, StepRecord } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { createLobby, reduceLobby, type Lobby, type LobbyInput } from '@chosen8/platform/lobby';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMatchPersistence,
  PersistenceError,
  ServerOnly,
  type MatchPersistence,
} from '../../src/match/persistence.ts';

// T008: the persistence of a match against a real PostgreSQL. Every id, code, seed and time here is
// made up. The test runs in the test process, so `TEST_RUNTIME` does not apply to it; it runs under
// Vitest on Node and under `bun test` on Bun.

const baseDatabaseUrl = process.env['DATABASE_URL'];
const requireDatabase = process.env['REQUIRE_DB_TESTS'] === '1';
const skip = !baseDatabaseUrl && !requireDatabase;

const SEED = '5eed00c0ffee5eed00c0ffee5eed00c0ffee5eed00c0ffee5eed00c0ffee5eed';
const T0 = 1_900_000_000_000;
const USERS = ['fixture-user-a', 'fixture-user-b', 'fixture-user-c'] as const;

let sequence = 0;
/** A fresh match id and room code for each test. */
function nextIds(): { matchId: string; code: string } {
  sequence += 1;
  const n = String(sequence).padStart(4, '0');
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const code = `R${letters[sequence % letters.length]!}${letters[Math.floor(sequence / letters.length) % letters.length]!}W4K`;
  return { matchId: `01FIXTUREMATCH000000000${n}`.slice(-26), code };
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

function lobbyFor(seatCount = 3): Lobby {
  const { matchId, code } = nextIds();
  const made = createLobby(refbidV1, {
    matchId,
    code,
    host: { userId: USERS[0], handle: 'fixture-a' },
    options: { variant: 'sealed', teams: false },
    seatCount,
    clockPreset: 'standard',
    now: T0,
  });
  if (!made.ok) throw new Error('fixture lobby refused');
  return made.lobby;
}

function step(lobby: Lobby, input: LobbyInput): Lobby {
  const result = reduceLobby(refbidV1, lobby, input);
  if (!result.ok) throw new Error(`fixture lobby input refused: ${result.code}`);
  return result.lobby;
}

/** A lobby with user b on seat 1 and a bot on seat 2, ready to start. */
function fullLobby(): Lobby {
  let lobby = lobbyFor(3);
  lobby = step(lobby, { t: 'seat', now: T0 + 10, by: USERS[1], handle: 'fixture-b', seat: 1 });
  lobby = step(lobby, { t: 'bot', now: T0 + 20, by: USERS[0], seat: 2, botId: 'heuristic' });
  return lobby;
}

function started(lobby: Lobby): { lobby: Lobby; snapshot: Snapshot<GameTypes> } {
  const result = reduceLobby(refbidV1, lobby, { t: 'start', now: T0 + 30, by: USERS[0], seed: SEED, settings: { ...DEFAULT_HOST_SETTINGS } });
  if (!result.ok || result.config === null) throw new Error('fixture start refused');
  const host = startHost((refbidV1 as AnyGameEntry).definition, { config: result.config, connected: [0, 1], now: T0 + 30 });
  const snapshot = host.effects.find((effect) => effect.t === 'snapshot');
  if (snapshot?.t !== 'snapshot') throw new Error('no step-0 snapshot');
  return { lobby: result.lobby, snapshot: snapshot.snapshot };
}

function record(n: number): StepRecord<unknown> {
  return {
    step: n,
    at: T0 + 1000 * n,
    batch: [{ seat: 0, action: { bid: n }, by: 'player' }, { seat: 1, action: { bid: n + 1 }, by: 'player' }, { seat: 2, action: { bid: 2 }, by: 'bot' }],
    seats: [0, 1, 2].map((seat) => ({ seat, controller: seat === 2 ? 'bot' : 'human', bankMs: 60_000, missed: 0, missedTotal: seat, hasActed: seat !== 2, incidents: 0 })),
  } as StepRecord<unknown>;
}

function resultOf(stepCount: number, at: number): MatchResult<GameTypes> {
  return {
    end: 'complete',
    at,
    step: stepCount,
    outcome: { placements: [{ seat: 2, place: 1 }, { seat: 0, place: 2 }, { seat: 1, place: 3 }], reason: 'score' },
    facts: null,
    seats: [
      { seat: 0, controller: 'human', bankMs: 60_000, missed: 0, missedTotal: 1, hasActed: true, incidents: 0, left: null },
      { seat: 1, controller: 'bot', bankMs: 0, missed: 2, missedTotal: 3, hasActed: true, incidents: 0, left: { how: 'resigned', step: 2, at: T0 + 2500, acted: true } },
      { seat: 2, controller: 'bot', bankMs: 60_000, missed: 0, missedTotal: 0, hasActed: false, incidents: 1, left: null },
    ],
    seed: SEED,
  };
}

/** Every string inside a value, also under `ServerOnly` only when `reveal` is asked for. */
function serialisedOrThrow(value: unknown): string | Error {
  try {
    return JSON.stringify(value) ?? '';
  } catch (error) {
    return error as Error;
  }
}

describe.skipIf(skip)('match persistence (T008)', () => {
  let scratch: ScratchDatabase;
  let database: DatabaseHandle;
  let sql: ReturnType<typeof postgres>;
  let persistence: MatchPersistence;

  beforeAll(async () => {
    if (!baseDatabaseUrl) throw new Error('DATABASE_URL must be set for the persistence tests');
    scratch = await createScratchDatabase(baseDatabaseUrl);
    await runMigrations({ databaseUrl: scratch.url });
    sql = postgres(scratch.url, { max: 2, onnotice: () => {} });
    for (const id of USERS) await sql`INSERT INTO "user" (id, name, email) VALUES (${id}, '', ${`${id}@placeholder.invalid`})`;
    database = createDatabase({ databaseUrl: scratch.url, maxConnections: 4 });
    persistence = createMatchPersistence(database);
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await sql?.end({ timeout: 5 });
    await scratch?.drop();
  }, 30_000);

  const matchRow = async (id: string) => must((await sql`SELECT * FROM matches WHERE id = ${id}`)[0]);
  const seatRowsOf = async (id: string) => sql`SELECT * FROM match_seats WHERE match_id = ${id} ORDER BY seat`;

  it('creates a room with a seat row for every seat, the empty ones too, and JSON stored as JSON', async () => {
    const lobby = lobbyFor(4);
    expect(await persistence.createRoom(lobby)).toEqual({ ok: true });
    const row = await matchRow(lobby.matchId);
    expect(row['status']).toBe('waiting');
    expect(row['room_code']).toBe(lobby.code);
    expect(row['host_user_id']).toBe(USERS[0]);
    expect(row['seed']).toBeNull();
    expect(row['seat_count']).toBe(4);
    expect(row['spectator_delay_steps']).toBe(0);
    expect(row['options']).toEqual({ variant: 'sealed', teams: false });
    expect(row['clock']).toEqual(lobby.clock);
    expect(row['clock_preset']).toBe('standard');
    expect(row['end_fault']).toBeNull();
    expect((row['lobby_changed_at'] as Date).getTime()).toBe(T0);
    const [types] = await sql`SELECT jsonb_typeof(options) AS options, jsonb_typeof(clock) AS clock FROM matches WHERE id = ${lobby.matchId}`;
    expect(types).toEqual({ options: 'object', clock: 'object' });
    const seats = await seatRowsOf(lobby.matchId);
    expect(seats.map((seat) => [seat['seat'], seat['user_id'], seat['bot_id']])).toEqual([
      [0, USERS[0], null], [1, null, null], [2, null, null], [3, null, null],
    ]);
  });

  it('answers CODE_TAKEN for a code an open room holds, and a closed room frees it', async () => {
    const first = lobbyFor();
    await persistence.createRoom(first);
    const second = { ...lobbyFor(), code: first.code };
    expect(await persistence.createRoom(second)).toEqual({ ok: false, reason: 'CODE_TAKEN' });
    expect(await sql`SELECT 1 FROM matches WHERE id = ${second.matchId}`).toHaveLength(0);

    const closed = step(first, { t: 'leave', now: T0 + 50, by: USERS[0] });
    expect(closed.status).toBe('closed');
    expect(await persistence.closeRoom(closed, T0 + 50)).toEqual({ written: true });
    expect(await persistence.closeRoom(closed, T0 + 60)).toEqual({ written: false });
    const row = await matchRow(first.matchId);
    expect([row['status'], row['end_reason'], (row['ended_at'] as Date).getTime(), row['host_user_id']]).toEqual(['aborted', 'empty', T0 + 50, null]);
    expect(await persistence.createRoom(second)).toEqual({ ok: true });
  });

  it('saves lobby changes: moves between seats, bots, removals, settings and the time of the change', async () => {
    let lobby = lobbyFor(3);
    await persistence.createRoom(lobby);
    lobby = step(lobby, { t: 'seat', now: T0 + 10, by: USERS[1], handle: 'fixture-b', seat: 2 });
    await persistence.saveLobby(lobby);
    // Moving to a lower seat: the unique index on the user must not see two rows of one player.
    lobby = step(lobby, { t: 'seat', now: T0 + 20, by: USERS[1], handle: 'fixture-b', seat: 1 });
    lobby = step(lobby, { t: 'bot', now: T0 + 30, by: USERS[0], seat: 2, botId: 'random' });
    lobby = step(lobby, { t: 'settings', now: T0 + 40, by: USERS[0], spectatorsAllowed: false });
    await persistence.saveLobby(lobby);
    let seats = await seatRowsOf(lobby.matchId);
    expect(seats.map((seat) => [seat['user_id'], seat['bot_id'], (seat['joined_at'] as Date | null)?.getTime() ?? null])).toEqual([
      [USERS[0], null, T0], [USERS[1], null, T0 + 10], [null, 'random', T0 + 30],
    ]);
    lobby = step(lobby, { t: 'remove', now: T0 + 50, by: USERS[0], userId: USERS[1] });
    await persistence.saveLobby(lobby);
    const row = await matchRow(lobby.matchId);
    expect(row['removed_user_ids']).toEqual([USERS[1]]);
    expect(row['spectators_allowed']).toBe(false);
    expect((row['lobby_changed_at'] as Date).getTime()).toBe(T0 + 50);
    seats = await seatRowsOf(lobby.matchId);
    expect(seats[1]!['user_id']).toBeNull();
  });

  it('starts a match in one transaction: seats, seed, countdown and the step-0 snapshot', async () => {
    const lobby = fullLobby();
    await persistence.createRoom(lobby);
    // The preset key is written by every lobby write: a save, then the start (migration 0003).
    await persistence.saveLobby({ ...lobby, clockPreset: 'fixture-other' });
    expect((await matchRow(lobby.matchId))['clock_preset']).toBe('fixture-other');
    const { lobby: begun, snapshot } = started(lobby);
    await persistence.start(begun, { seed: SEED, snapshot, at: T0 + 30, nextDeadlineAt: T0 + 5030 });
    const row = await matchRow(lobby.matchId);
    expect([row['status'], row['seed'], row['step'], (row['started_at'] as Date).getTime(), (row['next_deadline_at'] as Date).getTime()])
      .toEqual(['countdown', SEED, 0, T0 + 30, T0 + 5030]);
    expect(row['clock_preset']).toBe('standard');
    const seats = await seatRowsOf(lobby.matchId);
    expect(seats.map((seat) => [seat['user_id'], seat['bot_id']])).toEqual([[USERS[0], null], [USERS[1], null], [null, 'heuristic']]);
    const snapshots = await sql`SELECT step, jsonb_typeof(host_state) AS kind FROM match_snapshots WHERE match_id = ${lobby.matchId}`;
    expect(snapshots.map((s) => [s['step'], s['kind']])).toEqual([[0, 'object']]);
    // A second start is refused: the room no longer waits.
    await expect(persistence.start(begun, { seed: SEED, snapshot, at: T0 + 40, nextDeadlineAt: null })).rejects.toBeInstanceOf(PersistenceError);
  });

  it('leaves nothing behind when a start is refused by the database (an empty seat)', async () => {
    const lobby = lobbyFor(3);
    await persistence.createRoom(lobby);
    const { snapshot } = started(fullLobby());
    // A lobby with empty seats marked as started: the migration's trigger refuses it.
    await expect(persistence.start({ ...lobby, status: 'started' }, { seed: SEED, snapshot, at: T0, nextDeadlineAt: null })).rejects.toThrow();
    const row = await matchRow(lobby.matchId);
    expect([row['status'], row['seed']]).toEqual(['waiting', null]);
    expect(await sql`SELECT 1 FROM match_snapshots WHERE match_id = ${lobby.matchId}`).toHaveLength(0);
  });

  describe('a started match', () => {
    let matchId: string;

    beforeAll(async () => {
      const lobby = fullLobby();
      matchId = lobby.matchId;
      await persistence.createRoom(lobby);
      const { lobby: begun, snapshot } = started(lobby);
      await persistence.start(begun, { seed: SEED, snapshot, at: T0 + 30, nextDeadlineAt: null });
    });

    it('stores steps in order, moves the match to running with the first, and refuses a gap or a repeat', async () => {
      await persistence.persistStep(matchId, record(1), T0 + 40_000);
      let row = await matchRow(matchId);
      expect([row['status'], row['step'], (row['next_deadline_at'] as Date).getTime()]).toEqual(['running', 1, T0 + 40_000]);
      await persistence.persistStep(matchId, record(2), null);

      const gap = persistence.persistStep(matchId, record(4), T0);
      await expect(gap).rejects.toMatchObject({ code: 'STEP_OUT_OF_ORDER' });
      await expect(persistence.persistStep(matchId, record(2), T0)).rejects.toMatchObject({ code: 'STEP_OUT_OF_ORDER' });
      await expect(persistence.persistStep(matchId, record(0), T0)).rejects.toMatchObject({ code: 'BAD_RECORD' });
      row = await matchRow(matchId);
      expect([row['step'], row['next_deadline_at']]).toEqual([2, null]);
      const steps = await sql`SELECT step, batch, seats, resolved_at FROM match_steps WHERE match_id = ${matchId} ORDER BY step`;
      expect(steps.map((s) => s['step'])).toEqual([1, 2]);
      expect(steps[1]!['batch']).toEqual(record(2).batch);
      expect(steps[1]!['seats']).toEqual(record(2).seats);
      expect((steps[1]!['resolved_at'] as Date).getTime()).toBe(T0 + 2000);
    });

    it('writes a leave once: a second record for the seat changes nothing', async () => {
      const leave: LeaveRecord = { seat: 1, how: 'resigned', step: 2, at: T0 + 2500, acted: true };
      expect(await persistence.persistLeave(matchId, leave)).toEqual({ written: true });
      expect(await persistence.persistLeave(matchId, { ...leave, how: 'forfeited', step: 3, acted: false })).toEqual({ written: false });
      const leaves = await sql`SELECT seat, how, step, left_at, acted FROM match_leaves WHERE match_id = ${matchId}`;
      expect(leaves.map((l) => [l['seat'], l['how'], l['step'], (l['left_at'] as Date).getTime(), l['acted']])).toEqual([[1, 'resigned', 2, T0 + 2500, true]]);
    });

    it('loads the newest snapshot, the steps after it in order and every leave, all behind ServerOnly', async () => {
      const { snapshot } = started(fullLobby());
      await persistence.snapshot(matchId, { step: 2, host: { ...snapshot.host, step: 2 } });
      await persistence.snapshot(matchId, { step: 2, host: { ...snapshot.host, step: 99 } });   // changes nothing
      await persistence.persistStep(matchId, record(3), null);
      const stored = must(await persistence.load(matchId));
      expect(stored).toMatchObject({
        matchId, gameId: 'refbid', rulesVersion: 1, status: 'running', spectatorDelaySteps: 0, clockPreset: 'standard', step: 3, endReason: null, endedAt: null,
      });
      const run = must(stored.run).reveal();
      expect(run.snapshot.step).toBe(2);
      expect((run.snapshot.host as { step: number }).step).toBe(2);
      expect(run.steps).toEqual([record(3)]);
      expect(run.leaves).toEqual([{ seat: 1, how: 'resigned', step: 2, at: T0 + 2500, acted: true }]);
      expect(await persistence.load('01FIXTUREUNKNOWNMATCH00000')).toBeNull();
    });

    it('writes the result once: a second finish, with the same result or another, changes nothing', async () => {
      const result = resultOf(3, T0 + 9000);
      expect(await persistence.finish(matchId, result)).toEqual({ written: true });
      const before = await matchRow(matchId);
      const seatsBefore = await seatRowsOf(matchId);
      expect([before['status'], before['end_reason'], before['step'], (before['ended_at'] as Date).getTime(), before['next_deadline_at']])
        .toEqual(['finished', 'complete', 3, T0 + 9000, null]);
      expect(before['outcome']).toEqual(result.outcome);
      expect(before['result']).toEqual(result);
      expect(seatsBefore.map((s) => [s['placement'], s['controller_final'], s['missed_total'], s['left_how'], s['left_at_step']])).toEqual([
        [2, 'human', 1, null, null], [3, 'bot', 3, 'resigned', 2], [1, 'bot', 0, null, null],
      ]);

      expect(await persistence.finish(matchId, { ...result, at: T0 + 12_000 })).toEqual({ written: false });
      const other: MatchResult<GameTypes> = { ...result, outcome: { placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 2, place: 3 }], reason: 'other' } };
      expect(await persistence.finish(matchId, other)).toEqual({ written: false });
      expect(await persistence.abort(matchId, { reason: 'operator', at: T0 + 13_000 })).toEqual({ written: false });
      expect(await matchRow(matchId)).toEqual(before);
      expect(await seatRowsOf(matchId)).toEqual(seatsBefore);
      await expect(persistence.persistStep(matchId, record(4), null)).rejects.toMatchObject({ code: 'STEP_OUT_OF_ORDER' });
      // Recovery reads how it ended, so a room rebuilt after a lost answer ends from storage.
      expect(must(await persistence.load(matchId))).toMatchObject({ status: 'finished', endReason: 'complete', endedAt: T0 + 9000 });
    });
  });

  it('aborts once, from a waiting room or a started match', async () => {
    const lobby = fullLobby();
    await persistence.createRoom(lobby);
    const { lobby: begun, snapshot } = started(lobby);
    await persistence.start(begun, { seed: SEED, snapshot, at: T0 + 30, nextDeadlineAt: T0 + 5000 });
    expect(await persistence.abort(lobby.matchId, { reason: 'never-started', at: T0 + 60_000 })).toEqual({ written: true });
    expect(await persistence.abort(lobby.matchId, { reason: 'game-fault', at: T0 + 61_000 })).toEqual({ written: false });
    const row = await matchRow(lobby.matchId);
    expect([row['status'], row['end_reason'], (row['ended_at'] as Date).getTime(), row['next_deadline_at'], row['result'], row['end_fault']])
      .toEqual(['aborted', 'never-started', T0 + 60_000, null, null, null]);
    expect(must(await persistence.load(lobby.matchId))).toMatchObject({ status: 'aborted', endReason: 'never-started', endedAt: T0 + 60_000 });

    const waiting = lobbyFor();
    await persistence.createRoom(waiting);
    expect(await persistence.abort(waiting.matchId, { reason: 'game-fault', at: T0 })).toEqual({ written: true });
  });

  it('stores the fault of a game-fault abort, the two named fields only, and load never returns it', async () => {
    const lobby = fullLobby();
    await persistence.createRoom(lobby);
    const { lobby: begun, snapshot } = started(lobby);
    await persistence.start(begun, { seed: SEED, snapshot, at: T0 + 30, nextDeadlineAt: null });
    const fault = { fn: 'resolve' as const, message: 'fixture fault text', extra: 'not stored' };
    expect(await persistence.abort(lobby.matchId, { reason: 'game-fault', at: T0 + 70_000, fault })).toEqual({ written: true });
    const row = await matchRow(lobby.matchId);
    expect([row['status'], row['end_reason'], row['end_fault']]).toEqual(['aborted', 'game-fault', { fn: 'resolve', message: 'fixture fault text' }]);
    // A second abort changes nothing, its fault included.
    expect(await persistence.abort(lobby.matchId, { reason: 'game-fault', at: T0 + 71_000, fault: { fn: 'view', message: 'other' } })).toEqual({ written: false });
    expect((await matchRow(lobby.matchId))['end_fault']).toEqual({ fn: 'resolve', message: 'fixture fault text' });
    const stored = must(await persistence.load(lobby.matchId));
    expect(JSON.stringify({ ...stored, run: null })).not.toContain('fixture fault text');
    expect(JSON.stringify(must(stored.run).reveal())).not.toContain('fixture fault text');
  });

  it('returns the seed and the snapshots through no type a route could send', async () => {
    const lobby = fullLobby();
    const answers: unknown[] = [];
    answers.push(await persistence.createRoom(lobby));
    answers.push(await persistence.saveLobby(lobby));
    const { lobby: begun, snapshot } = started(lobby);
    answers.push(await persistence.start(begun, { seed: SEED, snapshot, at: T0 + 30, nextDeadlineAt: null }));
    answers.push(await persistence.persistStep(lobby.matchId, record(1), null));
    answers.push(await persistence.persistLeave(lobby.matchId, { seat: 0, how: 'resigned', step: 1, at: T0 + 1500, acted: true }));
    answers.push(await persistence.snapshot(lobby.matchId, { ...snapshot, step: 1 }));
    const stored = must(await persistence.load(lobby.matchId));
    answers.push(await persistence.finish(lobby.matchId, resultOf(1, T0 + 2000)));
    answers.push(await persistence.abort(lobby.matchId, { reason: 'operator', at: T0 }));
    answers.push(await persistence.closeRoom(lobby, T0));

    for (const answer of answers) {
      const text = serialisedOrThrow(answer);
      expect(typeof text).toBe('string');
      expect(text).not.toContain(SEED);
    }
    // What `load` gives: the plain part has no seed, and the run cannot be serialised or printed.
    expect(Object.keys(stored).sort()).toEqual([
      'clockPreset', 'endReason', 'endedAt', 'gameId', 'matchId', 'rulesVersion', 'run', 'spectatorDelaySteps', 'status', 'step',
    ]);
    expect(stored.run).toBeInstanceOf(ServerOnly);
    expect(serialisedOrThrow(stored)).toBeInstanceOf(TypeError);
    expect(serialisedOrThrow({ body: stored.run })).toBeInstanceOf(TypeError);
    expect(String(stored.run)).toBe('[server-only]');
    expect(inspect(stored, { depth: 10 })).not.toContain(SEED);
    expect(inspect(stored, { depth: 10 })).toContain('[server-only]');
    expect(JSON.stringify(must(stored.run).reveal())).toContain(SEED);   // the room does get it
  });
});
