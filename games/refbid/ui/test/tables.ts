// Refbid matches for the board's tests, made by the game's own rules: `setup`, `resolve` and `view`,
// with the random sources built as the host builds them. A view here is exactly what a server sends.
import { createRng, deriveSeed, publicSeedOf } from '@chosen8/engine';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidOptions, RefbidState, RefbidView } from '@chosen8/refbid-rules';
import type { GameBoardProps, SeatPerson } from '@chosen8/ui-kit/match';

/** A made-up match seed. */
export const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

export const NAMES = ['ada', 'Careful bidder', 'bryn', 'cato', 'dara', 'emre', 'fenn', 'gwyn'];

/** The start of a match for `seats` seats; `teams` lists each seat's team. */
export function start(seats: number, variant: RefbidOptions['variant'], teams?: readonly number[]): RefbidState {
  const publicSeed = publicSeedOf(SEED);
  return refbid.setup({
    seats: Array.from({ length: seats }, (_, seat) => ({ seat, team: teams === undefined ? null : teams[seat]! })),
    options: { variant, teams: teams !== undefined },
    publicSeed,
    publicRng: createRng(publicSeed),
    secretRng: createRng(deriveSeed(SEED, 2)),
  });
}

let steps = 0;
/** One sealed round with these bids by seat. */
export function sealedRound(state: RefbidState, bids: readonly number[]): RefbidState {
  return refbid.resolve(state, bids.map((bid, seat) => ({ seat, action: { bid } })), createRng(deriveSeed(SEED, 3, ++steps))).state;
}

/** One sequential bid by the seat whose turn it is. */
export function bidNext(state: RefbidState, bid: number): RefbidState {
  const seat = refbid.decision(state)!.seats[0]!;
  return refbid.resolve(state, [{ seat, action: { bid } }], createRng(deriveSeed(SEED, 3, ++steps))).state;
}

export function viewOf(state: RefbidState, viewer: number | 'spectator'): RefbidView {
  return refbid.view(state, viewer);
}

/** Who sits where: seat 1 is a bot, `own` is the viewer's seat. */
export function people(seats: number, own: number | null, teams?: readonly number[]): SeatPerson[] {
  return Array.from({ length: seats }, (_, seat) => ({ seat, name: NAMES[seat]!, bot: seat === 1, team: teams?.[seat] ?? null, you: seat === own }));
}

/** The props the match shell hands the board for this viewer. */
export function props(state: RefbidState, viewer: number | 'spectator', change: Partial<GameBoardProps> = {}): GameBoardProps {
  const seat = viewer === 'spectator' ? null : viewer;
  const view = viewOf(state, viewer);
  const decision = refbid.decision(state);
  return {
    view,
    seat,
    people: people(view.scores.length, seat, state.options.teams ? (state.teams as number[]) : undefined),
    decision: null,
    locked: [],
    mine: null,
    events: [],
    step: 0,
    canAct: seat !== null && decision !== null && decision.seats.includes(seat),
    pending: false,
    refusal: null,
    onaction: () => undefined,
    ...change,
  };
}
