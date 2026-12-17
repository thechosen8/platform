// One focused test group per numbered rule of games/refbid/RULES.md.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { checkOutcome, createRng, deriveSeed, publicSeedOf } from '@chosen8/engine';
import { describe, expect, it } from 'vitest';
import { CARDS, refbid } from '../src/index.ts';
import type { RefbidState, RefbidView } from '../src/index.ts';
import {
  SEALED, SEED_A, SEED_B, SEQUENTIAL, anyCard, bidNext, eventsFor, lowest, playMatch, sealedRound, start, step, table, withPrizes,
} from './helpers.ts';

const ALL_CARDS = Array.from({ length: CARDS }, (_, i) => i + 1);
const sorted = (cards: readonly number[]): number[] => [...cards].sort((a, b) => a - b);
const places = (state: RefbidState): number[] => sorted2(refbid.outcome(state).placements).map((p) => p.place);
function sorted2<T extends { seat: number }>(placements: readonly T[]): T[] {
  return [...placements].sort((a, b) => a.seat - b.seat);
}

/** A state with the given scores, for the ranking rules. */
function scored(state: RefbidState, scores: readonly number[]): RefbidState {
  return { ...state, scores: [...scores] };
}

describe('R1. Table', () => {
  it('declares 2 to 8 seats, with or without teams', () => {
    expect(refbid.seats).toEqual({ min: 2, max: 8 });
    expect(refbid.teams).toBe('both');
    expect(refbid.id).toBe('refbid');
    expect(refbid.rulesVersion).toBe(1);
  });

  it('sets up every seat count in both variants', () => {
    for (let n = 2; n <= 8; n++) {
      for (const options of [SEALED, SEQUENTIAL]) {
        const state = start(SEED_A, table(n), options);
        expect(state.hands).toHaveLength(n);
        expect(state.scores).toHaveLength(n);
        expect(state.teams).toEqual(Array.from({ length: n }, () => null));
      }
    }
  });

  it('keeps each seat\'s team when the option is on', () => {
    const state = start(SEED_A, table(4, [0, 1, 0, 1]), { variant: 'sealed', teams: true });
    expect(state.teams).toEqual([0, 1, 0, 1]);
  });

  it('refuses a table that disagrees with the teams option', () => {
    expect(() => start(SEED_A, table(4), { variant: 'sealed', teams: true })).toThrow(/teams/);
    expect(() => start(SEED_A, table(4, [0, 1, 0, 1]), SEALED)).toThrow(/teams/);
    expect(() => start(SEED_A, [{ seat: 0, team: 0 }, { seat: 1, team: null }], { variant: 'sealed', teams: true })).toThrow(/teams/);
  });
});

describe('R2. Hands', () => {
  it('gives every seat the cards 1 to 13', () => {
    const state = start(SEED_A, table(5), SEALED);
    for (const hand of state.hands) expect(hand).toEqual(ALL_CARDS);
  });

  it('takes a bid card out of the hand for the rest of the match', () => {
    const first = sealedRound(start(SEED_A, table(3), SEALED), [13, 7, 1]).state;
    expect(first.hands[0]).toEqual(ALL_CARDS.filter((card) => card !== 13));
    expect(first.hands[1]).toEqual(ALL_CARDS.filter((card) => card !== 7));
    expect(first.hands[2]).toEqual(ALL_CARDS.filter((card) => card !== 1));

    const verdict = refbid.validate(refbid.view(first, 0), 0, { bid: 13 });
    expect(verdict).toMatchObject({ ok: false, code: 'CARD_PLAYED' });
  });
});

describe('R3. Prize deck', () => {
  it('holds each prize 1 to 13 once, the first of them face up', () => {
    const state = start(SEED_A, table(4), SEALED);
    expect(state.deck).toHaveLength(CARDS - 1);
    expect(sorted([state.prize!, ...state.deck])).toEqual(ALL_CARDS);
  });

  it('is shuffled: the same seed gives the same order, another seed another', () => {
    const order = (seed: string): number[] => {
      const state = start(seed, table(4), SEALED);
      return [state.prize!, ...state.deck];
    };
    expect(order(SEED_A)).toEqual(order(SEED_A));
    expect(order(SEED_A)).not.toEqual(order(SEED_B));
    expect(order(SEED_A)).not.toEqual(ALL_CARDS);
  });

  it('is shuffled with the secret source only', () => {
    const publicSeed = publicSeedOf(SEED_A);
    const setupWith = (secret: string, open: string): RefbidState =>
      refbid.setup({ seats: table(5), options: SEQUENTIAL, publicSeed: open, publicRng: createRng(open), secretRng: createRng(secret) });
    const base = setupWith(deriveSeed(SEED_A, 2), publicSeed);
    const otherSecret = setupWith(deriveSeed(SEED_B, 2), publicSeed);
    const otherPublic = setupWith(deriveSeed(SEED_A, 2), publicSeedOf(SEED_B));
    expect([otherSecret.prize, ...otherSecret.deck]).not.toEqual([base.prize, ...base.deck]);
    expect([otherPublic.prize, ...otherPublic.deck]).toEqual([base.prize, ...base.deck]);
    expect(base.deck).toEqual(createRng(deriveSeed(SEED_A, 2)).shuffle(ALL_CARDS).slice(1));
  });

  it('starts every score at 0', () => {
    expect(start(SEED_A, table(6), SEALED).scores).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('R4. A round', () => {
  it('shows the round\'s prize to every viewer', () => {
    const state = withPrizes(start(SEED_A, table(3), SEALED), [9, 2, 5]);
    for (const viewer of [0, 1, 2, 'spectator'] as const) expect(refbid.view(state, viewer).prize).toBe(9);
  });

  it('turns up the next card of the deck for the next round and announces it', () => {
    const before = withPrizes(start(SEED_A, table(3), SEALED), [9, 2, 5]);
    const { state, events } = sealedRound(before, [3, 2, 1]);
    expect(state.prize).toBe(2);
    expect(state.deck).toEqual([5]);
    expect(events[events.length - 1]).toEqual({ to: 'all', data: { type: 'prize', round: 2, prize: 2 } });
  });

  it('takes exactly one card from every seat', () => {
    const { state } = sealedRound(start(SEED_A, table(4), SEALED), [4, 4, 9, 13]);
    expect(state.hands.map((hand) => hand.length)).toEqual([12, 12, 12, 12]);
  });

  it('accepts a card the seat holds and refuses one it does not', () => {
    const state = sealedRound(start(SEED_A, table(2), SEALED), [6, 8]).state;
    expect(refbid.validate(refbid.view(state, 0), 0, { bid: 8 })).toEqual({ ok: true });
    expect(refbid.validate(refbid.view(state, 0), 0, { bid: 6 })).toMatchObject({ ok: false, code: 'CARD_PLAYED' });
    expect(refbid.validate(refbid.view(state, 1), 1, { bid: 8 })).toMatchObject({ ok: false, code: 'CARD_PLAYED' });
  });
});

describe('R5. No bid', () => {
  it('sealed: a seat missing from the batch bids its lowest card', () => {
    const afterOne = sealedRound(start(SEED_A, table(3), SEALED), [1, 5, 9]).state;
    const { state, events } = sealedRound(afterOne, [null, 6, null]);
    expect(state.rounds[1]!.bids).toEqual([2, 6, 1]);
    expect(state.hands[0]).not.toContain(2);
    expect(state.hands[2]).not.toContain(1);
    expect(eventsFor(events, 'spectator')[0]).toMatchObject({ type: 'reveal', bids: [2, 6, 1] });
  });

  it('sealed: an empty batch still plays the round', () => {
    const { state } = sealedRound(start(SEED_A, table(4), SEALED), [null, null, null, null]);
    expect(state.rounds[0]!.bids).toEqual([1, 1, 1, 1]);
    expect(state.rounds[0]!.winner).toBeNull();
  });

  it('sequential: an empty batch bids the lowest card of the seat whose turn it is', () => {
    const before = start(SEED_A, table(3), SEQUENTIAL);
    const { state, events, seat } = bidNext(before, null);
    expect(state.bids[seat]).toBe(1);
    expect(state.hands[seat]).toEqual(ALL_CARDS.slice(1));
    expect(eventsFor(events, seat)).toContainEqual({ type: 'card', seat, card: 1 });
  });

  it('is what the default action plays', () => {
    const state = sealedRound(start(SEED_A, table(2), SEALED), [1, 2]).state;
    expect(refbid.defaultAction(refbid.view(state, 0), 0)).toEqual({ bid: 2 });
    expect(refbid.defaultAction(refbid.view(state, 1), 1)).toEqual({ bid: 1 });
    expect(refbid.validate(refbid.view(state, 0), 0, refbid.defaultAction(refbid.view(state, 0), 0)!)).toEqual({ ok: true });
  });

  it('gives nothing out of turn in the sequential variant', () => {
    const state: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 };
    expect(refbid.defaultAction(refbid.view(state, 1), 1)).toEqual({ bid: 1 });
    expect(refbid.defaultAction(refbid.view(state, 0), 0)).toBeNull();
    expect(refbid.defaultAction(refbid.view(state, 2), 2)).toBeNull();
  });

  it('a card in the batch that the seat does not hold counts as no bid', () => {
    const afterOne = sealedRound(start(SEED_A, table(3), SEALED), [13, 5, 9]).state;
    const sealed = sealedRound(afterOne, [13, 6, 99]).state;       // seat 0 has bid its 13; no card is 99
    expect(sealed.rounds[1]!.bids).toEqual([1, 6, 1]);
    expect(sealed.hands.map((hand) => hand.length)).toEqual([11, 11, 11]);

    const before: RefbidState = { ...afterOne, options: SEQUENTIAL, firstBidder: 0 };
    const { state, events } = bidNext(before, 13);
    expect(state.bids).toEqual([1, null, null]);
    expect(state.hands[0]).toEqual(ALL_CARDS.filter((card) => card !== 13 && card !== 1));
    expect(eventsFor(events, 0)).toContainEqual({ type: 'card', seat: 0, card: 1 });
  });

  it('has no default for a viewer without a hand', () => {
    const state = start(SEED_A, table(2), SEALED);
    expect(refbid.defaultAction(refbid.view(state, 'spectator'), 0)).toBeNull();
  });
});

describe('R6. Reveal', () => {
  it('shows every bid of the round to everyone in one event', () => {
    const before = withPrizes(start(SEED_A, table(4), SEALED), [7, 3]);
    const { events } = sealedRound(before, [10, 4, 12, 2]);
    expect(events[0]).toEqual({
      to: 'all',
      data: { type: 'reveal', round: 1, prize: 7, bids: [10, 4, 12, 2], winner: 2, scores: [0, 0, 7, 0] },
    });
  });

  it('makes finished rounds public, also to a spectator', () => {
    const before = withPrizes(start(SEED_A, table(3), SEALED), [7, 3]);
    const { state } = sealedRound(before, [10, 4, 12]);
    for (const viewer of [0, 1, 2, 'spectator'] as const) {
      expect(refbid.view(state, viewer).rounds).toEqual([{ prize: 7, bids: [10, 4, 12], winner: 2 }]);
    }
  });

  it('sequential: nothing is revealed before the last seat of the round has bid', () => {
    let state = start(SEED_A, table(3), SEQUENTIAL);
    for (let i = 0; i < 2; i++) {
      const result = bidNext(state, 5 + i);
      expect(result.events.map((event) => event.data.type)).toEqual(['bid', 'card']);
      state = result.state;
      expect(state.rounds).toEqual([]);
    }
    const last = bidNext(state, 9);
    expect(last.events.map((event) => event.data.type)).toEqual(['bid', 'card', 'reveal', 'prize']);
    expect(last.state.rounds).toHaveLength(1);
    expect(last.state.bids).toEqual([null, null, null]);
  });
});

describe('R7. Winning the prize', () => {
  const round = (bids: number[], prize = 8): { winner: number | null; scores: number[] } => {
    const { state } = sealedRound(withPrizes(start(SEED_A, table(bids.length), SEALED), [prize, 1]), bids);
    return { winner: state.rounds[0]!.winner, scores: state.scores };
  };

  it('gives the prize to the highest bid', () => {
    expect(round([3, 11, 6])).toEqual({ winner: 1, scores: [0, 8, 0] });
  });

  it('passes over matched bids, however high', () => {
    expect(round([13, 13, 9, 4])).toEqual({ winner: 2, scores: [0, 0, 8, 0] });
    expect(round([13, 13, 9, 9, 2])).toEqual({ winner: 4, scores: [0, 0, 0, 0, 8] });
    expect(round([5, 5, 5, 6])).toEqual({ winner: 3, scores: [0, 0, 0, 8] });
  });

  it('adds the prize\'s value to what the seat already has', () => {
    const first = sealedRound(withPrizes(start(SEED_A, table(2), SEALED), [8, 13, 1]), [2, 1]).state;
    const second = sealedRound(first, [3, 2]).state;
    expect(second.scores).toEqual([21, 0]);
  });
});

describe('R8. Nobody wins', () => {
  it('scores nothing when every bid is matched, and the prize is gone', () => {
    const before = withPrizes(start(SEED_A, table(4), SEALED), [12, 3, 4]);
    const { state, events } = sealedRound(before, [5, 5, 9, 9]);
    expect(state.rounds[0]).toEqual({ prize: 12, bids: [5, 5, 9, 9], winner: null });
    expect(state.scores).toEqual([0, 0, 0, 0]);
    expect(state.prize).toBe(3);
    expect(state.deck).toEqual([4]);
    expect(eventsFor(events, 0)[0]).toMatchObject({ type: 'reveal', winner: null, scores: [0, 0, 0, 0] });

    const next = sealedRound(state, [1, 2, 3, 4]).state;
    expect(next.scores).toEqual([0, 0, 0, 3]);
  });
});

describe('R9. Sealed', () => {
  it('asks all seats at once, revisably (8 seats)', () => {
    const state = start(SEED_A, table(8), SEALED);
    expect(refbid.decision(state)).toEqual({ seats: [0, 1, 2, 3, 4, 5, 6, 7], resolveWhen: 'all', revisable: true });
  });

  it('plays one round per step', () => {
    let state = start(SEED_A, table(3), SEALED);
    for (let round = 1; round <= 3; round++) {
      state = sealedRound(state, [round, round + 3, round + 6]).state;
      expect(state.rounds).toHaveLength(round);
      expect(refbid.decision(state)!.seats).toEqual([0, 1, 2]);
    }
  });

  it('keeps no bid in the state between steps, so a view has none to show', () => {
    const state = sealedRound(start(SEED_A, table(3), SEALED), [4, 5, 6]).state;
    expect(state.bids).toEqual([null, null, null]);
    const view = refbid.view(state, 1);
    expect(view.hasBid).toEqual([false, false, false]);
    expect(view.ownBid).toBeNull();
    expect(view.nextBidder).toBeNull();
  });
});

describe('R10. Sequential', () => {
  it('asks one seat at a time, not revisably, going up from the first bidder and wrapping (5 seats)', () => {
    let state: RefbidState = { ...start(SEED_A, table(5), SEQUENTIAL), firstBidder: 3 };
    const asked: number[] = [];
    for (let i = 0; i < 5; i++) {
      const decision = refbid.decision(state)!;
      expect(decision).toEqual({ seats: [decision.seats[0]], resolveWhen: 'all', revisable: false });
      asked.push(decision.seats[0]!);
      expect(refbid.view(state, 'spectator').nextBidder).toBe(decision.seats[0]);
      state = bidNext(state, 2 + i).state;
    }
    expect(asked).toEqual([3, 4, 0, 1, 2]);
  });

  it('keeps a placed bid face down in the state and tells the table only that the seat has bid', () => {
    const before: RefbidState = { ...start(SEED_A, table(4), SEQUENTIAL), firstBidder: 2 };
    const { state, events } = bidNext(before, 11);
    expect(state.bids).toEqual([null, null, 11, null]);
    expect(state.hands[2]).not.toContain(11);
    expect(events).toEqual([
      { to: 'all', data: { type: 'bid', seat: 2 } },
      { to: [2], data: { type: 'card', seat: 2, card: 11 } },
    ]);
    expect(refbid.view(state, 0).hasBid).toEqual([false, false, true, false]);
    expect(refbid.view(state, 2).ownBid).toBe(11);
  });

  it('makes a placed bid final: the seat is not asked again and cannot bid again this round', () => {
    const before: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 0 };
    const { state } = bidNext(before, 4);
    expect(refbid.decision(state)!.seats).toEqual([1]);
    expect(refbid.validate(refbid.view(state, 0), 0, { bid: 5 })).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
  });

  it('reveals and scores with the bid of the round\'s last seat, as in a sealed round', () => {
    let state = withPrizes({ ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 }, [6, 2]);
    state = bidNext(state, 9).state;    // seat 1
    state = bidNext(state, 9).state;    // seat 2
    const last = bidNext(state, 3);     // seat 0
    expect(last.seat).toBe(0);
    expect(last.state.rounds).toEqual([{ prize: 6, bids: [3, 9, 9], winner: 0 }]);
    expect(last.state.scores).toEqual([6, 0, 0]);
    expect(eventsFor(last.events, 'spectator')).toEqual([
      { type: 'bid', seat: 0 },
      { type: 'reveal', round: 1, prize: 6, bids: [3, 9, 9], winner: 0, scores: [6, 0, 0] },
      { type: 'prize', round: 2, prize: 2 },
    ]);
  });
});

describe('R11. First bidder', () => {
  it('is drawn from the public source and shown from the first view on', () => {
    for (let n = 2; n <= 8; n++) {
      const state = start(SEED_A, table(n), SEQUENTIAL);
      expect(state.firstBidder).toBe(createRng(publicSeedOf(SEED_A)).int(n));
      expect(refbid.view(state, 'spectator').firstBidder).toBe(state.firstBidder);
      expect(refbid.decision(state)!.seats).toEqual([state.firstBidder]);
    }
  });

  it('does not depend on the secret source', () => {
    const publicSeed = publicSeedOf(SEED_A);
    const firstWith = (secret: string): number | null =>
      refbid.setup({ seats: table(7), options: SEQUENTIAL, publicSeed, publicRng: createRng(publicSeed), secretRng: createRng(secret) }).firstBidder;
    expect(firstWith(deriveSeed(SEED_B, 2))).toBe(firstWith(deriveSeed(SEED_A, 2)));
  });

  it('moves one seat up each round, wrapping', () => {
    let state: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 };
    const firsts: number[] = [];
    for (let round = 0; round < 4; round++) {
      firsts.push(state.firstBidder!);
      for (let i = 0; i < 3; i++) state = bidNext(state, null).state;
    }
    expect(firsts).toEqual([1, 2, 0, 1]);
  });

  it('does not exist in the sealed variant', () => {
    const state = start(SEED_A, table(4), SEALED);
    expect(state.firstBidder).toBeNull();
    expect(refbid.view(state, 0).firstBidder).toBeNull();
  });
});

describe('R12. End', () => {
  it('sealed: the match is over after 13 steps, with the deck and every hand empty', () => {
    const seats = table(4);
    expect(refbid.maxSteps({ seats, options: SEALED })).toBe(13);
    const match = playMatch(SEED_A, seats, SEALED, () => anyCard);
    expect(match.states).toHaveLength(14);
    const end = match.states[13]!;
    expect(refbid.decision(end)).toBeNull();
    expect(end.prize).toBeNull();
    expect(end.deck).toEqual([]);
    expect(end.hands).toEqual([[], [], [], []]);
    expect(end.rounds).toHaveLength(13);
    expect(sorted(end.rounds.map((round) => round.prize))).toEqual(ALL_CARDS);
    expect(refbid.decision(match.states[12]!)).not.toBeNull();
  });

  it('sequential: the match is over after 13 steps per seat', () => {
    for (const n of [2, 5, 8]) {
      const seats = table(n);
      expect(refbid.maxSteps({ seats, options: SEQUENTIAL })).toBe(13 * n);
      const match = playMatch(SEED_B, seats, SEQUENTIAL, () => anyCard);
      expect(match.states).toHaveLength(13 * n + 1);
      expect(refbid.decision(match.states[13 * n]!)).toBeNull();
    }
  });

  it('a finished match asks nobody, shows no prize and changes no more', () => {
    const end = playMatch(SEED_A, table(2), SEALED, () => lowest).states[13]!;
    const view = refbid.view(end, 0);
    expect(view.over).toBe(true);
    expect(view.round).toBe(14);
    expect(view.prize).toBeNull();
    expect(refbid.defaultAction(view, 0)).toBeNull();
    expect(refbid.validate(view, 0, { bid: 1 })).toMatchObject({ ok: false, code: 'MATCH_OVER' });
    expect(step(end, [])).toEqual({ state: end, events: [] });
  });

  it('hands out at most the 91 points of the thirteen prizes', () => {
    const end = playMatch(SEED_B, table(5), SEALED, () => anyCard).states[13]!;
    const won = end.rounds.filter((round) => round.winner !== null).reduce((sum, round) => sum + round.prize, 0);
    expect(end.scores.reduce((sum, score) => sum + score, 0)).toBe(won);
    expect(won).toBeLessThanOrEqual(91);
  });
});

describe('R13. Ranking', () => {
  const finished = playMatch(SEED_A, table(4), SEALED, () => lowest).states[13]!;

  it('ranks by score, highest first', () => {
    expect(places(scored(finished, [10, 40, 30, 11]))).toEqual([4, 1, 2, 3]);
  });

  it('lets equal scores share a place and skips the places after them: 1, 2, 2, 4', () => {
    const state = scored(finished, [40, 20, 20, 11]);
    expect(places(state)).toEqual([1, 2, 2, 4]);
    expect(checkOutcome(refbid.outcome(state), table(4))).toEqual({ ok: true });
    expect(places(scored(finished, [7, 7, 7, 7]))).toEqual([1, 1, 1, 1]);
    expect(places(scored(finished, [9, 9, 3, 1]))).toEqual([1, 1, 3, 4]);
  });

  it('gives one placement per seat and the reason "complete" at the end', () => {
    const outcome = refbid.outcome(finished);
    expect(outcome.reason).toBe('complete');
    expect(sorted(outcome.placements.map((p) => p.seat))).toEqual([0, 1, 2, 3]);
    // Every seat bid its lowest card every round, so every bid was matched and nobody scored.
    expect(finished.scores).toEqual([0, 0, 0, 0]);
    expect(places(finished)).toEqual([1, 1, 1, 1]);
  });
});

describe('R14. Teams', () => {
  const TEAMS = { variant: 'sealed', teams: true } as const;

  it('ranks sides by their summed scores; two teams of four finish 1, 1, 1, 1, 5, 5, 5, 5', () => {
    const seats = table(8, [0, 1, 0, 1, 0, 1, 0, 1]);
    const state = scored(start(SEED_A, seats, TEAMS), [1, 30, 2, 0, 3, 0, 4, 0]);   // 10 against 30
    expect(places(state)).toEqual([5, 1, 5, 1, 5, 1, 5, 1]);
    expect(checkOutcome(refbid.outcome(state), seats)).toEqual({ ok: true });
  });

  it('lets sides with equal sums share a place', () => {
    const seats = table(6, [0, 0, 1, 1, 2, 2]);
    const state = scored(start(SEED_A, seats, TEAMS), [20, 0, 10, 10, 5, 0]);
    expect(places(state)).toEqual([1, 1, 1, 1, 5, 5]);
    expect(checkOutcome(refbid.outcome(state), seats)).toEqual({ ok: true });
  });

  it('handles uneven teams', () => {
    const seats = table(5, [0, 0, 0, 1, 1]);
    const state = scored(start(SEED_A, seats, TEAMS), [1, 1, 1, 13, 0]);
    expect(places(state)).toEqual([3, 3, 3, 1, 1]);
    expect(checkOutcome(refbid.outcome(state), seats)).toEqual({ ok: true });
  });

  it('treats teammates\' equal bids as matched', () => {
    const before = withPrizes(start(SEED_A, table(4, [0, 0, 1, 1]), TEAMS), [10, 1]);
    const { state } = sealedRound(before, [12, 12, 3, 2]);
    expect(state.rounds[0]!.winner).toBe(2);
    expect(state.scores).toEqual([0, 0, 10, 0]);
    expect(places(state)).toEqual([3, 3, 1, 1]);
  });

  it('sequential: the card event of a bid goes to the bidder alone, never to a teammate', () => {
    const seats = table(6, [0, 1, 0, 1, 0, 1]);
    const match = playMatch(SEED_A, seats, { variant: 'sequential', teams: true }, () => anyCard);
    let cards = 0;
    for (const events of match.events) {
      for (const event of events) {
        if (event.data.type !== 'card') {
          expect(event.to).toBe('all');
          continue;
        }
        cards++;
        expect(event.to).toEqual([event.data.seat]);
        const bidder = event.data.seat;
        for (const { seat, team } of seats) {
          if (seat !== bidder && team === seats[bidder]!.team) expect(eventsFor(events, seat).some((data) => data.type === 'card')).toBe(false);
        }
      }
    }
    expect(cards).toBe(13 * 6);
  });

  it('allows a table with every seat in one team: everyone shares place 1', () => {
    const seats = table(3, [4, 4, 4]);
    const match = playMatch(SEED_B, seats, { variant: 'sealed', teams: true }, () => anyCard);
    expect(match.outcome.placements.map((p) => p.place)).toEqual([1, 1, 1]);
    expect(checkOutcome(match.outcome, seats)).toEqual({ ok: true });
  });

  it('shows a teammate\'s hand and face-down bid no more than anyone else\'s', () => {
    const before: RefbidState = { ...start(SEED_A, table(4, [0, 0, 1, 1]), { variant: 'sequential', teams: true }), firstBidder: 0 };
    const { state } = bidNext(before, 12);
    const mate = refbid.view(state, 1);
    expect(mate.hand).toEqual(ALL_CARDS);
    expect(mate.ownBid).toBeNull();
    expect(mate.secrets).toBeNull();
    expect(JSON.stringify(mate)).toBe(JSON.stringify({ ...refbid.view(state, 3), seat: 1, hand: mate.hand }));
  });
});

describe('R15. Stopped early', () => {
  it('ranks any state by the scores so far, with the reason "unfinished"', () => {
    const fresh = start(SEED_A, table(3), SEALED);
    expect(refbid.outcome(fresh)).toEqual({
      placements: [{ seat: 0, place: 1 }, { seat: 1, place: 1 }, { seat: 2, place: 1 }],
      reason: 'unfinished',
    });
    const later = sealedRound(withPrizes(fresh, [4, 9]), [1, 2, 3]).state;
    expect(places(later)).toEqual([2, 2, 1]);
    expect(refbid.outcome(later).reason).toBe('unfinished');
  });

  it('gives a valid outcome after every step of a match, in the middle of a sequential round too', () => {
    // playMatch runs checkOutcome after every step and throws on a refusal.
    const seats = table(6, [0, 1, 2, 0, 1, 2]);
    const match = playMatch(SEED_B, seats, { variant: 'sequential', teams: true }, () => anyCard);
    expect(match.outcome.reason).toBe('complete');
    expect(refbid.outcome(match.states[7]!).reason).toBe('unfinished');
  });
});

describe('R16. Hidden and public', () => {
  /** Everything in a view that could carry a card of the prize deck or of another seat. */
  const secretsOf = (view: RefbidView): unknown => ({ hand: view.hand, ownBid: view.ownBid, secrets: view.secrets });

  it('shows a seat its own hand and the sizes of all hands', () => {
    const state = sealedRound(start(SEED_A, table(3), SEALED), [13, 7, 1]).state;
    const view = refbid.view(state, 1);
    expect(view.hand).toEqual(state.hands[1]);
    expect(view.handSizes).toEqual([12, 12, 12]);
    expect(view.secrets).toBeNull();
  });

  it('shows a spectator no hand and no face-down bid', () => {
    const before: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 0 };
    const state = bidNext(before, 12).state;
    expect(secretsOf(refbid.view(state, 'spectator'))).toEqual({ hand: null, ownBid: null, secrets: null });
    expect(refbid.view(state, 'spectator').hasBid).toEqual([true, false, false]);
  });

  it('shows the public things to everyone alike', () => {
    const before: RefbidState = { ...start(SEED_A, table(4, [0, 1, 0, 1]), { variant: 'sequential', teams: true }), firstBidder: 1 };
    const state = bidNext(withPrizes(before, [5, 8, 2]), 3).state;
    for (const viewer of [0, 1, 2, 3, 'spectator'] as const) {
      expect(refbid.view(state, viewer)).toMatchObject({
        options: { variant: 'sequential', teams: true },
        teams: [0, 1, 0, 1],
        scores: [0, 0, 0, 0],
        round: 1,
        over: false,
        prize: 5,
        deckSize: 2,
        firstBidder: 1,
        nextBidder: 2,
        handSizes: [13, 12, 13, 13],
        hasBid: [false, true, false, false],
        rounds: [],
      });
    }
  });

  it('never shows the order of the prize deck: no viewer can tell two decks apart below the current prize', () => {
    for (const options of [SEALED, SEQUENTIAL]) {
      const base = withPrizes(start(SEED_A, table(4), options), [6, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13]);
      const other = withPrizes(base, [6, 13, 12, 11, 10, 9, 8, 7, 5, 4, 3, 2, 1]);
      for (const viewer of [0, 1, 2, 3, 'spectator'] as const) {
        expect(refbid.view(other, viewer)).toEqual(refbid.view(base, viewer));
      }
      expect(refbid.decision(other)).toEqual(refbid.decision(base));
      expect(JSON.stringify(refbid.view(base, 0))).not.toContain('[1,2,3,4,5,7');
    }
  });

  it('keeps the deck hidden through a step that does not turn the differing cards up', () => {
    // The two decks agree on the next prize (1) and differ below it.
    const base = withPrizes(start(SEED_A, table(3), SEALED), [6, 1, 2, 3]);
    const other = withPrizes(base, [6, 1, 3, 2]);
    const a = sealedRound(base, [4, 5, 6]);
    const b = sealedRound(other, [4, 5, 6]);
    expect(b.state).not.toEqual(a.state);
    for (const viewer of [0, 1, 2, 'spectator'] as const) {
      expect(eventsFor(b.events, viewer)).toEqual(eventsFor(a.events, viewer));
      expect(refbid.view(b.state, viewer)).toEqual(refbid.view(a.state, viewer));
    }
  });

  it('sequential: no other seat and no spectator can tell which card a seat has placed face down', () => {
    const before: RefbidState = { ...start(SEED_A, table(4), SEQUENTIAL), firstBidder: 1 };
    const a = bidNext(before, 12);
    const b = bidNext(before, 3);
    expect(a.seat).toBe(1);
    for (const viewer of [0, 2, 3, 'spectator'] as const) {
      expect(eventsFor(b.events, viewer)).toEqual(eventsFor(a.events, viewer));
      expect(eventsFor(a.events, viewer)).toEqual([{ type: 'bid', seat: 1 }]);
      expect(refbid.view(b.state, viewer)).toEqual(refbid.view(a.state, viewer));
    }
    expect(refbid.decision(b.state)).toEqual(refbid.decision(a.state));
    // The bidder itself does see the difference.
    expect(refbid.view(a.state, 1).ownBid).toBe(12);
    expect(refbid.view(b.state, 1).ownBid).toBe(3);

    // It stays that way through the next bid, which reveals nothing.
    const a2 = bidNext(a.state, 7);
    const b2 = bidNext(b.state, 7);
    for (const viewer of [0, 3, 'spectator'] as const) {
      expect(eventsFor(b2.events, viewer)).toEqual(eventsFor(a2.events, viewer));
      expect(refbid.view(b2.state, viewer)).toEqual(refbid.view(a2.state, viewer));
    }
    // Seat 2 sees its own card and nobody else's.
    expect(eventsFor(a2.events, 2)).toEqual([{ type: 'bid', seat: 2 }, { type: 'card', seat: 2, card: 7 }]);
    expect(refbid.view(a2.state, 2)).toEqual(refbid.view(b2.state, 2));
  });

  it('sequential: the card event of a bid goes to the bidder alone, in every step of a match', () => {
    const match = playMatch(SEED_A, table(5), SEQUENTIAL, () => anyCard);
    let cards = 0;
    for (const events of match.events) {
      for (const event of events) {
        if (event.data.type !== 'card') {
          expect(event.to).toBe('all');
          continue;
        }
        cards++;
        expect(event.to).toEqual([event.data.seat]);
      }
    }
    expect(cards).toBe(13 * 5);
  });

  it('sealed: every event goes to all, and a view between steps holds no bid of the round', () => {
    const match = playMatch(SEED_A, table(5), SEALED, () => anyCard);
    for (const events of match.events) for (const event of events) expect(event.to).toBe('all');
    for (const state of match.states) {
      expect(refbid.view(state, 2).ownBid).toBeNull();
      expect(refbid.view(state, 'spectator').hasBid).toEqual([false, false, false, false, false]);
    }
  });

  it('never puts another seat\'s hand, a face-down bid or the deck into a seat\'s or a spectator\'s view during a match', () => {
    for (const options of [SEALED, SEQUENTIAL]) {
      const match = playMatch(SEED_B, table(4), options, () => anyCard);
      for (const state of match.states) {
        for (const viewer of [0, 1, 2, 3, 'spectator'] as const) {
          const view = refbid.view(state, viewer);
          expect(view.secrets).toBeNull();
          expect(view.seat).toBe(viewer === 'spectator' ? null : viewer);
          expect(view.hand).toEqual(viewer === 'spectator' ? null : state.hands[viewer]);
          expect(view.ownBid).toBe(viewer === 'spectator' ? null : state.bids[viewer]);
          expect(Object.keys(view).sort()).toEqual([
            'deckSize', 'firstBidder', 'hand', 'handSizes', 'hasBid', 'nextBidder', 'options', 'over', 'ownBid', 'prize', 'round',
            'rounds', 'scores', 'seat', 'secrets', 'teams',
          ]);
        }
      }
    }
  });

  it('shows everything to the omniscient viewer of a finished match', () => {
    const before: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 0 };
    const state = bidNext(before, 12).state;
    const view = refbid.view(state, 'omniscient');
    expect(view.secrets).toEqual({ hands: state.hands, bids: [12, null, null], deck: state.deck });
    expect(view.hand).toBeNull();
    expect(view.seat).toBeNull();
  });
});

describe('Facts', () => {
  it('gives each seat its score, the prizes it won and the rounds in which its bid was matched', () => {
    let state = withPrizes(start(SEED_A, table(3), SEALED), [8, 13, 2, 5]);
    state = sealedRound(state, [9, 9, 4]).state;      // round 1: seats 0 and 1 matched, seat 2 wins 8
    state = sealedRound(state, [12, 3, 7]).state;     // round 2: seat 0 wins 13
    state = sealedRound(state, [6, 6, 6]).state;      // round 3: all matched, nobody wins 2
    const facts = refbid.facts!(state, refbid.outcome(state));
    expect(facts).toEqual([
      { score: 13, prizes: [13], matchedRounds: [1, 3] },
      { score: 0, prizes: [], matchedRounds: [1, 3] },
      { score: 8, prizes: [8], matchedRounds: [3] },
    ]);
  });

  it('works on an unfinished state, from the first one on', () => {
    const fresh = start(SEED_A, table(4), SEQUENTIAL);
    const empty = { score: 0, prizes: [], matchedRounds: [] };
    expect(refbid.facts!(fresh, refbid.outcome(fresh))).toEqual([empty, empty, empty, empty]);
    // A face-down bid of the round being played is in no fact.
    const midRound = bidNext(fresh, 12).state;
    expect(refbid.facts!(midRound, refbid.outcome(midRound))).toEqual([empty, empty, empty, empty]);
  });

  it('at the end: one plain entry per seat, the prizes adding up to the score, and nothing changed', () => {
    for (const options of [SEALED, SEQUENTIAL]) {
      const match = playMatch(SEED_B, table(5), options, () => anyCard);
      const end = match.states[match.states.length - 1]!;   // frozen by playMatch
      const facts = refbid.facts!(end, match.outcome);
      expect(facts).toHaveLength(5);
      expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
      facts.forEach((fact, seat) => {
        expect(fact.score).toBe(end.scores[seat]);
        expect(fact.prizes.reduce((sum, prize) => sum + prize, 0)).toBe(fact.score);
        expect(fact.prizes).toEqual(end.rounds.filter((round) => round.winner === seat).map((round) => round.prize));
        for (const round of fact.matchedRounds) {
          const bids = end.rounds[round - 1]!.bids;
          expect(bids.filter((bid) => bid === bids[seat]).length).toBeGreaterThan(1);
        }
      });
      const matched = end.rounds.reduce((sum, round) => sum + round.bids.filter((bid, seat) => round.bids.some((other, s) => s !== seat && other === bid)).length, 0);
      expect(facts.reduce((sum, fact) => sum + fact.matchedRounds.length, 0)).toBe(matched);
    }
  });

  it('describes the seat, not its side: teammates keep their own facts', () => {
    const before = withPrizes(start(SEED_A, table(4, [0, 0, 1, 1]), { variant: 'sealed', teams: true }), [10, 1]);
    const { state } = sealedRound(before, [12, 12, 3, 2]);
    expect(refbid.facts!(state, refbid.outcome(state)).map((fact) => fact.score)).toEqual([0, 0, 10, 0]);
  });
});

describe('The definition is read-only', () => {
  it('throws on a write to the definition, its seat range, its clock presets and its schemas', () => {
    const open = refbid as unknown as Record<string, Record<string, unknown>>;
    expect(() => { (open as Record<string, unknown>)['rulesVersion'] = 2; }).toThrow(TypeError);
    expect(() => { (open as Record<string, unknown>)['extra'] = 1; }).toThrow(TypeError);
    expect(() => { open['seats']!['max'] = 9; }).toThrow(TypeError);
    expect(() => { open['clockPresets']!['fast'] = {}; }).toThrow(TypeError);
    expect(() => { (open['clockPresets']!['standard'] as Record<string, unknown>)['turnMs'] = 1; }).toThrow(TypeError);
    expect(() => { (open['actionSchema']!['~standard'] as Record<string, unknown>)['vendor'] = 'x'; }).toThrow(TypeError);
    expect(() => { (open['optionsSchema']!['~standard'] as Record<string, unknown>)['validate'] = null; }).toThrow(TypeError);
    expect(refbid.rulesVersion).toBe(1);
    expect(refbid.seats).toEqual({ min: 2, max: 8 });
  });
});
