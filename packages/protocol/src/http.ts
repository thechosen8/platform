// The HTTP payloads of the room routes (contracts/realtime-protocol.md, section 1).
// Unknown keys are dropped, as in the socket's messages. `options` and a step's `action` are the game's.
//
// The replay carries 002's stored records (`MatchConfig`, `StepRecord`, `LeaveRecord`); they are written
// out here as plain schemas, like the host's messages in match.ts, and `test/engine-fit.test.ts` holds
// them against the engine's types.
import { z } from 'zod';
import { named } from './names.ts';
import { Controller, ID_MAX, LeaveHow, MAX_SEATS, MIN_SEATS, MatchEnd, ROOM_CODE_MAX, Seat, Seed, Step, TEXT_MAX, Time } from './match.ts';

/** Longest address a schema accepts (a link to a room, a socket URL). */
export const URL_MAX = 2048;

const id = () => z.string().min(1).max(ID_MAX);
const duration = () => z.int().min(0);   // whole milliseconds
const count = () => z.int().min(0);

// ---------------------------------------------------------------------------------------------------
// POST /api/rooms
// ---------------------------------------------------------------------------------------------------

export const CreateRoomRequest = named('CreateRoomRequest', z.object({
  gameId: id(),
  options: z.unknown(),
  seatCount: z.int().min(MIN_SEATS).max(MAX_SEATS),   // the game's own range is checked by the route
  clockPreset: id(),
  spectatorsAllowed: z.boolean().exactOptional(),
}));
export type CreateRoomRequest = z.infer<typeof CreateRoomRequest>;

/** `201`. The caller is seated in seat 0 as host. */
export const CreateRoomResponse = named('CreateRoomResponse', z.object({
  matchId: id(),
  code: z.string().min(1).max(ROOM_CODE_MAX),
  url: z.string().min(1).max(URL_MAX),
}));
export type CreateRoomResponse = z.infer<typeof CreateRoomResponse>;

// ---------------------------------------------------------------------------------------------------
// GET /api/rooms/:code
// ---------------------------------------------------------------------------------------------------

/** Only a room that is waiting, counting down or running is found. */
export const RoomLookupResponse = named('RoomLookupResponse', z.object({
  matchId: id(),
  gameId: id(),
  status: z.enum(['waiting', 'countdown', 'running']),
  seatsFree: z.int().min(0).max(MAX_SEATS),
  spectatorsAllowed: z.boolean(),
}));
export type RoomLookupResponse = z.infer<typeof RoomLookupResponse>;

// ---------------------------------------------------------------------------------------------------
// POST /api/matches/:id/connect
// ---------------------------------------------------------------------------------------------------

/** A single-use ticket: 32 random bytes in base64url, which is 43 characters (section 2). */
export const Ticket = named('Ticket', z.string().regex(/^[A-Za-z0-9_-]{43}$/));
export type Ticket = z.infer<typeof Ticket>;

export const ConnectResponse = named('ConnectResponse', z.object({
  url: z.string().min(1).max(URL_MAX),   // the socket URL, to be used exactly as given
  ticket: Ticket,
  expiresAt: Time,
}));
export type ConnectResponse = z.infer<typeof ConnectResponse>;

// ---------------------------------------------------------------------------------------------------
// GET /api/matches/:id/replay
// ---------------------------------------------------------------------------------------------------

export const ClockSpec = named('ClockSpec', z.object({
  turnMs: duration(),
  bankMs: duration(),
  incrementMs: duration(),
  firstTurnMs: duration().exactOptional(),
  matchCapMs: duration().exactOptional(),
}));
export type ClockSpec = z.infer<typeof ClockSpec>;

export const HostSettings = named('HostSettings', z.object({
  countdownMs: duration(),
  botBudgetMs: duration(),
  resumeMinMs: duration(),
  botReactMs: duration(),
  forfeitMissed: count(),
  forfeitOfflineMs: duration(),
  snapshotEvery: count(),
}));
export type HostSettings = z.infer<typeof HostSettings>;

/** 002's `MatchConfig`, with the seed: a replay is only given for a match that has ended. */
export const MatchConfig = named('MatchConfig', z.object({
  v: z.literal(1),
  gameId: id(),
  rulesVersion: z.int().min(1),
  seats: z.array(z.object({
    seat: Seat,
    team: z.int().min(0).nullable(),
    occupant: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('human') }),
      z.object({ kind: z.literal('bot'), bot: id() }),
    ]),
  })).max(MAX_SEATS),
  options: z.unknown(),
  clock: ClockSpec,
  seed: Seed,
  standInBot: id(),
  settings: HostSettings,
}));
export type MatchConfig = z.infer<typeof MatchConfig>;

/** 002's `SeatLedger`: the durable part of a seat, written with every step. */
export const SeatLedger = named('SeatLedger', z.object({
  seat: Seat,
  controller: Controller,
  bankMs: duration(),
  missed: count(),
  missedTotal: count(),
  hasActed: z.boolean(),
  incidents: count(),
}));
export type SeatLedger = z.infer<typeof SeatLedger>;

/** 002's `StepRecord`. Steps are numbered 1, 2, 3 without gaps. */
export const StepRecord = named('StepRecord', z.object({
  step: z.int().min(1),
  at: Time,
  batch: z.array(z.object({ seat: Seat, action: z.unknown(), by: z.enum(['player', 'bot', 'default']) })).max(MAX_SEATS),
  seats: z.array(SeatLedger).max(MAX_SEATS),
}));
export type StepRecord = z.infer<typeof StepRecord>;

/** 002's `LeaveRecord`. */
export const LeaveRecord = named('LeaveRecord', z.object({
  seat: Seat,
  how: LeaveHow,
  step: Step,
  at: Time,
  acted: z.boolean(),
}));
export type LeaveRecord = z.infer<typeof LeaveRecord>;

/** Only for a match that has ended. `end` is what `match.end` carried. */
export const ReplayResponse = named('ReplayResponse', z.object({
  config: MatchConfig,
  steps: z.array(StepRecord),   // as many as the match had
  leaves: z.array(LeaveRecord).max(MAX_SEATS),
  end: MatchEnd,
}));
export type ReplayResponse = z.infer<typeof ReplayResponse>;

// ---------------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------------

/** The fields of a room request that `ROOM_INVALID` can name. */
export const ROOM_INVALID_FIELDS = ['gameId', 'options', 'seatCount', 'clockPreset'] as const;

/** The `detail` of a `422 ROOM_INVALID`: the failing field of the request. */
export const RoomInvalidDetail = named('RoomInvalidDetail', z.object({ field: z.enum(ROOM_INVALID_FIELDS) }));
export type RoomInvalidDetail = z.infer<typeof RoomInvalidDetail>;

/**
 * The error body of the platform's routes (003, contracts/http-api.md): `{ code, message }`.
 * `code` is text, not a closed list: these routes also answer with the codes of the platform's HTTP
 * layer. The codes the room routes add are `ROOM_HTTP_ERROR_CODES` in errors.ts.
 * `detail` is what a refusal has to say beyond its code: with `ROOM_INVALID`, a `RoomInvalidDetail`.
 */
export const ErrorBody = named('ErrorBody', z.object({
  code: id(),
  message: z.string().max(TEXT_MAX),
  detail: z.unknown().optional(),
}));
export type ErrorBody = z.infer<typeof ErrorBody>;
