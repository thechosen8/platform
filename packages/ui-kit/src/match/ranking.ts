// The final ranking as rows (spec story 1, scenario 5): seats in the order of their places, seats with
// the same place sharing it. The places are the server's (`match.end`, `outcome.placements`); nothing
// is ranked here.
import { nameOf } from './seats.ts';
import type { SeatPerson } from './seats.ts';

export interface Placement {
  seat: number;
  place: number;
}

export interface RankingRow {
  seat: number;
  name: string;
  bot: boolean;
  you: boolean;
  /** The place, from 1. Rows that share a place have the same number. */
  place: number;
  /** "1st", "2nd", "3rd", "4th" and so on. */
  placeText: string;
  /** More than one seat has this place. */
  shared: boolean;
}

/** The placements of an outcome as `match.end` carries it, or null when it is not one. */
export function placementsOf(outcome: unknown): Placement[] | null {
  if (typeof outcome !== 'object' || outcome === null) return null;
  const list = (outcome as { placements?: unknown }).placements;
  if (!Array.isArray(list) || list.length === 0) return null;
  const placements: Placement[] = [];
  for (const entry of list as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { seat, place } = entry as { seat?: unknown; place?: unknown };
    if (typeof seat !== 'number' || typeof place !== 'number' || !Number.isInteger(seat) || !Number.isInteger(place) || seat < 0 || place < 1) return null;
    placements.push({ seat, place });
  }
  return placements;
}

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 4 → "4th", 11 → "11th", 22 → "22nd". */
export function ordinal(place: number): string {
  const tens = place % 100;
  if (tens >= 11 && tens <= 13) return `${place}th`;
  const suffix = ['th', 'st', 'nd', 'rd'][place % 10] ?? 'th';
  return `${place}${suffix}`;
}

/** The rows of the ranking: by place, then by seat. Equal places stay equal: 1, 2, 2, 4. */
export function rankingRows(placements: readonly Placement[], people: readonly SeatPerson[]): RankingRow[] {
  const count = new Map<number, number>();
  for (const { place } of placements) count.set(place, (count.get(place) ?? 0) + 1);
  return [...placements]
    .sort((a, b) => a.place - b.place || a.seat - b.seat)
    .map(({ seat, place }) => {
      const person = people.find((entry) => entry.seat === seat);
      return {
        seat,
        name: nameOf(people, seat),
        bot: person?.bot ?? false,
        you: person?.you ?? false,
        place,
        placeText: ordinal(place),
        shared: (count.get(place) ?? 0) > 1,
      };
    });
}
