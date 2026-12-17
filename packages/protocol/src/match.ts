// The match realtime protocol, version 1, as schemas (contracts/realtime-protocol.md, sections 3 to 5).
//
// How to read a frame. `ClientMessage` and `ServerMessage` are unions over the whole frame, envelope and
// payload together, told apart by `t`: one `safeParse` of the parsed JSON gives a value that narrows on
// `t` to its own `d`. `readClientFrame` does that for the server and also says which command to answer
// when only the payload was wrong.
//
// Unknown keys, in the envelope, in `d` and in every object defined here, are dropped: a later version can
// add a field without breaking a reader of this one, and nothing a sender adds is passed on.
// What is the game's (`view`, `events`, `action`, `options`, `outcome`, `detail`, `mine`) is any JSON
// value and is passed through untouched; the game's own schemas check it (section 10).
//
// The match payloads are the host's types (002, match-state-machine.md section 2) written out again;
// this package imports nothing of the repository. `test/engine-fit.test.ts` holds the two together.
import { z } from 'zod';
import { SocketErrorCode } from './errors.ts';
import { named } from './names.ts';
import { QuickPhrase } from './phrases.ts';

export const PROTOCOL_VERSION = 1;
/** The subprotocol the client offers and the server selects (section 2). */
export const SUBPROTOCOL = 'chosen8.match.v1';
/** The client offers the ticket as a second subprotocol: this prefix, then the ticket. */
export const TICKET_SUBPROTOCOL_PREFIX = 'ticket.';
/** A larger inbound frame closes the connection with 1009 (section 2). */
export const MAX_FRAME_BYTES = 16 * 1024;

// Limits. A schema does a bounded amount of work on any frame: every string and every array that is the
// protocol's own has a length limit. What is the game's is not walked at all.
/** Longest identifier: a command id (section 3), a user, game, bot or match id, a handle, a preset's key. */
export const ID_MAX = 64;
/** Longest text the server or a game writes for a developer or a label: `message`, `reason`, a bot's label. */
export const TEXT_MAX = 1024;
/** Seats are 0 to 7 (002 engine contract). No list of seats is longer. */
export const MAX_SEATS = 8;
/** A table has at least two seats (002 engine contract; the lobby refuses fewer). */
export const MIN_SEATS = 2;
/** Longest room code a schema accepts. Codes are 6 characters today (research R12). */
export const ROOM_CODE_MAX = 16;

const id = () => z.string().min(1).max(ID_MAX);
const text = () => z.string().max(TEXT_MAX);

/** Chosen by the client, 1 to 64 characters; the idempotency key of a command. */
export const CommandId = named('CommandId', id());
export type CommandId = z.infer<typeof CommandId>;

/** A whole number from 0 to 7. */
export const Seat = named('Seat', z.int().min(0).max(MAX_SEATS - 1));
export type Seat = z.infer<typeof Seat>;

/** Whole epoch milliseconds on the server's clock. */
export const Time = named('Time', z.int().min(0));
export type Time = z.infer<typeof Time>;

/** Steps resolved so far; the open decision is "decision `step`". */
export const Step = named('Step', z.int().min(0));
export type Step = z.infer<typeof Step>;

const seatList = () => z.array(Seat).max(MAX_SEATS);
const team = () => z.int().min(0).nullable();
const empty = () => z.object({});

// ---------------------------------------------------------------------------------------------------
// Shared objects (section 5)
// ---------------------------------------------------------------------------------------------------

/** `visitor`: in a waiting room without a seat. */
export const Role = named('Role', z.enum(['player', 'visitor', 'spectator']));
export type Role = z.infer<typeof Role>;

/** Who this connection is. `userId` is the platform's public identifier of an identity (003). */
export const You = named('You', z.object({
  userId: id(),
  handle: id(),
  role: Role,
  seat: Seat.nullable(),
  host: z.boolean(),
  removed: z.boolean(),
}));
export type You = z.infer<typeof You>;

export const Occupant = named('Occupant', z.discriminatedUnion('kind', [
  named('HumanOccupant', z.object({ kind: z.literal('human'), userId: id(), handle: id() })),
  named('BotOccupant', z.object({ kind: z.literal('bot'), botId: id(), label: text() })),
]));
export type Occupant = z.infer<typeof Occupant>;

export const LobbyState = named('LobbyState', z.object({
  you: You,
  code: z.string().min(1).max(ROOM_CODE_MAX),
  gameId: id(),
  rulesVersion: z.int().min(1),
  seatCount: z.int().min(MIN_SEATS).max(MAX_SEATS),
  seats: z.array(z.object({ seat: Seat, occupant: Occupant.nullable(), team: team() })).max(MAX_SEATS),
  options: z.unknown(),
  clockPreset: id(),
  spectatorsAllowed: z.boolean(),
  closesAt: Time,   // when an idle room closes
}));
export type LobbyState = z.infer<typeof LobbyState>;

export const Phase = named('Phase', z.enum(['countdown', 'running', 'finished', 'aborted']));
export type Phase = z.infer<typeof Phase>;

export const Controller = named('Controller', z.enum(['human', 'autopilot', 'bot']));
export type Controller = z.infer<typeof Controller>;

export const LeaveHow = named('LeaveHow', z.enum(['resigned', 'forfeited', 'noShow']));
export type LeaveHow = z.infer<typeof LeaveHow>;

/** The host's `DecisionInfo`: the game's decision, its step, when it opened and each seat's deadlines. */
export const DecisionInfo = named('DecisionInfo', z.object({
  seats: seatList().min(1),              // who may act: ascending, no repeats
  resolveWhen: z.enum(['all', 'any']),
  revisable: z.boolean(),
  turnMs: z.int().min(0).exactOptional(),   // time for this decision instead of the clock's turn time
  step: Step,
  openedAt: Time,
  clocks: z.array(z.object({
    seat: Seat,
    turnEndsAt: Time,   // free time ends
    dueAt: Time,        // turn time and bank end
  })).max(MAX_SEATS),
}));
export type DecisionInfo = z.infer<typeof DecisionInfo>;

/** The host's `SeatInfo`. */
export const SeatInfo = named('SeatInfo', z.object({
  seat: Seat,
  controller: Controller,
  connected: z.boolean(),
  left: LeaveHow.nullable(),
}));
export type SeatInfo = z.infer<typeof SeatInfo>;

/** `match.sync`: who the connection is, who sits where, and the host's `SyncInfo` unchanged. */
export const MatchSync = named('MatchSync', z.object({
  you: You,
  gameId: id(),
  rulesVersion: z.int().min(1),
  players: z.array(z.object({ seat: Seat, occupant: Occupant, team: team() })).max(MAX_SEATS),
  phase: Phase,
  step: Step,
  view: z.unknown(),
  decision: DecisionInfo.nullable(),
  startsAt: Time.nullable(),
  seats: z.array(SeatInfo).max(MAX_SEATS),
  locked: seatList(),
  mine: z.unknown(),   // this seat's own unresolved submission; always null for a spectator
  end: z.object({ how: z.enum(['complete', 'cap', 'all-left', 'aborted']), reason: text() }).nullable(),
}));
export type MatchSync = z.infer<typeof MatchSync>;

/** The host's `step` message. */
export const MatchStep = named('MatchStep', z.object({
  step: Step,
  events: z.array(z.unknown()),   // the game's, for this viewer; as many as the game sent
  view: z.unknown(),
  decision: DecisionInfo.nullable(),
  timedOut: seatList(),
  startsAt: Time.exactOptional(),   // when the countdown ends; only on the first message of a match
}));
export type MatchStep = z.infer<typeof MatchStep>;

/** The host's `locked` message: seats that have answered the open decision, never what they answered. */
export const MatchLocked = named('MatchLocked', z.object({ step: Step, seats: seatList() }));
export type MatchLocked = z.infer<typeof MatchLocked>;

/** The match seed, public once the match has ended: 64 lower-case hex characters. */
export const Seed = named('Seed', z.string().regex(/^[0-9a-f]{64}$/));
export type Seed = z.infer<typeof Seed>;

/** What `match.end` carries, told apart by `end`. */
export const MatchEnd = named('MatchEnd', z.discriminatedUnion('end', [
  named('MatchEndRanked', z.object({
    end: z.enum(['complete', 'cap', 'all-left']),
    step: Step,
    outcome: z.unknown(),
    seed: Seed,
  })),
  named('MatchEndAborted', z.object({ end: z.literal('aborted'), reason: text() })),
]));
export type MatchEnd = z.infer<typeof MatchEnd>;

export const ChatChannel = named('ChatChannel', z.enum(['players', 'spectators']));
export type ChatChannel = z.infer<typeof ChatChannel>;

export const ErrorInfo = named('ErrorInfo', z.object({
  code: SocketErrorCode,
  message: text(),
  reason: text().exactOptional(),   // with ILLEGAL: the game's own code
  detail: z.unknown().optional(),   // with ILLEGAL: what the game said; with RATE_LIMITED: `{ retryAfterMs }`
}));
export type ErrorInfo = z.infer<typeof ErrorInfo>;

// ---------------------------------------------------------------------------------------------------
// Envelopes (section 3)
// ---------------------------------------------------------------------------------------------------

const anyPayload = () => z.looseObject({});

/** The envelope alone: what every client message has in common, whatever its `t`. */
export const ClientEnvelope = named('ClientEnvelope', z.object({ id: CommandId, t: id(), d: anyPayload() }));
export type ClientEnvelope = z.infer<typeof ClientEnvelope>;

/** The envelope alone; `re` is on `ack`, `err` and `pong`. A client that gets a `t` it does not know reads this and ignores the message. */
export const ServerEnvelope = named('ServerEnvelope', z.object({ t: id(), re: CommandId.exactOptional(), now: Time, d: anyPayload() }));
export type ServerEnvelope = z.infer<typeof ServerEnvelope>;

function clientMessage<T extends string, D extends z.ZodType>(name: string, t: T, d: D) {
  return named(name, z.object({ id: CommandId, t: z.literal(t), d }));
}

/**
 * A server message that answers no command and so carries no `re` (section 3: `re` is on `ack`, `err`
 * and `pong` only). `now` is the server's time when the message was sent.
 */
function serverMessage<T extends string, D extends z.ZodType>(name: string, t: T, d: D) {
  return named(name, z.object({ t: z.literal(t), now: Time, d }));
}

// ---------------------------------------------------------------------------------------------------
// Client to server (section 4)
// ---------------------------------------------------------------------------------------------------

export const ClientSync = clientMessage('ClientSync', 'sync', empty());
export const ClientLobbySeat = clientMessage('ClientLobbySeat', 'lobby.seat', z.object({ seat: Seat }));
export const ClientLobbyLeave = clientMessage('ClientLobbyLeave', 'lobby.leave', empty());
/** `botId` is a key of the game's bots to fill the seat, or `null` to clear a bot seat. */
export const ClientLobbyBot = clientMessage('ClientLobbyBot', 'lobby.bot', z.object({ seat: Seat, botId: id().nullable() }));
export const ClientLobbyRemove = clientMessage('ClientLobbyRemove', 'lobby.remove', z.object({ userId: id() }));
export const ClientLobbySettings = clientMessage('ClientLobbySettings', 'lobby.settings', z.object({
  options: z.unknown().optional(),
  clockPreset: id().exactOptional(),
  spectatorsAllowed: z.boolean().exactOptional(),
}));
export const ClientStart = clientMessage('ClientStart', 'start', empty());
/** The host's `submit`. There is no seat here: the seat is the connection's. */
export const ClientAct = clientMessage('ClientAct', 'act', z.object({ step: Step, action: z.unknown() }));
export const ClientResign = clientMessage('ClientResign', 'resign', empty());
export const ClientReclaim = clientMessage('ClientReclaim', 'reclaim', empty());
export const ClientChatSend = clientMessage('ClientChatSend', 'chat.send', z.object({ channel: ChatChannel, phrase: QuickPhrase }));
/** `t0` is the client's own clock, in any unit it likes; `pong` echoes it. */
export const ClientPing = clientMessage('ClientPing', 'ping', z.object({ t0: z.number() }));

export const ClientMessage = named('ClientMessage', z.discriminatedUnion('t', [
  ClientSync, ClientLobbySeat, ClientLobbyLeave, ClientLobbyBot, ClientLobbyRemove, ClientLobbySettings,
  ClientStart, ClientAct, ClientResign, ClientReclaim, ClientChatSend, ClientPing,
]));
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ClientMessageType = ClientMessage['t'];
/** One client message by its `t`. */
export type ClientMessageOf<T extends ClientMessageType> = Extract<ClientMessage, { t: T }>;

/** Every `t` a client can send, in the order of section 4. */
export const CLIENT_MESSAGE_TYPES: readonly ClientMessageType[] = ClientMessage.options.map((option) => option.shape.t.value);

// ---------------------------------------------------------------------------------------------------
// Server to client (section 5)
// ---------------------------------------------------------------------------------------------------

/** The command named by `re` was accepted. An `ack` always names its command. */
export const ServerAck = named('ServerAck', z.object({ t: z.literal('ack'), re: CommandId, now: Time, d: empty() }));
/** The command named by `re` was refused. Without `re`: a frame whose envelope could not be read. */
export const ServerErr = named('ServerErr', z.object({ t: z.literal('err'), re: CommandId.exactOptional(), now: Time, d: ErrorInfo }));
export const ServerLobbyState = serverMessage('ServerLobbyState', 'lobby.state', LobbyState);
/** The room closed without a match; the connection is then closed with 1000. */
export const ServerLobbyClosed = serverMessage('ServerLobbyClosed', 'lobby.closed', z.object({ reason: z.enum(['empty', 'idle']) }));
export const ServerMatchSync = serverMessage('ServerMatchSync', 'match.sync', MatchSync);
export const ServerMatchStep = serverMessage('ServerMatchStep', 'match.step', MatchStep);
export const ServerMatchLocked = serverMessage('ServerMatchLocked', 'match.locked', MatchLocked);
export const ServerMatchSeat = serverMessage('ServerMatchSeat', 'match.seat', SeatInfo);
export const ServerMatchEnd = serverMessage('ServerMatchEnd', 'match.end', MatchEnd);
/** `from.seat` is `null` for a spectator. */
export const ServerChatMsg = serverMessage('ServerChatMsg', 'chat.msg', z.object({
  channel: ChatChannel,
  from: z.object({ seat: Seat.nullable(), handle: id() }),
  phrase: QuickPhrase,
  at: Time,
}));
/** The one answer to the `ping` named by `re` (a `ping` gets no `ack`), echoing its `t0`; `now` is the server's time. */
export const ServerPong = named('ServerPong', z.object({ t: z.literal('pong'), re: CommandId, now: Time, d: z.object({ t0: z.number() }) }));

export const ServerMessage = named('ServerMessage', z.discriminatedUnion('t', [
  ServerAck, ServerErr, ServerLobbyState, ServerLobbyClosed, ServerMatchSync, ServerMatchStep,
  ServerMatchLocked, ServerMatchSeat, ServerMatchEnd, ServerChatMsg, ServerPong,
]));
export type ServerMessage = z.infer<typeof ServerMessage>;
export type ServerMessageType = ServerMessage['t'];
/** One server message by its `t`. */
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { t: T }>;

/** Every `t` the server can send, in the order of section 5. */
export const SERVER_MESSAGE_TYPES: readonly ServerMessageType[] = ServerMessage.options.map((option) => option.shape.t.value);

// ---------------------------------------------------------------------------------------------------
// Reading an inbound frame
// ---------------------------------------------------------------------------------------------------

/**
 * What the server found in a frame's parsed JSON.
 * - `ok`: the message, narrowed by `t`.
 * - not `ok`, with `id`: the frame is a JSON object with a usable `id` (text of 1 to 64 characters);
 *   whatever else is wrong with it (no `t`, an unknown `t`, no `d`, a `d` that fails its schema), the
 *   answer is `err BAD_MESSAGE` with `re` set to `id` (section 3).
 * - not `ok`, without `id`: there is no `id` to answer; the answer is `err BAD_MESSAGE` without `re`.
 */
export type ClientFrame =
  | { ok: true; message: ClientMessage }
  | { ok: false; id?: CommandId };

/** Reads one inbound frame, already parsed as JSON. Never throws. */
export function readClientFrame(value: unknown): ClientFrame {
  const message = ClientMessage.safeParse(value);
  if (message.success) return { ok: true, message: message.data };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false };
  const id = CommandId.safeParse((value as { id?: unknown }).id);
  return id.success ? { ok: false, id: id.data } : { ok: false };
}
