import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { user } from './auth.ts';

// The match tables of live play (specs/004-live-play/data-model.md): a room and its match, its
// seats, and what the match host writes ahead of every message: steps, leaves and snapshots.
//
// The JSON columns hold shapes of the engine (specs/002-engine-core/data-model.md). This package
// does not import the engine, so they are `unknown` here and typed by the server's persistence.
//
// Nothing here is removed along with something else: no reference cascades. A `user` row is never
// removed (deletion makes a tombstone, 003 research R7), and a match with anything under it is a
// record that later features settle and replay from, so a delete that reaches either is refused.
//
// One rule needs two tables and is therefore not a check below but a pair of triggers, written by
// hand at the end of the migration (`drizzle/0002_matches.sql`): once a match is in `countdown`,
// `running` or `finished`, every seat row of it has exactly one of `user_id` and `bot_id`. The
// generator does not know triggers; a later migration that changes that rule writes its own SQL.
//
// `seed`, `result`, `end_fault` and `match_snapshots.host_state` hold what no client may see while a
// match runs (`end_fault` not even after it).
// Never read them into a log line, an error body or a type a route could send.

const at = (name: string) => timestamp(name, { withTimezone: true });

/** The ways a seat is left (002 `LeaveRecord.how`), as SQL for the two checks that name them. */
const LEAVE_WAYS = sql.raw(`'resigned', 'forfeited', 'noShow'`);

export const matches = pgTable(
  'matches',
  {
    /** A 26-character ULID from `packages/platform/src/ids.ts` (research R16). */
    id: text('id').primaryKey(),
    gameId: text('game_id').notNull(),
    /** The frozen rules version the match runs under: the game's newest when the room is made. */
    rulesVersion: integer('rules_version').notNull(),
    /** Always false at this milestone (FR-007). */
    rated: boolean('rated').default(false).notNull(),
    /** The output of the game's options schema. */
    options: jsonb('options').notNull(),
    /** The full 002 `ClockSpec`, copied from the preset. */
    clock: jsonb('clock').notNull(),
    /**
     * The key of the game's clock preset the lobby chose (`LobbyState.clockPreset`); two presets may
     * share a clock, so `clock` alone does not name it. Null only for rows made before migration 0003.
     */
    clockPreset: text('clock_preset'),
    /** 2 to 8 here; the game's own limits are the lobby's to hold. */
    seatCount: smallint('seat_count').notNull(),
    /** 64 lower-case hex characters, set at the start. Secret until the status is `finished`. */
    seed: text('seed'),
    /** `waiting`, `countdown`, `running`, `finished` or `aborted`. No default: the writer says which. */
    status: text('status').notNull(),
    /** 6 characters of the room alphabet; unique among open rooms through the index below (research R12). */
    roomCode: text('room_code'),
    /** The current lobby host; null once the room is empty. */
    hostUserId: text('host_user_id').references(() => user.id),
    spectatorsAllowed: boolean('spectators_allowed').default(true).notNull(),
    /** 0 for a private unrated match, 2 for a rated one (FR-025). No default: the writer says which. */
    spectatorDelaySteps: smallint('spectator_delay_steps').notNull(),
    /** Identities the host removed from the lobby (FR-004). Not references: a list, in order. */
    removedUserIds: text('removed_user_ids').array().default(sql`'{}'::text[]`).notNull(),
    /** The last lobby change; a waiting room closes 30 minutes after it (FR-006), also across a restart. */
    lobbyChangedAt: at('lobby_changed_at').notNull(),
    /** The process running the room; mirrors the Redis lease, for inspection. */
    nodeId: text('node_id'),
    nextDeadlineAt: at('next_deadline_at'),
    /** The last resolved step. */
    step: integer('step').default(0).notNull(),
    createdAt: at('created_at').defaultNow().notNull(),
    startedAt: at('started_at'),
    endedAt: at('ended_at'),
    /** The host's end kind for a finished match, the abort reason for an aborted one. */
    endReason: text('end_reason'),
    /** 002 `Outcome` with the final placements. */
    outcome: jsonb('outcome'),
    /** 002 `MatchResult`, written once with the status. Server-only: it contains the seed. */
    result: jsonb('result'),
    /**
     * For a match aborted with `game-fault`: the host's `GameFault`, `{ fn, message }` (002 host
     * contract, section 14), written once with the status. Server-only: the message can quote hidden
     * state, so no route and no log reads it.
     */
    endFault: jsonb('end_fault'),
  },
  (table) => [
    // A code belongs to one room for as long as the room is open: while it waits and while its
    // match is played, so the room link keeps working for spectators. A closed room keeps its code
    // for the record and no longer holds it.
    uniqueIndex('matches_open_room_code_uidx')
      .on(table.roomCode)
      .where(sql`${table.status} IN ('waiting', 'countdown', 'running')`),
    // Recovery, and later slow-pace play, read matches by their next deadline.
    index('matches_next_deadline_at_idx').on(table.nextDeadlineAt),
    check('matches_status_known', sql`${table.status} IN ('waiting', 'countdown', 'running', 'finished', 'aborted')`),
    check('matches_seat_count_range', sql`${table.seatCount} BETWEEN 2 AND 8`),
    check('matches_seed_format', sql`${table.seed} ~ '^[0-9a-f]{64}$'`),
    // The same alphabet as ROOM_CODE_ALPHABET in packages/platform: 2 to 9 and A to Z without I, L and O.
    check('matches_room_code_format', sql`${table.roomCode} ~ '^[2-9A-HJKMNP-Z]{6}$'`),
    check('matches_step_not_negative', sql`${table.step} >= 0`),
    check('matches_spectator_delay_steps_not_negative', sql`${table.spectatorDelaySteps} >= 0`),
  ],
);

/**
 * One row per seat of a match. Before the start a row may be empty (neither a user nor a bot), as
 * a seat of the lobby may be; once the match has started every row has exactly one (the triggers
 * of the migration).
 */
export const matchSeats = pgTable(
  'match_seats',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    /** 0 to 7. */
    seat: smallint('seat').notNull(),
    userId: text('user_id').references(() => user.id),
    /** The key of the bot in the game's registry entry. */
    botId: text('bot_id'),
    /** The seat's team at a table with teams. */
    team: smallint('team'),
    /** When the occupant sat down; hosting passes to the earliest (FR-006). Null for an empty seat. */
    joinedAt: at('joined_at'),
    /** `human`, `autopilot` or `bot`; set at the finish. */
    controllerFinal: text('controller_final'),
    /** `resigned`, `forfeited` or `noShow`; copied from `match_leaves` at the finish. */
    leftHow: text('left_how'),
    /** Copied from `match_leaves` at the finish. */
    leftAtStep: integer('left_at_step'),
    /** From the final seat ledger. */
    missedTotal: integer('missed_total').default(0).notNull(),
    /** Set at the finish. */
    placement: smallint('placement'),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.seat] }),
    // One identity holds at most one seat of a match.
    uniqueIndex('match_seats_match_user_uidx')
      .on(table.matchId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    check('match_seats_seat_range', sql`${table.seat} BETWEEN 0 AND 7`),
    // Never both, whatever the status. That a started match has no empty seat is the triggers'.
    check('match_seats_one_occupant', sql`num_nonnulls(${table.userId}, ${table.botId}) <= 1`),
    check('match_seats_controller_final_known', sql`${table.controllerFinal} IN ('human', 'autopilot', 'bot')`),
    check('match_seats_left_how_known', sql`${table.leftHow} IN (${LEAVE_WAYS})`),
  ],
);

/** 002 `StepRecord`: inserted before the step is sent to anyone (FR-013). */
export const matchSteps = pgTable(
  'match_steps',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    /** From 1. That the steps have no gap is the writer's to hold (`persistStep`). */
    step: integer('step').notNull(),
    /** `{ seat, action, by }` in ascending seat order. */
    batch: jsonb('batch').notNull(),
    /** Every seat's ledger after the step; recovery takes seat state from here. */
    seats: jsonb('seats').notNull(),
    /** 002 `StepRecord.at`. */
    resolvedAt: at('resolved_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.step] }),
    check('match_steps_step_from_one', sql`${table.step} >= 1`),
  ],
);

/** 002 `LeaveRecord`: a seat is left at most once, which the primary key holds. */
export const matchLeaves = pgTable(
  'match_leaves',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    /** 0 to 7. */
    seat: smallint('seat').notNull(),
    /** `resigned`, `forfeited` or `noShow`. */
    how: text('how').notNull(),
    /** Steps resolved when the player left. */
    step: integer('step').notNull(),
    leftAt: at('left_at').notNull(),
    /** The player had had a submission of their own accepted by then (002 `Leave.acted`). */
    acted: boolean('acted').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.seat] }),
    check('match_leaves_seat_range', sql`${table.seat} BETWEEN 0 AND 7`),
    check('match_leaves_how_known', sql`${table.how} IN (${LEAVE_WAYS})`),
    check('match_leaves_step_not_negative', sql`${table.step} >= 0`),
  ],
);

/**
 * 002 `HostState` with no open decision, at step 0 and every 25. It contains the seed and hidden
 * state: no client-facing query reads this table while the match runs.
 */
export const matchSnapshots = pgTable(
  'match_snapshots',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    step: integer('step').notNull(),
    hostState: jsonb('host_state').notNull(),
    createdAt: at('created_at').defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.step] }),
    check('match_snapshots_step_not_negative', sql`${table.step} >= 0`),
  ],
);
