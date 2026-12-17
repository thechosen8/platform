// What a seat or a spectator sees of a match.
import type { MatchState } from './types.ts';

/**
 * The view of a Lanternreach match: the same for every seat and for spectators. It is the full
 * MatchState, because the state holds no secret: unrevealed orders are held by the host until the
 * Tide resolves, the engine's secret seed never enters state, and `seed` is the public map seed
 * (specs/008-lanternreach research R1). Order validation and the bots read only a view.
 */
export type LanternreachView = MatchState;
