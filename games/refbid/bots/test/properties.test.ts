// Refbid under the shared property kit (spec FR-029, tasks T032): every property of the kit, for
// both variants, every seat count and a set of team tables. The kit plays whole matches through the
// real match host with the registry's bots. This file replaces refbid's own general checks.
// A game entry is rules plus bots, so the run lives in the bots package, which depends on the rules.
// It runs unchanged under Vitest on Node and under `bun test`.
import { createRng, deriveSeed } from '@chosen8/engine';
import type { GameEntry } from '@chosen8/engine';
import { PROPERTIES, messagesFor, playMatch, runGameProperties } from '@chosen8/engine-testkit';
import type { KitConfig, Script } from '@chosen8/engine-testkit';
import { refbid, refbidTable, refbidTesting } from '@chosen8/refbid-rules';
import type { RefbidEvent, RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { SEED_A, SEED_B } from '../../rules/test/helpers.ts';
import { heuristicBot, randomBot } from '../src/index.ts';

/** The entry as the registry builds it. The registry imports this package, so the test builds its own. */
const entry: GameEntry<RefbidTypes> = { definition: refbid, bots: { random: randomBot, heuristic: heuristicBot }, standInBot: 'heuristic' };

const TEAM_LAYOUTS = [[0, 1], [0, 1, 0, 1], [0, 0, 0, 1, 1], [0, 1, 2, 0, 1, 2], [0, 0, 0, 0, 1, 1, 1, 1], [0, 1, 2, 3, 0, 1, 2, 3]];

/** Refbid's own tables (`GameTesting.tables`): the kit plays them when its config names none. */
const tables = refbidTesting.tables!;

const config: KitConfig<RefbidTypes> = {
  seed: SEED_A,
  matches: 2,
  command: 'bun run --filter @chosen8/refbid-bots test',
};

describe('refbid under the property kit', () => {
  for (const property of PROPERTIES) {
    it(`${property}: holds for both variants, 2 to 8 seats and teams`, async () => {
      const report = await runGameProperties(entry, refbidTesting, { ...config, only: [property] });
      if (report.replay !== null) return;   // a reproduce line narrowed the run to one case
      // Nothing passes by checking nothing: every match was looked at, with hidden variants to compare.
      expect(report.checked[property]).toBe(tables.length * config.matches!);
      // The hook gave hidden variants, and some of them were followed through the step after: a hook
      // that always answers null, or never says a difference stays hidden, checks nothing.
      if (property === 'nonInterference') {
        expect(report.variants).toBeGreaterThan(10_000);
        expect(report.throughNextStep).toBeGreaterThan(5000);
        // The sequential variant lays bids face down, so the game gives other batches for its steps
        // (`hiddenBatch`), and each was resolved and compared with the batch the match played. The
        // count is exact, so a viewer left out (the spectator, say) shows: at a sequential table of n
        // seats, the first n - 1 bids of twelve rounds each have n viewers who are not the bidder,
        // the spectator among them, asked three times, in two matches.
        const sequential = tables.filter((table) => table.options.variant === 'sequential').map((table) => table.teams.length);
        expect(sequential).toHaveLength(14);
        expect(report.hiddenBatches).toBe(sequential.reduce((sum, n) => sum + 12 * (n - 1) * n * 3 * 2, 0));
        expect(report.hiddenBatches).toBe(28_800);
      }
      if (property === 'publicSeed') expect(report.publicParts).toBeGreaterThan(0);
      if (property === 'validate') expect(report.defaultActions).toBeGreaterThan(1000);
      // Both bots of the entry played.
      expect(Object.keys(report.bots).sort()).toEqual(['heuristic', 'random']);
      for (const seats of Object.values(report.bots)) expect(seats).toBeGreaterThan(100);
    }, 60_000);
  }
});

describe('refbid\'s tables', () => {
  it('are both variants at 2 to 8 seats, six team layouts in both variants, and one table of one side', () => {
    expect(tables).toHaveLength(27);
    expect(tables.slice(0, 14)).toEqual([2, 3, 4, 5, 6, 7, 8].flatMap((seats) => [refbidTable('sealed', seats), refbidTable('sequential', seats)]));
    expect(tables.slice(14, 26)).toEqual(TEAM_LAYOUTS.flatMap((teams) => [refbidTable('sealed', teams), refbidTable('sequential', teams)]));
    expect(tables[26]).toEqual(refbidTable('sequential', [0, 0, 0, 0, 0, 0, 0, 0]));
    // A table's option and its seats cannot disagree, and the list cannot be written to.
    for (const table of tables) expect(table.teams.every((team) => (team !== null) === table.options.teams)).toBe(true);
    expect(Object.isFrozen(tables)).toBe(true);
  });
});

describe('refbid\'s hiddenBatch', () => {
  it('gives another card of the bidder\'s hand to everyone but the bidder, and nothing when the step reveals', () => {
    const run = playMatch(entry, { table: refbidTable('sequential', 3), seed: SEED_B });
    let given = 0;
    run.steps.forEach((record, index) => {
      const state = run.states[index]!;
      const batch = record.batch.map(({ seat, action }) => ({ seat, action }));
      const bidder = batch[0]!.seat;
      const lastOfRound = (index + 1) % 3 === 0;
      for (const viewer of [0, 1, 2, 'spectator'] as const) {
        const other = refbidTesting.hiddenBatch!(state, viewer, batch, createRng(deriveSeed(SEED_A, 100, index)));
        // The bidder knows its card, the last bid of a round is revealed with the others, and in
        // the thirteenth round the hand holds no other card.
        if (viewer === bidder || lastOfRound || state.hands[bidder]!.length === 1) {
          expect(other).toBeNull();
          continue;
        }
        given++;
        expect(other).toHaveLength(1);
        expect(other![0]!.seat).toBe(bidder);
        expect(other![0]!.action.bid).not.toBe(batch[0]!.action.bid);
        expect(state.hands[bidder]).toContain(other![0]!.action.bid);
      }
    });
    expect(given).toBe(12 * 2 * 3);   // twelve rounds, the first two bids of each, three viewers who are not the bidder
    // A sealed step reveals every bid it resolves: nothing of it stays hidden.
    const sealed = playMatch(entry, { table: refbidTable('sealed', 3), seed: SEED_B });
    const first = sealed.steps[0]!.batch.map(({ seat, action }) => ({ seat, action }));
    for (const viewer of [0, 1, 2, 'spectator'] as const) expect(refbidTesting.hiddenBatch!(sealed.states[0]!, viewer, first, createRng(SEED_A))).toBeNull();
  });
});

describe('what refbid adds to the kit\'s properties', () => {
  it('every table plays to the game\'s own end in exactly maxSteps steps', () => {
    for (const table of tables) {
      const run = playMatch(entry, { table, seed: SEED_B });
      expect(run.end.how).toBe('finished');
      if (run.end.how !== 'finished') continue;
      expect(run.end.result.end).toBe('complete');
      expect(run.end.result.outcome.reason).toBe('complete');
      expect(run.end.result.step).toBe(refbid.maxSteps({ seats: run.config.seats, options: run.config.options }));
      expect(run.end.result.facts).toHaveLength(table.teams.length);
      // Teammates share a place (R14).
      for (const one of run.end.result.outcome.placements) {
        for (const other of run.end.result.outcome.placements) {
          if (table.teams[one.seat] !== null && table.teams[one.seat] === table.teams[other.seat]) expect(one.place).toBe(other.place);
        }
      }
    }
    expect(tables.filter((table) => table.options.teams).map((table) => table.teams.join(''))).toContain('01230123');
    for (const teams of TEAM_LAYOUTS) {
      expect(tables.filter((table) => table.teams.join() === teams.join()).map((table) => table.options.variant)).toEqual(['sealed', 'sequential']);
    }
  });

  it('draws nothing in a step: the result does not depend on the step\'s random source', () => {
    for (const table of [refbidTable('sealed', 3), refbidTable('sequential', 3)]) {
      const run = playMatch(entry, { table, seed: SEED_A });
      run.steps.forEach((record, index) => {
        const moves = record.batch.map(({ seat, action }) => ({ seat, action }));
        const one = refbid.resolve(run.states[index]!, moves, createRng(deriveSeed(SEED_A, 3, record.step)));
        const two = refbid.resolve(run.states[index]!, moves, createRng(deriveSeed(SEED_B, 3, record.step)));
        expect(two).toEqual(one);
        expect(one.state).toEqual(run.states[index + 1]);
      });
    }
  });
});

describe('refbid under the match host, with a seat played by a script', () => {
  /** Bids the lowest card it is shown. */
  const lowest: Script<RefbidTypes> = (view) => (view.hand === null || view.hand.length === 0 ? null : { bid: view.hand[0]! });
  const cardsIn = (events: RefbidEvent[]): RefbidEvent[] => events.filter((event) => event.type === 'card');

  for (const table of [refbidTable('sequential', 4), refbidTable('sequential', [0, 0, 1, 1])]) {
    it(`${table.label}: the card event reaches the bidder alone`, () => {
      // Seats 0 and 1 are players (teammates on the teams table), seats 2 and 3 bots.
      const run = playMatch(entry, { table, seed: SEED_B, scripts: { 0: lowest, 1: lowest } });
      expect(run.end.how).toBe('finished');
      const eventsOf = (viewer: number | 'spectator'): RefbidEvent[] =>
        messagesFor(run, viewer).flatMap((msg) => (msg.t === 'step' ? msg.events : []));

      for (const seat of [0, 1]) {
        const cards = cardsIn(eventsOf(seat));
        expect(cards).toHaveLength(13);
        expect(cards.every((event) => event.type === 'card' && event.seat === seat)).toBe(true);
        expect(cards.map((event) => event.type === 'card' && event.card)).toEqual(Array.from({ length: 13 }, (_, index) => index + 1));
      }
      expect(cardsIn(eventsOf('spectator'))).toEqual([]);
      // Everyone is told that a seat has bid, 52 times in all, and nothing sent to anyone names a
      // card before its round is revealed.
      for (const viewer of [0, 1, 'spectator'] as const) expect(eventsOf(viewer).filter((event) => event.type === 'bid')).toHaveLength(52);
      // The game did address a card event to the bot seats too; the host sends those to nobody.
      expect(run.events.flat().filter((event) => event.data.type === 'card')).toHaveLength(52);
    });
  }
});
