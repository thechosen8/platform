// The two refbid bots, and bots-only matches played by calling the definition directly: 2 to 8 seats,
// both variants, with and without teams, each to a valid outcome (spec 002, story 1).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { checkOutcome, createRng, deriveSeed } from '@chosen8/engine';
import type { BotDefinition } from '@chosen8/engine';
import { refbid } from '@chosen8/refbid-rules';
import type { RefbidOptions, RefbidState, RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { SEALED, SEED_A, SEED_B, SEQUENTIAL, bidNext, deepFreeze, playMatch, sealedRound, start, table, withPrizes } from '../../rules/test/helpers.ts';
import type { Chooser } from '../../rules/test/helpers.ts';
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
  const bidFor = (state: RefbidState, seat: number, step = 0): number =>
    heuristicBot.decide(refbid.view(state, seat), seat, rng(seat, step), 2000)!.bid;
  /** Every bid the bot gives for this state over many random sources. */
  const bidsFor = (state: RefbidState, seat: number): number[] => {
    const seen = new Set<number>();
    for (let step = 0; step < 300; step++) seen.add(bidFor(state, seat, step));
    return [...seen].sort((x, y) => x - y);
  };

  it('bids in proportion to the prize: one of the cards within five of the prize\'s value, each of them sometimes', () => {
    const fresh = start(SEED_A, table(3), SEALED);
    expect(bidsFor(withPrizes(fresh, [6, 2]), 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(bidsFor(withPrizes(fresh, [1, 2]), 0)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(bidsFor(withPrizes(fresh, [13, 2]), 0)).toEqual([8, 9, 10, 11, 12, 13]);
  });

  it('chooses among the cards it still holds', () => {
    const fresh = start(SEED_A, table(2), SEALED);
    const state = sealedRound(sealedRound(withPrizes(fresh, [3, 3, 9, 1]), [9, 1]).state, [10, 2]).state;   // seat 0 has no 9 and no 10
    expect(bidsFor(state, 0)).toEqual([4, 5, 6, 7, 8, 11, 12, 13]);
  });

  it('bids the nearest card when it holds none within five, the higher of two equally near', () => {
    const fresh = start(SEED_A, table(2), SEALED);
    const far: RefbidState = { ...withPrizes(fresh, [7, 1]), hands: [[1, 13], [1]] };
    expect(bidsFor(far, 0)).toEqual([13]);
    expect(bidsFor(far, 1)).toEqual([1]);
    expect(bidsFor(withPrizes({ ...far, hands: [[1, 2, 3], [13]] }, [9, 1]), 0)).toEqual([3]);
    expect(bidsFor(withPrizes({ ...far, hands: [[1, 2, 3], [13]] }, [9, 1]), 1)).toEqual([13]);
  });

  it('answers in the sequential variant when it is its turn', () => {
    const state = withPrizes({ ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 2 }, [11, 4]);
    expect(bidsFor(state, 2)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    expect(bidsFor(bidNext(state, 11).state, 0)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
  });
});

/** Match seeds for a run, derived as the simulator derives them (engine contract, section 5). */
const runSeeds = (count: number, run = SEED_A): string[] => Array.from({ length: count }, (_, i) => deriveSeed(run, 100, i));

describe('a table of heuristic bots only', () => {
  it('does not cancel itself out: over 300 matches the seats score, and more than one seat wins', () => {
    for (const options of [SEALED, SEQUENTIAL]) {
      const winners = new Set<number>();
      let total = 0;
      let outright = 0;
      for (const seed of runSeeds(300)) {
        const match = playMatch(seed, table(4), options, () => heuristicBot.decide);
        expect(match.rejected).toEqual([]);
        const end = match.states[match.states.length - 1]!;
        total += end.scores.reduce((sum, score) => sum + score, 0);
        const first = match.outcome.placements.filter((p) => p.place === 1);
        if (first.length === 1) {
          outright++;
          winners.add(first[0]!.seat);
        }
      }
      // Bots that all bid the same card would give 0 points, 0 outright winners and one shared place.
      expect(total).toBeGreaterThan(300 * 30);
      expect(outright).toBeGreaterThan(200);
      expect([...winners].sort()).toEqual([0, 1, 2, 3]);
    }
  }, 60_000);

  it('two of them at a table of two do not tie every match either', () => {
    let decided = 0;
    for (const seed of runSeeds(200, SEED_B)) {
      const match = playMatch(seed, table(2), SEALED, () => heuristicBot.decide);
      if (match.outcome.placements.some((p) => p.place === 2)) decided++;
    }
    expect(decided).toBeGreaterThan(150);
  });
});

describe('strength', () => {
  /** The mean score per seat of each bot over a run of matches at one table. */
  function meanScores(count: number, seatBots: readonly ('random' | 'heuristic')[], options: RefbidOptions): Record<string, number> {
    const sum: Record<string, number> = { random: 0, heuristic: 0 };
    const choosers: Record<string, Chooser> = { random: randomBot.decide, heuristic: heuristicBot.decide };
    for (const seed of runSeeds(count)) {
      const match = playMatch(seed, table(seatBots.length), options, (seat) => choosers[seatBots[seat]!]!);
      const end = match.states[match.states.length - 1]!;
      end.scores.forEach((score, seat) => { sum[seatBots[seat]!]! += score; });
    }
    const seatsOf = (bot: string): number => seatBots.filter((name) => name === bot).length * count;
    return { random: sum['random']! / seatsOf('random'), heuristic: sum['heuristic']! / seatsOf('heuristic') };
  }

  it('tells the truth: the heuristic bot outscores the random bot with two or more of each at a table', () => {
    for (const options of [SEALED, SEQUENTIAL]) {
      for (const seatBots of [
        ['heuristic', 'random', 'heuristic', 'random'],
        ['random', 'heuristic', 'random', 'heuristic', 'random', 'heuristic'],
        ['heuristic', 'heuristic', 'heuristic', 'random', 'random', 'random', 'heuristic', 'random'],
        ['heuristic', 'heuristic', 'heuristic', 'random'],
      ] as const) {
        const mean = meanScores(200, seatBots, options);
        expect(mean['heuristic']).toBeGreaterThan(mean['random']!);
      }
    }
  }, 60_000);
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

  it('the same seed gives the same match', () => {
    const one = playMatch(SEED_B, table(6), SEQUENTIAL, mixed('random'));
    const two = playMatch(SEED_B, table(6), SEQUENTIAL, mixed('random'));
    expect(two).toEqual(one);
  });
});

describe('the bots are read-only', () => {
  it('throws on a write to a bot', () => {
    for (const bot of Object.values(BOTS)) {
      expect(() => { (bot as unknown as Record<string, unknown>)['strength'] = 99; }).toThrow(TypeError);
    }
  });
});
