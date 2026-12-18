import { rmSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsFolder, readMigrationPlan, runMigrations } from '../src/migrate.ts';
import { createScratchDatabase, type ScratchDatabase } from '../src/testing/scratch-db.ts';
import {
  CHECK,
  FOREIGN_KEY,
  NOT_NULL,
  UNIQUE,
  migrationsUpTo,
  onlyTables,
  readColumns,
  refusal,
  type Refusal,
} from './helpers/schema-facts.ts';

// The match tables of feature 004 (task T007) on a real PostgreSQL: the migration from an empty
// database and on top of 003's, and what the database itself must refuse. Every id, code and seed
// here is made up.

const baseDatabaseUrl = process.env.DATABASE_URL;
const isCi = process.env.REQUIRE_DB_TESTS === '1';
const EARLIER_TAGS = ['0000_init', '0001_accounts'];
const MATCHES_TAG = '0002_matches';
const PRESET_FAULT_TAG = '0003_match_preset_fault';
const MATCH_TABLES = ['matches', 'match_seats', 'match_steps', 'match_leaves', 'match_snapshots'];

function requireBaseUrl(): string {
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL must be set in CI for PostgreSQL schema tests');
  }
  return baseDatabaseUrl;
}

const TIMESTAMPTZ = 'timestamp with time zone';

const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
  matches: {
    id: 'text not null',
    game_id: 'text not null',
    rules_version: 'integer not null',
    rated: 'boolean not null',
    options: 'jsonb not null',
    clock: 'jsonb not null',
    seat_count: 'smallint not null',
    seed: 'text',
    status: 'text not null',
    room_code: 'text',
    host_user_id: 'text',
    spectators_allowed: 'boolean not null',
    spectator_delay_steps: 'smallint not null',
    removed_user_ids: 'ARRAY not null',
    lobby_changed_at: `${TIMESTAMPTZ} not null`,
    node_id: 'text',
    next_deadline_at: TIMESTAMPTZ,
    step: 'integer not null',
    created_at: `${TIMESTAMPTZ} not null`,
    started_at: TIMESTAMPTZ,
    ended_at: TIMESTAMPTZ,
    end_reason: 'text',
    outcome: 'jsonb',
    result: 'jsonb',
  },
  match_seats: {
    match_id: 'text not null',
    seat: 'smallint not null',
    user_id: 'text',
    bot_id: 'text',
    team: 'smallint',
    joined_at: TIMESTAMPTZ,
    controller_final: 'text',
    left_how: 'text',
    left_at_step: 'integer',
    missed_total: 'integer not null',
    placement: 'smallint',
  },
  match_steps: {
    match_id: 'text not null',
    step: 'integer not null',
    batch: 'jsonb not null',
    seats: 'jsonb not null',
    resolved_at: `${TIMESTAMPTZ} not null`,
  },
  match_leaves: {
    match_id: 'text not null',
    seat: 'smallint not null',
    how: 'text not null',
    step: 'integer not null',
    left_at: `${TIMESTAMPTZ} not null`,
    acted: 'boolean not null',
  },
  match_snapshots: {
    match_id: 'text not null',
    step: 'integer not null',
    host_state: 'jsonb not null',
    created_at: `${TIMESTAMPTZ} not null`,
  },
};

describe('the matches migration (T007)', () => {
  it('is one migration after 003\'s', () => {
    expect(readMigrationPlan(defaultMigrationsFolder).slice(0, 3).map((entry) => entry.tag)).toEqual([...EARLIER_TAGS, MATCHES_TAG]);
  });

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'creates the five tables from an empty database, with the documented columns',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      // This migration alone, as it was merged; 0003's columns are tested below.
      const upToMatches = migrationsUpTo(3);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        const result = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToMatches });
        expect(result.applied).toEqual([...EARLIER_TAGS, MATCHES_TAG]);
        expect(onlyTables(await readColumns(sql), MATCH_TABLES)).toEqual(EXPECTED_COLUMNS);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upToMatches, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'applies on top of a database that already has 003\'s tables and rows, and only once',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const upToAccounts = migrationsUpTo(2);
      const upToMatches = migrationsUpTo(3);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        const before = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToAccounts });
        expect(before.applied).toEqual(EARLIER_TAGS);
        const accountsColumns = await readColumns(sql);
        expect(onlyTables(accountsColumns, MATCH_TABLES)).toEqual({});
        await sql`INSERT INTO "user" (id, name, email) VALUES ('user-before-matches', '', 'user-before-matches@placeholder.invalid')`;

        const upgrade = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToMatches });
        expect(upgrade.skipped).toEqual(EARLIER_TAGS);
        expect(upgrade.applied).toEqual([MATCHES_TAG]);
        const after = await readColumns(sql);
        expect(onlyTables(after, MATCH_TABLES)).toEqual(EXPECTED_COLUMNS);
        // 003's tables are as they were, and so is the row.
        expect(onlyTables(after, Object.keys(accountsColumns))).toEqual(accountsColumns);
        expect(await sql`SELECT 1 FROM "user" WHERE id = 'user-before-matches'`).toHaveLength(1);

        const again = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToMatches });
        expect(again.applied).toEqual([]);
        expect(again.records).toHaveLength(3);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upToAccounts, { recursive: true, force: true });
        rmSync(upToMatches, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );
});

// 004 wave 4 (ruling on PR #46): the lobby's preset name and the fault of a match the game aborted.
describe('the preset and fault columns (migration 0003)', () => {
  const WITH_0003: Record<string, Record<string, string>> = {
    ...EXPECTED_COLUMNS,
    matches: { ...EXPECTED_COLUMNS['matches'], clock_preset: 'text', end_fault: 'jsonb' },
  };

  it('is the one migration after the match tables', () => {
    // Later features add their migrations after it (0004 is in accounts-schema.int.test.ts).
    expect(readMigrationPlan(defaultMigrationsFolder).slice(0, 4).map((entry) => entry.tag)).toEqual([...EARLIER_TAGS, MATCHES_TAG, PRESET_FAULT_TAG]);
  });

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'adds two nullable columns to matches, from an empty database',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const upTo0003 = migrationsUpTo(4);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        const result = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0003 });
        expect(result.applied).toEqual([...EARLIER_TAGS, MATCHES_TAG, PRESET_FAULT_TAG]);
        expect(onlyTables(await readColumns(sql), MATCH_TABLES)).toEqual(WITH_0003);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upTo0003, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'applies on top of the match tables with a room in them, which keeps its values, and only once',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const upToMatches = migrationsUpTo(3);
      const upTo0003 = migrationsUpTo(4);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToMatches });
        await sql`INSERT INTO matches (id, game_id, rules_version, options, clock, seat_count, status, spectator_delay_steps, lobby_changed_at)
          VALUES ('01JFMADEUPMATCHBEFORE0003A', 'conquest', 1, ${sql.json({ mode: 'x' })}, ${sql.json({ turnMs: 1 })}, 4, 'waiting', 0, now())`;
        const upgrade = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0003 });
        expect(upgrade.applied).toEqual([PRESET_FAULT_TAG]);
        expect(onlyTables(await readColumns(sql), MATCH_TABLES)).toEqual(WITH_0003);
        const [row] = await sql`SELECT options, clock_preset, end_fault FROM matches WHERE id = '01JFMADEUPMATCHBEFORE0003A'`;
        expect(row).toEqual({ options: { mode: 'x' }, clock_preset: null, end_fault: null });
        const again = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0003 });
        expect(again.applied).toEqual([]);
        expect(again.records).toHaveLength(4);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upToMatches, { recursive: true, force: true });
        rmSync(upTo0003, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );
});

describe.skipIf(!baseDatabaseUrl && !isCi)('what the database refuses of a match (T007)', () => {
  let scratch: ScratchDatabase;
  let sql: postgres.Sql;
  let counter = 0;

  const OPEN = ['waiting', 'countdown', 'running'] as const;
  const STARTED = ['countdown', 'running', 'finished'] as const;
  /** Made up: no match was ever played from it. */
  const MADE_UP_SEED = '0123456789abcdef'.repeat(4);

  async function addUser(): Promise<string> {
    counter += 1;
    const id = `match-user-fixture-${counter}`;
    await sql`INSERT INTO "user" (id, name, email) VALUES (${id}, '', ${`${id}@placeholder.invalid`})`;
    return id;
  }

  /** 26 characters, as a match id is, and never the same twice in this file. */
  function nextMatchId(): string {
    counter += 1;
    return `01JFMADEUPMATCH${String(counter).padStart(11, '0')}`;
  }

  type MatchRow = Record<string, string | number | boolean | Date | postgres.Parameter | null>;

  /** A waiting room as creating one writes it; `changes` replaces fields, `omit` leaves fields out. */
  function matchRow(changes: MatchRow = {}, omit: readonly string[] = []): MatchRow {
    const row: MatchRow = {
      id: nextMatchId(),
      game_id: 'conquest',
      rules_version: 1,
      options: sql.json({}),
      clock: sql.json({ kind: 'made-up' }),
      seat_count: 4,
      status: 'waiting',
      spectator_delay_steps: 0,
      lobby_changed_at: new Date(1_800_000_000_000),
      ...changes,
    };
    for (const column of omit) delete row[column];
    return row;
  }

  async function addMatch(changes: MatchRow = {}, omit: readonly string[] = []): Promise<string> {
    const row = matchRow(changes, omit);
    await sql`INSERT INTO matches ${sql(row)}`;
    return row.id as string;
  }

  async function addSeat(matchId: string, seat: number, occupant: { user?: string; bot?: string } = {}): Promise<void> {
    await sql`INSERT INTO match_seats (match_id, seat, user_id, bot_id, joined_at)
      VALUES (${matchId}, ${seat}, ${occupant.user ?? null}, ${occupant.bot ?? null}, ${occupant.user || occupant.bot ? new Date(1_800_000_000_000) : null})`;
  }

  /** A match in `status` with two seats, a player's and a bot's. */
  async function addStartedMatch(status: string): Promise<{ matchId: string; userId: string }> {
    const userId = await addUser();
    const matchId = await addMatch({ seat_count: 2 });
    await addSeat(matchId, 0, { user: userId });
    await addSeat(matchId, 1, { bot: 'steady' });
    await sql`UPDATE matches SET status = ${status}, seed = ${MADE_UP_SEED} WHERE id = ${matchId}`;
    return { matchId, userId };
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(requireBaseUrl());
    await runMigrations({ databaseUrl: scratch.url });
    sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
  }, 20_000);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await scratch.drop();
  });

  describe('matches', () => {
    it('fills in what the model gives a default, and nothing else', async () => {
      const id = await addMatch();
      const [row] = await sql<Record<string, unknown>[]>`SELECT *, created_at <= now() AS created FROM matches WHERE id = ${id}`;
      expect(row).toMatchObject({
        options: {},
        clock: { kind: 'made-up' },
        rated: false,
        spectators_allowed: true,
        removed_user_ids: [],
        step: 0,
        created: true,
        seed: null,
        room_code: null,
        host_user_id: null,
        node_id: null,
        next_deadline_at: null,
        started_at: null,
        ended_at: null,
        end_reason: null,
        outcome: null,
        result: null,
      });
    });

    it('refuses a match without a field the model requires', async () => {
      for (const column of ['game_id', 'rules_version', 'options', 'clock', 'seat_count', 'status', 'spectator_delay_steps', 'lobby_changed_at']) {
        expect((await refusal(() => addMatch({}, [column]))).code, `without ${column}`).toBe(NOT_NULL);
        expect((await refusal(() => addMatch({ [column]: null }))).code, `${column} null`).toBe(NOT_NULL);
      }
      for (const column of ['rated', 'spectators_allowed', 'removed_user_ids', 'step', 'created_at']) {
        expect((await refusal(() => addMatch({ [column]: null }))).code, `${column} null`).toBe(NOT_NULL);
      }
    });

    it('refuses two matches with one id', async () => {
      const id = await addMatch();
      expect((await refusal(() => addMatch({ id }))).code).toBe(UNIQUE);
    });

    it('refuses a status that is not one of the five', async () => {
      for (const status of ['open', 'closed', 'started', 'Waiting', 'running ', '']) {
        expect(await refusal(() => addMatch({ status })), `"${status}"`).toEqual({ code: CHECK, constraint: 'matches_status_known' });
      }
      const id = await addMatch();
      const changed = await refusal(() => sql`UPDATE matches SET status = 'paused' WHERE id = ${id}`);
      expect(changed).toEqual({ code: CHECK, constraint: 'matches_status_known' });
      for (const status of ['waiting', 'countdown', 'running', 'finished', 'aborted']) {
        await addMatch({ status });
      }
    });

    it('refuses a seat count outside 2 to 8', async () => {
      for (const seatCount of [-1, 0, 1, 9]) {
        expect(await refusal(() => addMatch({ seat_count: seatCount })), String(seatCount)).toEqual({
          code: CHECK,
          constraint: 'matches_seat_count_range',
        });
      }
      await addMatch({ seat_count: 2 });
      await addMatch({ seat_count: 8 });
    });

    it('refuses a seed that is not 64 lower-case hex characters', async () => {
      for (const seed of ['', MADE_UP_SEED.slice(1), `${MADE_UP_SEED}0`, MADE_UP_SEED.toUpperCase(), `g${MADE_UP_SEED.slice(1)}`]) {
        expect(await refusal(() => addMatch({ seed })), `"${seed}"`).toEqual({ code: CHECK, constraint: 'matches_seed_format' });
      }
      await addMatch({ seed: MADE_UP_SEED });
    });

    it('refuses a negative step and a negative spectator delay', async () => {
      expect(await refusal(() => addMatch({ step: -1 }))).toEqual({ code: CHECK, constraint: 'matches_step_not_negative' });
      expect(await refusal(() => addMatch({ spectator_delay_steps: -1 }))).toEqual({
        code: CHECK,
        constraint: 'matches_spectator_delay_steps_not_negative',
      });
      await addMatch({ step: 40, spectator_delay_steps: 2 });
    });

    it('refuses a host who is not a user', async () => {
      expect((await refusal(() => addMatch({ host_user_id: 'no-such-user' }))).code).toBe(FOREIGN_KEY);
      await addMatch({ host_user_id: await addUser() });
    });

    it('keeps the lobby\'s removed identities as a list', async () => {
      const id = await addMatch();
      await sql`UPDATE matches SET removed_user_ids = ${['made-up-user-a', 'made-up-user-b']} WHERE id = ${id}`;
      const [row] = await sql<{ removed_user_ids: string[] }[]>`SELECT removed_user_ids FROM matches WHERE id = ${id}`;
      expect(row?.removed_user_ids).toEqual(['made-up-user-a', 'made-up-user-b']);
    });

    it('has an index on the next deadline, which recovery reads by', async () => {
      const rows = await sql<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'matches_next_deadline_at_idx'`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.indexdef).toContain('(next_deadline_at)');
    });
  });

  describe('room codes', () => {
    it('refuses two open rooms with one code, in every pair of open statuses', async () => {
      let n = 0;
      for (const first of OPEN) {
        for (const second of OPEN) {
          n += 1;
          const code = `PAR${'23456789A'.charAt(n - 1)}ED`;
          await addMatch({ status: first, room_code: code });
          expect(await refusal(() => addMatch({ status: second, room_code: code })), `${first} then ${second}`).toEqual({
            code: UNIQUE,
            constraint: 'matches_open_room_code_uidx',
          });
        }
      }
    });

    it('frees the code when the room closes, finished or aborted', async () => {
      for (const [closed, code] of [['finished', 'FREE22'], ['aborted', 'FREE33']] as const) {
        const first = await addMatch({ room_code: code });
        expect((await refusal(() => addMatch({ room_code: code }))).code).toBe(UNIQUE);
        await sql`UPDATE matches SET status = ${closed} WHERE id = ${first}`;
        // The closed room keeps its code for the record, and a new room takes the same one.
        const second = await addMatch({ room_code: code });
        const rows = await sql<{ id: string }[]>`SELECT id FROM matches WHERE room_code = ${code} ORDER BY id`;
        expect(rows.map((row) => row.id)).toEqual([first, second]);
        // Any number of closed rooms share it.
        await sql`UPDATE matches SET status = ${closed} WHERE id = ${second}`;
        await addMatch({ room_code: code });
      }
    });

    it('refuses giving a room the code of another open room, and reopening a closed room onto a taken code', async () => {
      const closed = await addMatch({ room_code: 'TAKEN2', status: 'aborted' });
      await addMatch({ room_code: 'TAKEN2' });
      const other = await addMatch({ room_code: 'TAKEN3' });
      expect(await refusal(() => sql`UPDATE matches SET room_code = 'TAKEN2' WHERE id = ${other}`)).toEqual({
        code: UNIQUE,
        constraint: 'matches_open_room_code_uidx',
      });
      expect(await refusal(() => sql`UPDATE matches SET status = 'waiting' WHERE id = ${closed}`)).toEqual({
        code: UNIQUE,
        constraint: 'matches_open_room_code_uidx',
      });
    });

    it('lets any number of open matches have no code', async () => {
      await addMatch({ room_code: null });
      await addMatch({ room_code: null });
    });

    it('refuses a code that is not 6 characters of the room alphabet', async () => {
      for (const code of ['', 'ABCDE', 'ABCDEFG', 'abcdef', 'ABCDE0', 'ABCDE1', 'ABCDEI', 'ABCDEL', 'ABCDEO', 'ABC-DE', 'ABC DE']) {
        expect(await refusal(() => addMatch({ room_code: code })), `"${code}"`).toEqual({
          code: CHECK,
          constraint: 'matches_room_code_format',
        });
      }
      await addMatch({ room_code: '29AZHJ' });
    });
  });

  describe('match_seats', () => {
    it('refuses one user on two seats of a match', async () => {
      const user = await addUser();
      const matchId = await addMatch();
      await addSeat(matchId, 0, { user });
      expect(await refusal(() => addSeat(matchId, 1, { user }))).toEqual({ code: UNIQUE, constraint: 'match_seats_match_user_uidx' });

      // Moving onto another seat by a second row is refused as well; another user's seat is not.
      const other = await addUser();
      await addSeat(matchId, 2, { user: other });
      expect(await refusal(() => sql`UPDATE match_seats SET user_id = ${user} WHERE match_id = ${matchId} AND seat = 2`)).toEqual({
        code: UNIQUE,
        constraint: 'match_seats_match_user_uidx',
      });
    });

    it('lets one user sit in two matches, one bot fill several seats, and several seats stay empty', async () => {
      const user = await addUser();
      const first = await addMatch();
      const second = await addMatch();
      await addSeat(first, 0, { user });
      await addSeat(second, 0, { user });
      await addSeat(first, 1, { bot: 'steady' });
      await addSeat(first, 2, { bot: 'steady' });
      await addSeat(second, 1);
      await addSeat(second, 2);
      expect(await sql`SELECT 1 FROM match_seats WHERE match_id IN (${first}, ${second})`).toHaveLength(6);
    });

    it('refuses a seat twice in one match', async () => {
      const matchId = await addMatch();
      await addSeat(matchId, 3, { bot: 'steady' });
      expect((await refusal(() => addSeat(matchId, 3, { bot: 'bold' }))).code).toBe(UNIQUE);
    });

    it('refuses a seat outside 0 to 7', async () => {
      const matchId = await addMatch({ seat_count: 8 });
      for (const seat of [-1, 8, 9, 100]) {
        expect(await refusal(() => addSeat(matchId, seat, { bot: 'steady' })), String(seat)).toEqual({
          code: CHECK,
          constraint: 'match_seats_seat_range',
        });
      }
      await addSeat(matchId, 0, { bot: 'steady' });
      await addSeat(matchId, 7, { bot: 'steady' });
      expect(await refusal(() => sql`UPDATE match_seats SET seat = 8 WHERE match_id = ${matchId} AND seat = 7`)).toEqual({
        code: CHECK,
        constraint: 'match_seats_seat_range',
      });
    });

    it('refuses a seat of a match that does not exist, and a seat for someone who is not a user', async () => {
      expect((await refusal(() => addSeat('01JFMADEUPMATCHNOSUCHMATCH', 0, { bot: 'steady' }))).code).toBe(FOREIGN_KEY);
      const matchId = await addMatch();
      expect((await refusal(() => addSeat(matchId, 0, { user: 'no-such-user' }))).code).toBe(FOREIGN_KEY);
    });

    it('refuses a seat held by a user and a bot at once, whatever the status', async () => {
      const user = await addUser();
      const matchId = await addMatch();
      expect(await refusal(() => addSeat(matchId, 0, { user, bot: 'steady' }))).toEqual({
        code: CHECK,
        constraint: 'match_seats_one_occupant',
      });
      await addSeat(matchId, 0, { user });
      expect(await refusal(() => sql`UPDATE match_seats SET bot_id = 'steady' WHERE match_id = ${matchId} AND seat = 0`)).toEqual({
        code: CHECK,
        constraint: 'match_seats_one_occupant',
      });
    });

    it('refuses starting a match while one of its seats has neither a user nor a bot', async () => {
      for (const status of STARTED) {
        const user = await addUser();
        const matchId = await addMatch({ seat_count: 3 });
        await addSeat(matchId, 0, { user });
        await addSeat(matchId, 1, { bot: 'steady' });
        await addSeat(matchId, 2);
        expect(await refusal(() => sql`UPDATE matches SET status = ${status} WHERE id = ${matchId}`), status).toEqual({
          code: CHECK,
          constraint: 'match_seats_occupied_once_started',
        });
        const [row] = await sql<{ status: string }[]>`SELECT status FROM matches WHERE id = ${matchId}`;
        expect(row?.status).toBe('waiting');

        // With the last seat filled it starts.
        await sql`UPDATE match_seats SET bot_id = 'steady' WHERE match_id = ${matchId} AND seat = 2`;
        await sql`UPDATE matches SET status = ${status} WHERE id = ${matchId}`;
      }
    });

    it('refuses emptying a seat, or adding an empty one, once the match has started', async () => {
      for (const status of STARTED) {
        const { matchId } = await addStartedMatch(status);
        for (const seat of [0, 1]) {
          const emptied = await refusal(() => sql`UPDATE match_seats SET user_id = NULL, bot_id = NULL WHERE match_id = ${matchId} AND seat = ${seat}`);
          expect(emptied, `${status}, seat ${seat}`).toEqual({ code: CHECK, constraint: 'match_seats_occupied_once_started' });
        }
        expect(await refusal(() => addSeat(matchId, 2)), status).toEqual({ code: CHECK, constraint: 'match_seats_occupied_once_started' });
        const rows = await sql<{ occupied: boolean }[]>`
          SELECT num_nonnulls(user_id, bot_id) = 1 AS occupied FROM match_seats WHERE match_id = ${matchId} ORDER BY seat`;
        expect(rows.map((row) => row.occupied)).toEqual([true, true]);
        // What finishing writes to a seat is not touched by the rule.
        await sql`UPDATE match_seats SET placement = 1, controller_final = 'human', missed_total = 2 WHERE match_id = ${matchId} AND seat = 0`;
      }
    });

    it('holds the rule when a start and a seat change run in two transactions at once, in either order', async () => {
      const other = postgres(scratch.url, { max: 1, onnotice: () => {} });
      /**
       * Waits until another session of this database waits for a lock, which is the moment the two
       * transactions overlap. Gives up after 3 s and goes on, so that a rule that does not wait
       * shows as a change that was accepted.
       */
      async function untilTheOtherWaits(tx: postgres.TransactionSql): Promise<void> {
        for (let attempt = 0; attempt < 150; attempt += 1) {
          const waiting = await tx`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
          if (waiting.length > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      async function addFullWaitingMatch(): Promise<string> {
        const matchId = await addMatch({ seat_count: 2 });
        await addSeat(matchId, 0, { user: await addUser() });
        await addSeat(matchId, 1, { bot: 'steady' });
        return matchId;
      }
      try {
        await other`SELECT 1`;

        // The start is not committed yet when the seat is emptied: the seat change waits for it and is refused.
        const startedFirst = await addFullWaitingMatch();
        let seatChange: Promise<Refusal> | undefined;
        await sql.begin(async (tx) => {
          await tx`UPDATE matches SET status = 'countdown' WHERE id = ${startedFirst}`;
          seatChange = refusal(() => other`UPDATE match_seats SET bot_id = NULL WHERE match_id = ${startedFirst} AND seat = 1`);
          await untilTheOtherWaits(tx);
        });
        expect(await seatChange).toEqual({ code: CHECK, constraint: 'match_seats_occupied_once_started' });

        // The emptied seat is not committed yet when the match starts: the start waits for it and is refused.
        const emptiedFirst = await addFullWaitingMatch();
        let start: Promise<Refusal> | undefined;
        await sql.begin(async (tx) => {
          await tx`UPDATE match_seats SET bot_id = NULL WHERE match_id = ${emptiedFirst} AND seat = 1`;
          start = refusal(() => other`UPDATE matches SET status = 'countdown' WHERE id = ${emptiedFirst}`);
          await untilTheOtherWaits(tx);
        });
        expect(await start).toEqual({ code: CHECK, constraint: 'match_seats_occupied_once_started' });

        const rows = await sql<{ id: string; status: string; empty: number }[]>`
          SELECT m.id, m.status, (SELECT count(*)::int FROM match_seats s WHERE s.match_id = m.id AND num_nonnulls(s.user_id, s.bot_id) <> 1) AS empty
          FROM matches m WHERE m.id IN (${startedFirst}, ${emptiedFirst})`;
        expect(rows.find((row) => row.id === startedFirst)).toMatchObject({ status: 'countdown', empty: 0 });
        expect(rows.find((row) => row.id === emptiedFirst)).toMatchObject({ status: 'waiting', empty: 1 });
      } finally {
        await other.end({ timeout: 5 });
      }
    }, 20_000);

    it('lets a waiting room have empty seats, change them, and close with them', async () => {
      const user = await addUser();
      const matchId = await addMatch();
      await addSeat(matchId, 0, { user });
      await addSeat(matchId, 1, { bot: 'steady' });
      await addSeat(matchId, 2);
      await sql`UPDATE match_seats SET bot_id = NULL WHERE match_id = ${matchId} AND seat = 1`;
      await sql`UPDATE match_seats SET user_id = NULL WHERE match_id = ${matchId} AND seat = 0`;
      await sql`UPDATE matches SET status = 'aborted' WHERE id = ${matchId}`;
      const [row] = await sql<{ status: string }[]>`SELECT status FROM matches WHERE id = ${matchId}`;
      expect(row?.status).toBe('aborted');
    });

    it('refuses a final controller and a way of leaving that the model does not name', async () => {
      const matchId = await addMatch();
      await addSeat(matchId, 0, { bot: 'steady' });
      for (const value of ['Human', 'player', '']) {
        expect(await refusal(() => sql`UPDATE match_seats SET controller_final = ${value} WHERE match_id = ${matchId}`), value).toEqual({
          code: CHECK,
          constraint: 'match_seats_controller_final_known',
        });
      }
      for (const value of ['noshow', 'left', 'timeout', '']) {
        expect(await refusal(() => sql`UPDATE match_seats SET left_how = ${value} WHERE match_id = ${matchId}`), value).toEqual({
          code: CHECK,
          constraint: 'match_seats_left_how_known',
        });
      }
      for (const value of ['human', 'autopilot', 'bot']) {
        await sql`UPDATE match_seats SET controller_final = ${value} WHERE match_id = ${matchId}`;
      }
      for (const value of ['resigned', 'forfeited', 'noShow']) {
        await sql`UPDATE match_seats SET left_how = ${value}, left_at_step = 3 WHERE match_id = ${matchId}`;
      }
    });

    it('starts a seat with no missed decisions, and refuses the count unset', async () => {
      const matchId = await addMatch();
      await addSeat(matchId, 0, { bot: 'steady' });
      const [row] = await sql<{ missed_total: number }[]>`SELECT missed_total FROM match_seats WHERE match_id = ${matchId}`;
      expect(row?.missed_total).toBe(0);
      expect((await refusal(() => sql`UPDATE match_seats SET missed_total = NULL WHERE match_id = ${matchId}`)).code).toBe(NOT_NULL);
    });
  });

  describe('match_steps', () => {
    const batch = [
      { seat: 0, action: { made: 'up' }, by: 'human' },
      { seat: 1, action: { made: 'up' }, by: 'bot' },
    ];
    const seats = [{ controller: 'human' }, { controller: 'bot' }];

    async function addStep(matchId: string, step: number): Promise<void> {
      await sql`INSERT INTO match_steps (match_id, step, batch, seats, resolved_at)
        VALUES (${matchId}, ${step}, ${sql.json(batch)}, ${sql.json(seats)}, ${new Date(1_800_000_060_000)})`;
    }

    it('refuses a step of a match that does not exist', async () => {
      expect((await refusal(() => addStep('01JFMADEUPMATCHNOSUCHMATCH', 1))).code).toBe(FOREIGN_KEY);
    });

    it('refuses a step twice, and a step before the first', async () => {
      const { matchId } = await addStartedMatch('running');
      await addStep(matchId, 1);
      await addStep(matchId, 2);
      expect((await refusal(() => addStep(matchId, 2))).code).toBe(UNIQUE);
      for (const step of [0, -1]) {
        expect(await refusal(() => addStep(matchId, step)), String(step)).toEqual({ code: CHECK, constraint: 'match_steps_step_from_one' });
      }
    });

    it('refuses a step without its batch, its seats or its time, and gives back what was stored', async () => {
      const { matchId } = await addStartedMatch('running');
      const at = new Date(1_800_000_060_000);
      expect((await refusal(() => sql`INSERT INTO match_steps (match_id, step, seats, resolved_at) VALUES (${matchId}, 1, ${sql.json(seats)}, ${at})`)).code).toBe(NOT_NULL);
      expect((await refusal(() => sql`INSERT INTO match_steps (match_id, step, batch, resolved_at) VALUES (${matchId}, 1, ${sql.json(batch)}, ${at})`)).code).toBe(NOT_NULL);
      expect((await refusal(() => sql`INSERT INTO match_steps (match_id, step, batch, seats) VALUES (${matchId}, 1, ${sql.json(batch)}, ${sql.json(seats)})`)).code).toBe(NOT_NULL);
      await addStep(matchId, 1);
      const [row] = await sql<{ batch: unknown; seats: unknown; resolved_at: Date }[]>`SELECT batch, seats, resolved_at FROM match_steps WHERE match_id = ${matchId}`;
      expect(row?.batch).toEqual(batch);
      expect(row?.seats).toEqual(seats);
      expect(row?.resolved_at.getTime()).toBe(at.getTime());
    });
  });

  describe('match_leaves', () => {
    async function addLeave(matchId: string, seat: number, how = 'resigned', step = 4): Promise<void> {
      await sql`INSERT INTO match_leaves (match_id, seat, how, step, left_at, acted)
        VALUES (${matchId}, ${seat}, ${how}, ${step}, ${new Date(1_800_000_120_000)}, true)`;
    }

    it('refuses a leave of a match that does not exist', async () => {
      expect((await refusal(() => addLeave('01JFMADEUPMATCHNOSUCHMATCH', 0))).code).toBe(FOREIGN_KEY);
    });

    it('refuses a way of leaving that is not one of the three', async () => {
      const { matchId } = await addStartedMatch('running');
      for (const how of ['noshow', 'NoShow', 'left', 'timeout', 'kicked', '']) {
        expect(await refusal(() => addLeave(matchId, 0, how)), `"${how}"`).toEqual({ code: CHECK, constraint: 'match_leaves_how_known' });
      }
      await addLeave(matchId, 0, 'resigned');
      await addLeave(matchId, 1, 'forfeited');
      await addLeave(matchId, 2, 'noShow');
    });

    it('refuses a seat outside 0 to 7, and a negative step', async () => {
      const { matchId } = await addStartedMatch('running');
      for (const seat of [-1, 8, 9]) {
        expect(await refusal(() => addLeave(matchId, seat)), String(seat)).toEqual({ code: CHECK, constraint: 'match_leaves_seat_range' });
      }
      expect(await refusal(() => addLeave(matchId, 0, 'resigned', -1))).toEqual({ code: CHECK, constraint: 'match_leaves_step_not_negative' });
      await addLeave(matchId, 0, 'noShow', 0);
      await addLeave(matchId, 7);
    });

    it('refuses a second leave of one seat, and an insert that steps aside changes nothing', async () => {
      const { matchId } = await addStartedMatch('running');
      await addLeave(matchId, 0, 'resigned', 4);
      expect((await refusal(() => addLeave(matchId, 0, 'forfeited', 9))).code).toBe(UNIQUE);
      await sql`INSERT INTO match_leaves (match_id, seat, how, step, left_at, acted)
        VALUES (${matchId}, 0, 'forfeited', 9, now(), false) ON CONFLICT DO NOTHING`;
      const rows = await sql<{ how: string; step: number; acted: boolean }[]>`SELECT how, step, acted FROM match_leaves WHERE match_id = ${matchId}`;
      expect(rows).toEqual([{ how: 'resigned', step: 4, acted: true }]);
    });

    it('refuses a leave without a field the model requires', async () => {
      const { matchId } = await addStartedMatch('running');
      const at = new Date(1_800_000_120_000);
      expect((await refusal(() => sql`INSERT INTO match_leaves (match_id, seat, step, left_at, acted) VALUES (${matchId}, 0, 1, ${at}, true)`)).code).toBe(NOT_NULL);
      expect((await refusal(() => sql`INSERT INTO match_leaves (match_id, seat, how, left_at, acted) VALUES (${matchId}, 0, 'resigned', ${at}, true)`)).code).toBe(NOT_NULL);
      expect((await refusal(() => sql`INSERT INTO match_leaves (match_id, seat, how, step, acted) VALUES (${matchId}, 0, 'resigned', 1, true)`)).code).toBe(NOT_NULL);
      expect((await refusal(() => sql`INSERT INTO match_leaves (match_id, seat, how, step, left_at) VALUES (${matchId}, 0, 'resigned', 1, ${at})`)).code).toBe(NOT_NULL);
    });
  });

  describe('match_snapshots', () => {
    async function addSnapshot(matchId: string, step: number): Promise<void> {
      await sql`INSERT INTO match_snapshots (match_id, step, host_state) VALUES (${matchId}, ${step}, '{"made":"up"}'::jsonb)`;
    }

    it('refuses a snapshot of a match that does not exist', async () => {
      expect((await refusal(() => addSnapshot('01JFMADEUPMATCHNOSUCHMATCH', 0))).code).toBe(FOREIGN_KEY);
    });

    it('refuses a snapshot twice at one step, a negative step and a snapshot without the state', async () => {
      const { matchId } = await addStartedMatch('running');
      await addSnapshot(matchId, 0);
      await addSnapshot(matchId, 25);
      expect((await refusal(() => addSnapshot(matchId, 25))).code).toBe(UNIQUE);
      expect(await refusal(() => addSnapshot(matchId, -1))).toEqual({ code: CHECK, constraint: 'match_snapshots_step_not_negative' });
      expect((await refusal(() => sql`INSERT INTO match_snapshots (match_id, step) VALUES (${matchId}, 50)`)).code).toBe(NOT_NULL);
      const rows = await sql<{ step: number; made: boolean }[]>`
        SELECT step, created_at <= now() AS made FROM match_snapshots WHERE match_id = ${matchId} ORDER BY step`;
      expect(rows).toEqual([{ step: 0, made: true }, { step: 25, made: true }]);
    });
  });

  describe('deleting', () => {
    it('refuses removing a user who holds a seat or hosts a room, and keeps both rows', async () => {
      const seated = await addUser();
      const host = await addUser();
      const matchId = await addMatch({ host_user_id: host });
      await addSeat(matchId, 0, { user: seated });
      expect((await refusal(() => sql`DELETE FROM "user" WHERE id = ${seated}`)).code).toBe(FOREIGN_KEY);
      expect((await refusal(() => sql`DELETE FROM "user" WHERE id = ${host}`)).code).toBe(FOREIGN_KEY);
      expect(await sql`SELECT 1 FROM match_seats WHERE match_id = ${matchId} AND user_id = ${seated}`).toHaveLength(1);
      expect(await sql`SELECT 1 FROM matches WHERE id = ${matchId} AND host_user_id = ${host}`).toHaveLength(1);
    });

    it('refuses removing a match that has a seat, a step, a leave or a snapshot: nothing is removed along with it', async () => {
      const at = new Date(1_800_000_060_000);
      const children: Record<string, (matchId: string) => Promise<unknown>> = {
        match_seats: (matchId) => addSeat(matchId, 0, { bot: 'steady' }),
        match_steps: (matchId) => sql`INSERT INTO match_steps (match_id, step, batch, seats, resolved_at) VALUES (${matchId}, 1, '[]'::jsonb, '[]'::jsonb, ${at})`,
        match_leaves: (matchId) => sql`INSERT INTO match_leaves (match_id, seat, how, step, left_at, acted) VALUES (${matchId}, 0, 'resigned', 1, ${at}, false)`,
        match_snapshots: (matchId) => sql`INSERT INTO match_snapshots (match_id, step, host_state) VALUES (${matchId}, 0, '{}'::jsonb)`,
      };
      for (const [table, addChild] of Object.entries(children)) {
        const matchId = await addMatch();
        await addChild(matchId);
        expect((await refusal(() => sql`DELETE FROM matches WHERE id = ${matchId}`)).code, table).toBe(FOREIGN_KEY);
        expect(await sql`SELECT 1 FROM matches WHERE id = ${matchId}`, table).toHaveLength(1);
        expect(await sql`SELECT 1 FROM ${sql(table)} WHERE match_id = ${matchId}`, table).toHaveLength(1);
      }
      // A match with nothing under it can be removed.
      const bare = await addMatch();
      await sql`DELETE FROM matches WHERE id = ${bare}`;
      expect(await sql`SELECT 1 FROM matches WHERE id = ${bare}`).toHaveLength(0);
    });
  });
});
