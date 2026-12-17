// Ranking and the length of a match (RULES.md R12 to R15).

import type { Outcome, SeatSetup } from '@chosen8/engine';
import { isOver } from './decision.ts';
import { CARDS } from './state.ts';
import type { RefbidOptions, RefbidState } from './state.ts';

/**
 * The ranking if the match stopped at this state (R15), so it works on every state. A side is a team,
 * or a seat alone (R14). A seat's place is 1 plus the number of seats on sides with a higher score,
 * which makes equal sides share a place and skips the places after them (R13).
 */
export function outcome(state: RefbidState): Outcome {
  const sideScore = state.scores.map((score, seat) => {
    const team = state.teams[seat]!;
    if (team === null) return score;
    return state.scores.reduce((sum, other, otherSeat) => (state.teams[otherSeat] === team ? sum + other : sum), 0);
  });
  return {
    placements: sideScore.map((mine, seat) => ({ seat, place: 1 + sideScore.filter((other) => other > mine).length })),
    reason: isOver(state) ? 'complete' : 'unfinished',
  };
}

/** One step per round in the sealed variant, one per bid in the sequential one (R9, R10, R12). */
export function maxSteps(setup: { seats: readonly SeatSetup[]; options: RefbidOptions }): number {
  return setup.options.variant === 'sequential' ? CARDS * setup.seats.length : CARDS;
}
