// Placements: what a valid outcome is (engine contract, section 8) and how the host turns the game's
// ranking into the final one when players have left (host contract, section 9, rules 2 to 5).
// Pure, like everything in the engine.

import type { MatchConfig, Outcome, Placement, Seat, SeatSetup, Verdict } from './contract.ts';

/** Why `checkOutcome` refused an outcome. Each comes with a `detail` naming the seats concerned. */
export type OutcomeFault =
  | 'OUTCOME_SHAPE'    // not `{ placements: { seat, place }[], reason: string }` with whole places from 1 up
  | 'OUTCOME_SEATS'    // not exactly one placement per seat of the match
  | 'OUTCOME_TEAMS'    // teammates with different places
  | 'OUTCOME_PLACES';  // a place that is not 1 plus the number of seats placed strictly better

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refuse(code: OutcomeFault, detail: unknown): Verdict {
  return { ok: false, code, detail };
}

/**
 * Tests an outcome against the seats of its match. Valid means: exactly one placement per seat;
 * places are 1-based and a seat's place is 1 plus the number of seats placed strictly better, so tied
 * seats share a place (1, 2, 2, 4); teammates share a place. The order of the placements is free.
 *
 * It never throws, whatever a game returned: the host runs it on every outcome it uses.
 */
export function checkOutcome(outcome: Outcome, seats: readonly SeatSetup[]): Verdict {
  const given: unknown = outcome;
  if (!isRecord(given) || !Array.isArray(given['placements']) || typeof given['reason'] !== 'string') {
    return refuse('OUTCOME_SHAPE', { expected: '{ placements: { seat, place }[], reason: string }' });
  }
  const placements: unknown[] = given['placements'];

  const placeOf = new Map<Seat, number>();
  const repeated: Seat[] = [];
  for (let index = 0; index < placements.length; index++) {
    const entry = placements[index];
    if (!isRecord(entry)) return refuse('OUTCOME_SHAPE', { index });
    const seat = entry['seat'];
    const place = entry['place'];
    if (typeof seat !== 'number' || !Number.isInteger(seat) || typeof place !== 'number' || !Number.isInteger(place) || place < 1) {
      return refuse('OUTCOME_SHAPE', { index });
    }
    if (placeOf.has(seat)) repeated.push(seat);
    else placeOf.set(seat, place);
  }

  const known = new Set(seats.map((s) => s.seat));
  const missing = seats.map((s) => s.seat).filter((seat) => !placeOf.has(seat));
  const unknown = [...placeOf.keys()].filter((seat) => !known.has(seat));
  if (missing.length > 0 || unknown.length > 0 || repeated.length > 0) {
    return refuse('OUTCOME_SEATS', { missing, unknown, repeated });
  }

  const teamPlace = new Map<number, { seat: Seat; place: number }>();
  for (const { seat, team } of seats) {
    if (team === null) continue;
    const place = placeOf.get(seat)!;
    const first = teamPlace.get(team);
    if (first === undefined) teamPlace.set(team, { seat, place });
    else if (first.place !== place) return refuse('OUTCOME_TEAMS', { team, seats: [first.seat, seat] });
  }

  for (const { seat } of seats) {
    const place = placeOf.get(seat)!;
    let better = 0;
    for (const other of placeOf.values()) if (other < place) better++;
    if (place !== better + 1) return refuse('OUTCOME_PLACES', { seat, place, expected: better + 1 });
  }
  return { ok: true };
}

/**
 * The final placements of a match (host contract, section 9, rules 2 to 5).
 *
 * - Sides: with teams each team is a side; a seat without a team is a side of its own.
 * - A side is out when it has at least one seat with a human occupant and every such seat has left.
 *   Its leave step is the largest leave step among them. Every other side is in.
 * - Seats on in-sides keep the game's order among themselves.
 * - Seats on out-sides come below all of them; a later leave step is better, the same step shares.
 *
 * `outcome` is the game's `outcome(state)` and must have passed `checkOutcome`. `seats` are the
 * config's seats. `leaves` are the match's leave records; one for a seat whose occupant is a bot is
 * ignored, and of several for one seat the first counts (a seat is left once).
 * Returns a new outcome with the game's `reason` and one placement per seat, in the order of `seats`.
 */
export function finalPlacements(
  outcome: Outcome,
  seats: readonly MatchConfig['seats'][number][],
  leaves: readonly { seat: Seat; step: number }[],
): Outcome {
  const gamePlace = new Map<Seat, number>();
  for (const { seat, place } of outcome.placements) gamePlace.set(seat, place);

  const leftAt = new Map<Seat, number>();
  for (const leave of leaves) if (!leftAt.has(leave.seat)) leftAt.set(leave.seat, leave.step);

  // A side per team, and one per seat without a team.
  const sideOf = (s: { seat: Seat; team: number | null }): string => (s.team === null ? `seat:${s.seat}` : `team:${s.team}`);
  const sides = new Map<string, { humans: number; humansLeft: number; leaveStep: number }>();
  for (const s of seats) {
    let side = sides.get(sideOf(s));
    if (side === undefined) sides.set(sideOf(s), (side = { humans: 0, humansLeft: 0, leaveStep: -1 }));
    if (s.occupant.kind !== 'human') continue;
    side.humans++;
    const step = leftAt.get(s.seat);
    if (step !== undefined) {
      side.humansLeft++;
      if (step > side.leaveStep) side.leaveStep = step;
    }
  }

  // For each seat: null while its side is in, otherwise its side's leave step.
  const outStep = new Map<Seat, number | null>();
  for (const s of seats) {
    if (!gamePlace.has(s.seat)) throw new Error(`finalPlacements: the outcome has no placement for seat ${s.seat}.`);
    const side = sides.get(sideOf(s))!;
    outStep.set(s.seat, side.humans > 0 && side.humansLeft === side.humans ? side.leaveStep : null);
  }
  const inSeats = seats.filter((s) => outStep.get(s.seat) === null);
  const outSeats = seats.filter((s) => outStep.get(s.seat) !== null);

  const placements: Placement[] = seats.map(({ seat }) => {
    const step = outStep.get(seat)!;
    if (step === null) {
      const mine = gamePlace.get(seat)!;
      return { seat, place: 1 + inSeats.filter((other) => gamePlace.get(other.seat)! < mine).length };
    }
    return { seat, place: inSeats.length + 1 + outSeats.filter((other) => outStep.get(other.seat)! > step).length };
  });
  return { placements, reason: outcome.reason };
}
