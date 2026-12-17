// The client's own words: for each quick phrase, for each refusal code, and for the ends of a match.
// The server sends ids and codes, and English text for a developer that is never shown
// (contracts/realtime-protocol.md sections 6 and 8).
import type { QuickPhrase } from '@chosen8/protocol';
import type { ClosedReason } from './socket.ts';

/** What each quick phrase says. The id is what travels; this text is the reader's. */
export const PHRASE_TEXT: Readonly<Record<QuickPhrase, string>> = {
  gl: 'Good luck',
  wp: 'Well played',
  moment: 'One moment',
  thanks: 'Thanks',
  oops: 'Oops',
};

const REFUSALS: Readonly<Record<string, string>> = {
  NOT_RUNNING: 'The match is not running right now.',
  STALE_STEP: 'That came too late: the table has already moved on.',
  NOT_YOUR_TURN: 'It is not your turn.',
  SEAT_NOT_CONTROLLED: 'You are not in control of a seat right now.',
  ALREADY_SUBMITTED: 'You have already answered, and this answer cannot be changed.',
  INVALID_ACTION: 'That move could not be read.',
  ILLEGAL: 'That move is not allowed.',
  NOT_HOST: 'Only the host can do that.',
  NOT_SEATED: 'Take a seat first.',
  SEAT_TAKEN: 'That seat is taken.',
  SEAT_INVALID: 'There is no such seat.',
  REMOVED: 'The host removed you from this room, so you cannot take a seat in it.',
  MATCH_STARTED: 'The match has already started.',
  SEATS_EMPTY: 'Every seat must be taken before the match can start.',
  ROOM_INVALID: 'That setting is not possible for this room.',
  BOT_UNKNOWN: 'This game has no such bot.',
  SPECTATORS_OFF: 'This match is not open to spectators.',
  RATE_LIMITED: 'Slow down a little, then try again.',
  BAD_MESSAGE: 'That could not be sent.',
  DISCONNECTED: 'The connection was lost before an answer came.',
  TOO_LARGE: 'That is too large to send.',
};

/** The reader's text for a refusal code; a code this client does not know gets a general sentence. */
export function refusalText(code: string): string {
  return REFUSALS[code] ?? 'That did not work.';
}

const CLOSED: Readonly<Record<ClosedReason, string>> = {
  stopped: 'You have left this page\'s connection to the match.',
  'lobby-closed': 'This room has closed.',
  'match-ended': 'The match has ended.',
  'match-over': 'This match has ended.',
  'spectators-off': 'This match is not open to spectators.',
  'not-found': 'There is no such match.',
  unauthenticated: 'You are not signed in. Sign in or play as a guest, then open the match again.',
  refused: 'This page is not allowed to connect to the match.',
};

export function closedText(reason: ClosedReason): string {
  return CLOSED[reason];
}

/** Why a match ended without a ranking, from the reason `match.end` gave. */
export function abortedText(reason: string): string {
  if (reason === 'never-started') return 'The match ended without a result: nobody made a move.';
  if (reason === 'game-fault') return 'The match was stopped by a fault in the game. It has no result.';
  return 'The match was stopped. It has no result.';
}

/** How a ranked match ended, in a sentence; empty for a match played to its end. */
export function endedText(how: 'complete' | 'cap' | 'all-left'): string {
  if (how === 'cap') return 'The match reached its time limit and was ranked as it stood.';
  if (how === 'all-left') return 'Every player left, so the match was ranked as it stood.';
  return '';
}
