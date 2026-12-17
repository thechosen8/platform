// Refbid's types, constants and the two hand-written schemas (games/refbid/RULES.md).
// Everything here is plain JSON (engine contract, section 3). A rules package imports only the engine,
// so the schemas are small objects of the engine's Standard Schema shape, not a schema library's.

import type { Seat, StandardSchemaV1 } from '@chosen8/engine';

/** Bid cards per seat, prize cards and rounds: thirteen of each (R2, R3, R12). */
export const CARDS = 13;

export type RefbidVariant = 'sealed' | 'sequential';

export interface RefbidOptions {
  variant: RefbidVariant;   // how a round's bids are collected (R9, R10)
  teams: boolean;           // whether seats play in teams (R14)
}

/** What a seat submits: the value of the card it bids. */
export interface RefbidAction { bid: number }

/** A finished round, public from its reveal on (R6). */
export interface RoundResult {
  prize: number;
  bids: number[];          // by seat
  winner: Seat | null;     // null: every bid was matched (R8)
}

/** The full state of a match. It holds secrets: `deck`, `hands` and `bids`. */
export interface RefbidState {
  options: RefbidOptions;
  teams: (number | null)[];    // by seat; all null without teams
  deck: number[];              // prizes still face down, the next one first. Hidden from everyone.
  prize: number | null;        // the prize face up now; null once the match is over
  hands: number[][];           // by seat, ascending. A seat sees only its own.
  scores: number[];            // by seat
  firstBidder: Seat | null;    // sequential: the current round's first bidder; null in the sealed variant
  bids: (number | null)[];     // by seat. Sequential: this round's face-down bids. Sealed: always null,
                               // because a sealed round's bids exist only inside its one step.
  rounds: RoundResult[];       // finished rounds, oldest first
}

/** What one viewer sees (R16). */
export interface RefbidView {
  seat: Seat | null;           // the seat this view is of; null for a spectator and the omniscient viewer
  options: RefbidOptions;
  teams: (number | null)[];
  scores: number[];
  round: number;               // the round being played, from 1; 14 once the match is over
  over: boolean;
  prize: number | null;
  deckSize: number;            // prizes still face down
  firstBidder: Seat | null;
  nextBidder: Seat | null;     // sequential: whose turn it is; null in the sealed variant and at the end
  handSizes: number[];         // by seat
  hasBid: boolean[];           // by seat. Sequential: has bid in this round. Sealed: always false
                               // (who has submitted in a sealed round is the host's to tell).
  rounds: RoundResult[];
  hand: number[] | null;       // the viewer's own hand, ascending; null without a seat
  ownBid: number | null;       // sequential: the viewer's own face-down bid of this round
  secrets: { hands: number[][]; bids: (number | null)[]; deck: number[] } | null;   // omniscient only
}

/** One thing that happened in a step. `card` goes to the bidder alone; the others go to all. */
export type RefbidEvent =
  | { type: 'bid'; seat: Seat }                    // sequential: a seat has placed a bid face down
  | { type: 'card'; seat: Seat; card: number }     // sequential: which card that was
  | { type: 'reveal'; round: number; prize: number; bids: number[]; winner: Seat | null; scores: number[] }
  | { type: 'prize'; round: number; prize: number };   // the next round's prize is turned up

/** What a match leaves behind for one seat, for badges and statistics. It describes the seat, not its side. */
export interface RefbidFacts {
  score: number;             // the seat's own score
  prizes: number[];          // the prizes it won, in the order of the rounds
  matchedRounds: number[];   // the rounds, counted from 1, in which another seat bid the same value
}

/** Refbid's choice for the engine's six types. */
export interface RefbidTypes {
  state: RefbidState;
  action: RefbidAction;
  view: RefbidView;
  event: RefbidEvent;
  options: RefbidOptions;
  facts: RefbidFacts;
}

/** Why `validate` refused a bid. */
export type RefbidRefusal = 'BAD_ACTION' | 'NO_SUCH_CARD' | 'CARD_PLAYED' | 'NOT_YOUR_TURN' | 'MATCH_OVER' | 'NOT_SEATED';

/**
 * The bid of a value shaped `{ bid: whole number }`, or null for anything else. It reads only an own
 * `bid` property, and never throws, whatever it is given.
 */
export function bidOf(value: unknown): number | null {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, 'bid')) return null;
    const bid: unknown = (value as { bid: unknown }).bid;
    return typeof bid === 'number' && Number.isSafeInteger(bid) ? bid + 0 : null;   // `+ 0` turns -0 into 0
  } catch {
    return null;
  }
}

function schema<T>(parse: (value: unknown) => StandardSchemaV1.Result<T>): StandardSchemaV1<unknown, T> {
  return { '~standard': { version: 1, vendor: 'refbid', validate: parse } };
}

/**
 * The shape of an action: `{ bid: whole number }`. The output is a new object with that one field.
 * Whether the number names a card the seat holds is for `validate`, which has the seat's view.
 */
export const actionSchema: StandardSchemaV1<unknown, RefbidAction> = schema((value) => {
  const bid = bidOf(value);
  return bid === null ? { issues: [{ message: 'Expected { bid: whole number }.', path: ['bid'] }] } : { value: { bid } };
});

/** The options: `{ variant: 'sealed' | 'sequential', teams: boolean }`. The output holds those two fields only. */
export const optionsSchema: StandardSchemaV1<unknown, RefbidOptions> = schema((value) => {
  try {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const variant: unknown = Object.hasOwn(value, 'variant') ? (value as { variant: unknown }).variant : undefined;
      const teams: unknown = Object.hasOwn(value, 'teams') ? (value as { teams: unknown }).teams : undefined;
      if (variant !== 'sealed' && variant !== 'sequential') {
        return { issues: [{ message: "Expected variant to be 'sealed' or 'sequential'.", path: ['variant'] }] };
      }
      if (typeof teams !== 'boolean') return { issues: [{ message: 'Expected teams to be true or false.', path: ['teams'] }] };
      return { value: { variant, teams } };
    }
  } catch {
    // A value that cannot even be read is refused like any other.
  }
  return { issues: [{ message: "Expected { variant: 'sealed' | 'sequential', teams: boolean }." }] };
});
