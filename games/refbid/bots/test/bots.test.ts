// The two refbid bots, and bots-only matches played by calling the definition directly: 2 to 8 seats,
// both variants, with and without teams, each to a valid outcome (spec 002, story 1).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { checkOutcome, createRng, deriveSeed } from '@chosen8/engine';
import type { BotDefinition } from '@chosen8/engine';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidOptions, RefbidState, RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { SEALED, SEED_A, SEED_B, SEQUENTIAL, bidNext, deepFreeze, playMatch, sealedRound, start, table, withPrizes } from '../../rules/test/helpers.ts';
import { heuristicBot, randomBot } from '../src/index.ts';

const BOTS: Record<string, BotDefinition<RefbidTypes>> = { random: randomBot, heuristic: heuristicBot };
const rng = (seat: number, step = 0) => createRng(deriveSeed(SEED_A, 4, step, seat));

/** Seats alternate between the two bots, starting with `first`. */
const mixed = (first: 'random' | 'heuristic') => (seat: number) =>
  (seat % 2 === 0) === (first === 'random') ? randomBot.decide : heuristicBot.decide;

describe('both bots', () => {
  it('carry a label and a whole-number strength, the heuristic bot the higher', () => {
    for (const bot of Object.values(BOTS)) {
      expect(bot.label.length).toBeGreaterThan(0);
      expect(Number.isInteger(bot.strength)).toBe(true);
    }
    expect(heuristicBot.strength).toBeGreaterThan(randomBot.strength);
    expect(heuristicBot.label).not.toBe(randomBot.label);
  });

  it('decide from the seat\'s view alone and do not change it', () => {
    const state = sealedRound(start(SEED_A, table(3), SEALED), [13, 7, 1]).state;
    for (const bot of Object.values(BOTS)) {
      const view = deepFreeze(refbid.view(state, 0));
      const action = bot.decide(view, 0, rng(0), 2000);
      expect(action).not.toBeNull();
      expect(refbid.validate(view, 0, action!)).toEqual({ ok: true });
    }
  });

  it('pass when there is nothing to bid: a finished match, a view without a hand, another seat\'s turn', () => {
    const end = playMatch(SEED_A, table(2), SEALED, () => randomBot.decide).states[13]!;
    const waiting: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 };
    for (const bot of Object.values(BOTS)) {
      expect(bot.decide(refbid.view(end, 0), 0, rng(0), 2000)).toBeNull();
      expect(bot.decide(refbid.view(start(SEED_A, table(2), SEALED), 'spectator'), 0, rng(0), 2000)).toBeNull();
      expect(bot.decide(refbid.view(waiting, 0), 0, rng(0), 2000)).toBeNull();
      expect(bot.decide(refbid.view(waiting, 1), 1, rng(1), 2000)).not.toBeNull();
    }
  });

  it('are deterministic: the same view and random source give the same bid', () => {
    const view = refbid.view(start(SEED_B, table(4), SEALED), 2);
    for (const bot of Object.values(BOTS)) {
      expect(bot.decide(view, 2, rng(2, 5), 2000)).toEqual(bot.decide(view, 2, rng(2, 5), 2000));
    }
  });
});

describe('the random bot', () => {
  it('bids a card from its hand, and over many draws every card', () => {
    const state = sealedRound(start(SEED_A, table(2), SEALED), [4, 9]).state;
    const view = refbid.view(state, 0);
    const seen = new Set<number>();
    for (let step = 0; step < 400; step++) {
      const action = randomBot.decide(view, 0, rng(0, step), 2000)!;
      expect(view.hand).toContain(action.bid);
      seen.add(action.bid);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(view.hand);
  });
});

describe('the heuristic bot', () => {
  const bidFor = (state: RefbidState, seat: number): number => heuristicBot.decide(refbid.view(state, seat), seat, rng(seat), 2000)!.bid;

  it('bids in proportion to the prize: the card of the prize\'s value while it holds it', () => {
    const fresh = start(SEED_A, table(3), SEALED);
    for (const prize of [1, 6, 13]) expect(bidFor(withPrizes(fresh, [prize, 2]), 0)).toBe(prize);
  });

  it('bids the nearest card it still holds, the higher of two equally near', () => {
    const fresh = start(SEED_A, table(2), SEALED);
    const without9 = sealedRound(withPrizes(fresh, [3, 9, 13, 1]), [9, 1]).state;          // seat 0 has no 9, seat 1 no 1
    expect(bidFor(without9, 0)).toBe(10);
    const without9and10 = sealedRound(withPrizes(without9, [3, 9, 1]), [10, 2]).state;     // seat 1 has no 1 and no 2
    expect(bidFor(without9and10, 0)).toBe(8);
    expect(bidFor(withPrizes(without9and10, [1, 5]), 1)).toBe(3);
  });

  it('answers in the sequential variant when it is its turn', () => {
    const state = withPrizes({ ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 2 }, [11, 4]);
    expect(bidFor(state, 2)).toBe(11);
    expect(bidFor(bidNext(state, 11).state, 0)).toBe(11);
  });
});

describe('bots-only matches', () => {
  const tables: { name: string; n: number; teams?: number[] }[] = [];
  for (let n = 2; n <= 8; n++) tables.push({ name: `${n} seats`, n });
  for (const teams of [[0, 1], [0, 1, 0, 1], [0, 0, 1, 1, 1], [0, 1, 2, 0, 1, 2], [0, 0, 1, 1, 2, 2, 3], [0, 1, 0, 1, 0, 1, 0, 1]]) {
    tables.push({ name: `${teams.length} seats in teams ${teams.join('')}`, n: teams.length, teams });
  }

  for (const variant of ['sealed', 'sequential'] as const) {
    for (const { name, n, teams } of tables) {
      it(`${variant}, ${name}: play to a valid outcome and no bid is ever refused`, () => {
        const seats = table(n, teams);
        const options: RefbidOptions = { variant, teams: teams !== undefined };
        for (const [seed, first] of [[SEED_A, 'random'], [SEED_B, 'heuristic']] as const) {
          const match = playMatch(seed, seats, options, mixed(first));
          expect(match.rejected).toEqual([]);
          expect(match.states.length - 1).toBe(refbid.maxSteps({ seats, options }));
          expect(refbid.decision(match.states[match.states.length - 1]!)).toBeNull();
          expect(checkOutcome(match.outcome, seats)).toEqual({ ok: true });
          expect(match.outcome.reason).toBe('complete');
          expect(match.outcome.placements).toHaveLength(n);
          expect(match.outcome.placements.some((p) => p.place === 1)).toBe(true);
        }
      });
    }
  }

  it('a table of heuristic bots only ties every round, so everyone shares first place', () => {
    // They all bid the same card for the same prize: the unique-highest rule gives the prize to nobody.
    const match = playMatch(SEED_A, table(4), SEALED, () => heuristicBot.decide);
    expect(match.states[13]!.scores).toEqual([0, 0, 0, 0]);
    expect(match.outcome.placements.map((p) => p.place)).toEqual([1, 1, 1, 1]);
  });

  it('the same seed gives the same match', () => {
    const one = playMatch(SEED_B, table(6), SEQUENTIAL, mixed('random'));
    const two = playMatch(SEED_B, table(6), SEQUENTIAL, mixed('random'));
    expect(two).toEqual(one);
  });
});
