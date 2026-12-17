// Error codes of protocol version 1 (contracts/realtime-protocol.md, sections 1 and 6).
// `message` beside a code is English text for a developer; a client shows its own text for the code.
import { z } from 'zod';
import { named } from './names.ts';

/** The host's `ReplyCode`s (002, match-state-machine.md section 2), passed on unchanged. */
export const HOST_REPLY_CODES = [
  'NOT_RUNNING',           // the match is in its countdown or has ended
  'STALE_STEP',            // `act.step` is not the current step
  'NOT_YOUR_TURN',         // the seat is not in the current decision
  'SEAT_NOT_CONTROLLED',   // the seat is on autopilot or a bot's, or the connection holds no seat
  'ALREADY_SUBMITTED',     // the seat has answered a decision that is not revisable
  'INVALID_ACTION',        // the action failed the game's action schema, or the game's `validate` threw
  'ILLEGAL',               // refused by the game's `validate`: `reason` is the game's code, `detail` what it said
] as const;

/** Lobby refusals. `MATCH_STARTED` answers every lobby command once the match has started. */
export const LOBBY_ERROR_CODES = [
  'NOT_HOST', 'NOT_SEATED', 'SEAT_TAKEN', 'SEAT_INVALID', 'REMOVED', 'MATCH_STARTED', 'SEATS_EMPTY', 'ROOM_INVALID', 'BOT_UNKNOWN',
] as const;

/** Every code an `err` message can carry (section 6), in the order of the contract's table. */
export const SOCKET_ERROR_CODES = [
  ...HOST_REPLY_CODES,
  ...LOBBY_ERROR_CODES,
  'SPECTATORS_OFF',   // spectating is not allowed here
  'RATE_LIMITED',     // too many commands or chat messages; `detail.retryAfterMs` says when to try again
  'BAD_MESSAGE',      // unknown `t`, or a `d` that fails the message's schema
] as const;

/**
 * The codes the room routes answer with (section 1), beside those of the platform's HTTP layer (003):
 * a caller without a session gets 003's `UNAUTHENTICATED`, which is not a code of these routes.
 */
export const ROOM_HTTP_ERROR_CODES = [
  'ROOM_INVALID', 'RATE_LIMITED', 'ROOM_NOT_FOUND', 'MATCH_NOT_FOUND', 'SPECTATORS_OFF', 'MATCH_OVER', 'MATCH_RUNNING',
] as const;

export const HostReplyCode = named('HostReplyCode', z.enum(HOST_REPLY_CODES));
export type HostReplyCode = z.infer<typeof HostReplyCode>;

export const LobbyErrorCode = z.enum(LOBBY_ERROR_CODES);
export type LobbyErrorCode = z.infer<typeof LobbyErrorCode>;

export const SocketErrorCode = named('SocketErrorCode', z.enum(SOCKET_ERROR_CODES));
export type SocketErrorCode = z.infer<typeof SocketErrorCode>;

export const RoomHttpErrorCode = named('RoomHttpErrorCode', z.enum(ROOM_HTTP_ERROR_CODES));
export type RoomHttpErrorCode = z.infer<typeof RoomHttpErrorCode>;
