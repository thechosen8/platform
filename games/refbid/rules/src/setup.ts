// Setting up a match (RULES.md R1 to R3, R11).

import type { SeatSetup, SetupInput } from '@chosen8/engine';
import { CARDS } from './state.ts';
import type { RefbidOptions, RefbidState } from './state.ts';

/** The cards 1 to 13, ascending: a full hand, and the prize deck before it is shuffled. */
function fullSet(): number[] {
  return Array.from({ length: CARDS }, (_, index) => index + 1);
}

/**
 * R1: with the option `teams` on every seat has a team, with it off none has. The contract gives a
 * game no place to refuse a table before the match (engine contract, section 13), so a table that
 * disagrees with the option is refused here.
 */
function teamsOf(seats: readonly SeatSetup[], options: RefbidOptions): (number | null)[] {
  const teams = seats.map((seat) => seat.team);
  if (teams.some((team) => (team !== null) !== options.teams)) {
    throw new Error(
      options.teams
        ? 'refbid: the option teams is on, so every seat needs a team.'
        : 'refbid: the option teams is off, so no seat may have a team.',
    );
  }
  return teams;
}

export function setup(input: SetupInput<RefbidOptions>): RefbidState {
  const { seats, options } = input;
  const teams = teamsOf(seats, options);

  // R3: the prize order is hidden, so it comes from the secret source.
  const prizes = input.secretRng.shuffle(fullSet());
  // R11: everyone knows the first bidder from the first view on, so it comes from the public source.
  const firstBidder = options.variant === 'sequential' ? input.publicRng.int(seats.length) : null;

  return {
    options: { variant: options.variant, teams: options.teams },
    teams,
    deck: prizes.slice(1),
    prize: prizes[0]!,
    hands: seats.map(() => fullSet()),
    scores: seats.map(() => 0),
    firstBidder,
    bids: seats.map(() => null),
    rounds: [],
  };
}
