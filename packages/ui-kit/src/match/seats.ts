// How a seat is shown: by its occupant's name, by a symbol and a colour of its own, and by its state in
// words. Colour never stands alone (constitution VIII; spec FR-005, FR-030): the symbol has its own
// shape for each seat, and a bot is always named by the word "Bot".
//
// The symbols are drawn here, as one path each on a 24 by 24 grid: plain shapes, no library.
import type { MatchSync, SeatInfo, You } from '@chosen8/protocol';
import { AVATAR_PALETTE } from '../avatar/palette.ts';

export interface SeatMark {
  /** The shape's name, for a text alternative. */
  readonly name: string;
  /** The path of the shape, filled with the even-odd rule. */
  readonly path: string;
  /** The colour behind the shape; the shape itself is white. Each has a contrast of 4.5 or more against white. */
  readonly colour: string;
}

const SHAPES: readonly (readonly [string, string])[] = [
  ['Circle', 'M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14z'],
  ['Square', 'M6 6h12v12H6z'],
  ['Triangle', 'M12 4.5l8 14H4z'],
  ['Diamond', 'M12 3.5l8.5 8.5L12 20.5L3.5 12z'],
  ['Cross', 'M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z'],
  ['Hexagon', 'M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z'],
  ['Ring', 'M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zm0 4.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7z'],
  ['Bars', 'M5 6h14v4.5H5zm0 7.5h14V18H5z'],
];

/** One mark for each of the eight seats: a shape and a colour, both its own. */
export const SEAT_MARKS: readonly SeatMark[] = SHAPES.map(([name, path], seat) => ({
  name,
  path,
  colour: AVATAR_PALETTE[seat]!.background,
}));

export function seatMark(seat: number): SeatMark {
  return SEAT_MARKS[((seat % SEAT_MARKS.length) + SEAT_MARKS.length) % SEAT_MARKS.length]!;
}

/** Seats are numbered from 1 for a reader. */
export function seatNumber(seat: number): string {
  return `Seat ${seat + 1}`;
}

/** Who sits in a seat, as the match page names them. */
export interface SeatPerson {
  seat: number;
  /** A player's handle, or a bot's label. */
  name: string;
  /** The seat's occupant is a bot the lobby put there. */
  bot: boolean;
  team: number | null;
  /** This connection's own seat. */
  you: boolean;
}

/** The people of a match from `players` (fixed for the match) and who this connection is. */
export function peopleOf(players: MatchSync['players'], you: You | null): SeatPerson[] {
  const own = you?.role === 'player' ? you.seat : null;
  return [...players]
    .sort((a, b) => a.seat - b.seat)
    .map(({ seat, occupant, team }) => ({
      seat,
      name: occupant.kind === 'human' ? occupant.handle : occupant.label,
      bot: occupant.kind === 'bot',
      team,
      you: seat === own,
    }));
}

/** The name of a seat's occupant, or the seat's number when nobody is known for it. */
export function nameOf(people: readonly SeatPerson[], seat: number): string {
  return people.find((person) => person.seat === seat)?.name ?? seatNumber(seat);
}

/** What a seat is doing, in one of four states (spec FR-016; story 4). */
export type Standing = 'playing' | 'autopilot' | 'bot' | 'left';

export interface SeatStanding {
  state: Standing;
  /** The state's word, shown beside its icon. */
  word: string;
  /** More about it, in words; empty when the word says it all. */
  detail: string;
}

const LEFT_DETAIL = {
  resigned: 'resigned; a bot plays this seat',
  forfeited: 'away too long; a bot plays this seat',
  noShow: 'did not start; a bot plays this seat',
} as const;

/** A seat's state from its occupant and the host's `SeatInfo`. */
export function standingOf(person: SeatPerson, info: SeatInfo | undefined): SeatStanding {
  if (person.bot) return { state: 'bot', word: 'Bot', detail: '' };
  if (info === undefined) return { state: 'playing', word: 'Playing', detail: '' };
  if (info.left !== null) return { state: 'left', word: 'Left', detail: LEFT_DETAIL[info.left] };
  if (info.controller === 'autopilot') return { state: 'autopilot', word: 'Autopilot', detail: 'a stand-in answers until the player is back' };
  // A seat the host gave to a bot without a leave record is still a bot's.
  if (info.controller === 'bot') return { state: 'bot', word: 'Bot', detail: '' };
  return { state: 'playing', word: 'Playing', detail: info.connected ? '' : 'not connected' };
}
