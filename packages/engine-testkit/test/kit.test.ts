// The property kit on the reference game and on its broken copies (spec SC-003, tasks T027):
// refbid passes every property, and each broken copy fails the one property it was broken for and
// no other. The file runs unchanged under Vitest on Node and under `bun test`.
//
// The kit's own tests ask for the whole run whatever the environment names (`replay: null`), so the
// reproduce line of one failing test does not turn the others red.
import { deriveSeed } from '@chosen8/engine';
import type { GameEntry, GameTesting } from '@chosen8/engine';
import { refbidTable, refbidTesting } from '@chosen8/refbid-rules';
import type { RefbidState, RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { PROPERTIES, REPLAY_VARIABLE, checkGameProperties, formatFailure, formatReport, parseReplay, runGameProperties } from '../src/index.ts';
import { brokenGames } from './broken-games/index.ts';
import { leaksNextPrize } from './broken-games/leaks-next-prize.ts';
import { readsClock } from './broken-games/reads-clock.ts';
import { RUN_SEED, refbidEntry, smallConfig } from './tables.ts';

const LONG = 60_000;

describe('the property kit', () => {
  it('has one broken copy for every property', () => {
    expect([...new Set(brokenGames.map((game) => game.fails))].sort()).toEqual([...PROPERTIES].sort());
    expect(new Set(brokenGames.map((game) => game.name)).size).toBe(brokenGames.length);
  });

  it('passes refbid on every property', async () => {
    const report = await checkGameProperties(refbidEntry, refbidTesting, smallConfig);
    expect(report.failures.map(formatFailure)).toEqual([]);
    expect(report.failed).toEqual([]);
    // Nothing passed by checking nothing: every property looked at every match, and the hidden
    // variants and the public parts were really there to compare.
    for (const property of PROPERTIES) expect(report.checked[property]).toBe(smallConfig.tables.length * smallConfig.matches!);
    expect(report.variants).toBeGreaterThan(1000);
    expect(report.throughNextStep).toBeGreaterThan(500);
    expect(report.throughNextStep).toBeLessThan(report.variants);
    // Refbid gives other batches for the steps of its sequential tables, two of the three tables here
    // (four and five seats): the first n - 1 bids of twelve rounds, for the n viewers who are not
    // the bidder (the spectator among them), three times, in two matches.
    expect(report.hiddenBatches).toBe(12 * (3 * 4 + 4 * 5) * 3 * 2);
    expect(report.publicParts).toBeGreaterThan(0);
    expect(report.defaultActions).toBeGreaterThan(100);
    // Both bots of the entry played, in turn: 24 seats in all.
    expect(report.bots).toEqual({ random: 12, heuristic: 12 });
    await expect(runGameProperties(refbidEntry, refbidTesting, { ...smallConfig, replay: null })).resolves.toEqual(report);
  }, LONG);

  it('takes a game that gives no hiddenVariant as one whose hook answers null everywhere', async () => {
    // The hook is optional (engine contract, GameTesting): a game whose state hides nothing leaves it out.
    const { hiddenVariant: _variant, hiddenBatch: _batch, ...without } = refbidTesting;
    expect('hiddenVariant' in without).toBe(false);
    const report = await checkGameProperties(refbidEntry, without, smallConfig);
    expect(report.failures.map(formatFailure)).toEqual([]);
    // Every property still looked at every match; non-interference had nothing to compare.
    for (const property of PROPERTIES) expect(report.checked[property]).toBe(smallConfig.tables.length * smallConfig.matches!);
    expect(report.variants).toBe(0);
    expect(report.throughNextStep).toBe(0);
    expect(report.hiddenBatches).toBe(0);
    expect(report.publicParts).toBeGreaterThan(0);
    // Exactly as with a hook that answers null, also for a game that leaks: with nothing offered,
    // nothing is compared, and the leak that the real hook finds goes unseen.
    const answersNull: GameTesting<RefbidTypes> = { ...without, hiddenVariant: () => null };
    expect(await checkGameProperties(refbidEntry, answersNull, smallConfig)).toEqual(report);
    const only = { ...smallConfig, only: ['nonInterference' as const] };
    const leaking = await checkGameProperties(leaksNextPrize.entry, without, only);
    expect(leaking.failed).toEqual([]);
    expect(await checkGameProperties(leaksNextPrize.entry, answersNull, only)).toEqual(leaking);
    expect((await checkGameProperties(leaksNextPrize.entry, leaksNextPrize.testing, only)).failed).toEqual(['nonInterference']);
  }, LONG);

  for (const game of brokenGames) {
    it(`${game.name} (${game.wrong}) fails ${game.fails} and nothing else`, async () => {
      const report = await checkGameProperties(game.entry, game.testing, smallConfig);
      expect(report.failed).toEqual([game.fails]);
      expect(report.failures).toHaveLength(1);

      // The report names the game, the table, the seed and the step, and can be reproduced (FR-030).
      const failure = report.failures[0]!;
      expect(failure.property).toBe(game.fails);
      // The earliest step at which this run shows the fault, and what the kit says it saw.
      expect(failure.message).toMatch(game.found.says);
      expect(failure.step).toBe(game.found.step);
      expect(failure.game).toEqual({ id: 'refbid', rulesVersion: 1 });
      expect(smallConfig.tables.map((table) => table.label)).toContain(failure.table);
      expect(failure.seats).toBe(failure.teams.length);
      expect(failure.options).toEqual(smallConfig.tables.find((table) => table.label === failure.table)!.options);
      expect(failure.seed).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(failure.step)).toBe(true);
      expect(failure.message.length).toBeGreaterThan(0);
      const text = formatFailure(failure);
      for (const part of ['refbid', failure.table, failure.seed, `step ${failure.step}`, failure.reproduce, failure.reproducePowerShell]) expect(text).toContain(part);
      // The same case for a POSIX shell and for PowerShell.
      const named = `${failure.property}:${failure.tableIndex}:${failure.seed}`;
      expect(failure.reproduce).toBe(`CHOSEN8_KIT_REPLAY=${named} ${smallConfig.command!}`);
      expect(failure.reproducePowerShell).toBe(`$env:CHOSEN8_KIT_REPLAY='${named}'; ${smallConfig.command!}; Remove-Item Env:CHOSEN8_KIT_REPLAY`);
      expect(parseReplay(failure.reproducePowerShell)).toEqual(parseReplay(failure.reproduce));

      // Running only what the reproduce line names gives the same failure again.
      const replay = parseReplay(failure.reproduce);
      expect(replay).toEqual({ property: failure.property, table: failure.tableIndex, seed: failure.seed });
      const again = await checkGameProperties(game.entry, game.testing, { ...smallConfig, replay: replay! });
      expect(again.failures).toEqual([failure]);
      expect(Object.values(again.checked).reduce((sum, count) => sum + count, 0)).toBe(1);

      await expect(runGameProperties(game.entry, game.testing, { ...smallConfig, replay: null })).rejects.toThrow(failure.seed);
    }, LONG);
  }

  it('replays the case it is given, whatever the run seed would have played', async () => {
    // A match seed no match of this run has: the replay must play this one.
    const seed = RUN_SEED.replace('7e57c0de', 'c0ffee00');
    const report = await checkGameProperties(readsClock.entry, readsClock.testing, { ...smallConfig, replay: { property: 'determinism', table: 2, seed } });
    expect(report.failures.map((failure) => [failure.property, failure.tableIndex, failure.table, failure.seed])).toEqual([
      ['determinism', 2, smallConfig.tables[2]!.label, seed],
    ]);
    expect(report.replay).toEqual({ property: 'determinism', table: 2, seed });
    // The same case of a game that is right passes, and nothing else is looked at.
    const fine = await checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, replay: { property: 'determinism', table: 2, seed } });
    expect(fine.failures).toEqual([]);
    expect(fine.checked).toMatchObject({ determinism: 1, roundTrip: 0, nonInterference: 0 });
    await expect(checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, replay: { property: 'determinism', table: 9, seed } })).rejects.toThrow(/table 9/);
  }, LONG);

  it('checks only the properties it is asked for', async () => {
    const report = await checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, only: ['placements', 'bots'], matches: 1 });
    expect(Object.entries(report.checked).filter(([, count]) => count > 0).map(([name]) => name).sort()).toEqual(['bots', 'placements']);
  }, LONG);

  it('follows the case the environment names, and ignores it when asked for the whole run', async () => {
    const environment = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
    const before = environment[REPLAY_VARIABLE];
    const seed = RUN_SEED.replace('7e57c0de', 'c0ffee00');
    environment[REPLAY_VARIABLE] = `placements:1:${seed}`;
    try {
      const narrowed = await runGameProperties(refbidEntry, refbidTesting, smallConfig);
      expect(narrowed.replay).toEqual({ property: 'placements', table: 1, seed });
      expect(Object.values(narrowed.checked).reduce((sum, count) => sum + count, 0)).toBe(1);
      const whole = await runGameProperties(refbidEntry, refbidTesting, { ...smallConfig, replay: null, only: ['placements'] });
      expect(whole.replay).toBeNull();
      expect(whole.checked.placements).toBe(smallConfig.tables.length * smallConfig.matches!);
      environment[REPLAY_VARIABLE] = 'nothing a reproduce line would say';
      await expect(runGameProperties(refbidEntry, refbidTesting, smallConfig)).rejects.toThrow(/names a case as/);
    } finally {
      if (before === undefined) delete environment[REPLAY_VARIABLE];
      else environment[REPLAY_VARIABLE] = before;
    }
  }, LONG);

  it('seats every bot of the entry in a run, and fails the bots property for one that never sat', async () => {
    // Three bots. The third is as good as the others; it only has to get a seat to be checked at all.
    const entry: GameEntry<RefbidTypes> = { ...refbidEntry, bots: { ...refbidEntry.bots, third: { ...refbidEntry.bots['random']!, label: 'Third' } } };
    const pair = { ...smallConfig, tables: [refbidTable('sealed', 2)], only: ['bots'] as const };

    // One match at a table of two cannot seat three bots: whatever the run seed, one is left out and named.
    for (const digit of ['0', '1', '2', '3', '4', '5', '6', '7']) {
      const short = await checkGameProperties(entry, refbidTesting, { ...pair, matches: 1, seed: RUN_SEED.replace(/.$/, digit) });
      expect(short.failed).toEqual(['bots']);
      const failure = short.failures[0]!;
      const out = Object.keys(short.bots).filter((id) => short.bots[id] === 0);
      expect(out).toHaveLength(1);
      expect(Object.values(short.bots).reduce((sum, count) => sum + count, 0)).toBe(2);
      expect(failure.message).toContain(`bot "${out[0]}" of the entry sat in no match of this run`);
      for (const id of Object.keys(short.bots)) if (short.bots[id]! > 0) expect(failure.message).toContain(`"${id}" in 1 seat`);
      expect(failure).toMatchObject({ tableIndex: -1, seed: RUN_SEED.replace(/.$/, digit), reproduce: smallConfig.command });
      expect(formatFailure(failure)).toContain('this is about the whole run');
      expect(formatReport(short)).toContain(failure.message);

      // Two matches are four seats: every bot sits, whatever the run seed.
      const enough = await checkGameProperties(entry, refbidTesting, { ...pair, matches: 2, seed: RUN_SEED.replace(/.$/, digit) });
      expect(enough.failures).toEqual([]);
      expect(Object.values(enough.bots).sort()).toEqual([1, 1, 2]);
    }
  }, LONG);

  it('deals a replayed case as the run dealt it, not from its own seed', async () => {
    // Three bots at a table of two: which two sit in a match depends on where the run's deal had
    // got to. A replayed case finds its place in the run from its seed, so it seats exactly the bots
    // the run seated in that match. For eight run seeds: a replay dealt from its match seed alone
    // would agree with the run in a match here and there, and never in all sixteen.
    const entry: GameEntry<RefbidTypes> = { ...refbidEntry, bots: { ...refbidEntry.bots, third: { ...refbidEntry.bots['random']!, label: 'Third' } } };
    const pair = { ...smallConfig, tables: [refbidTable('sealed', 2)], only: ['bots'] as const };
    const starts = new Set<string>();
    for (const digit of ['0', '1', '2', '3', '4', '5', '6', '7']) {
      const seed = RUN_SEED.replace(/.$/, digit);
      // What the run seats in its first match alone, and in both: the second match is the difference.
      const first = await checkGameProperties(entry, refbidTesting, { ...pair, seed, matches: 1 });
      const both = await checkGameProperties(entry, refbidTesting, { ...pair, seed, matches: 2 });
      expect(both.failures).toEqual([]);
      const dealt = [first.bots, Object.fromEntries(Object.keys(both.bots).map((id) => [id, both.bots[id]! - first.bots[id]!]))];
      for (const match of [0, 1]) {
        const matchSeed = deriveSeed(seed, 110, 0, match);   // the kit's domain for match seeds (research R13)
        const replayed = await checkGameProperties(entry, refbidTesting, { ...pair, seed, matches: 2, replay: { property: 'bots', table: 0, seed: matchSeed } });
        expect(replayed.failures).toEqual([]);   // one match seats two of three bots, and that is no failure of the case
        expect(Object.values(replayed.bots).sort()).toEqual([0, 1, 1]);
        expect(replayed.bots).toEqual(dealt[match]);
      }
      starts.add(JSON.stringify(dealt));
    }
    // The run seeds do start the deal at different bots: the comparison above is not of one case eight times.
    expect(starts.size).toBe(3);
  }, LONG);

  it('reports a match that ends by the clock, and a bot that threw although no step counted it', async () => {
    // The match is capped one second after its first decision opens. The failing bot's slot would
    // only run out a second later, so the match ends with no step and no incident written.
    const entry: GameEntry<RefbidTypes> = {
      ...refbidEntry,
      bots: { failing: { label: 'Failing', strength: 0, decide: () => { throw new Error('bot down'); } } },
      standInBot: 'failing',
    };
    const report = await checkGameProperties(entry, refbidTesting, {
      ...smallConfig, tables: [refbidTable('sealed', 3)], matches: 1, only: ['termination', 'bots'],
      clock: { turnMs: 30_000, bankMs: 0, incrementMs: 0, matchCapMs: 1000 },
    });
    expect(report.failed).toEqual(['termination', 'bots']);
    expect(report.failures[0]).toMatchObject({ step: 0, message: 'the match ended as "cap", not by the game\'s own end' });
    expect(report.failures[1]).toMatchObject({ step: 0, message: 'bot "failing" in seat 0 threw on the decision after step 0: Error: bot down' });
  }, LONG);

  it('compares through the next step only when the batch is legal in both states', async () => {
    // A hook that is wrong on purpose: the next bidder's hand becomes cards nobody has, which no
    // other viewer's view shows, and it claims that this stays hidden through the next step. The bid
    // the match recorded is not legal in that state, so there is nothing to compare; resolving it
    // there anyway would play another card and fail a game that is right.
    const testing: GameTesting<RefbidTypes> = {
      hiddenVariant(state, viewer) {
        if (state.prize === null || state.firstBidder === null) return null;
        const bidder = (state.firstBidder + state.bids.filter((bid) => bid !== null).length) % state.hands.length;
        if (viewer === bidder) return null;
        return { state: { ...state, hands: state.hands.map((hand, seat) => (seat === bidder ? hand.map((card) => card + 100) : hand)) }, throughNextStep: true };
      },
    };
    const report = await checkGameProperties(refbidEntry, testing, { ...smallConfig, tables: [refbidTable('sequential', 4)], matches: 1, only: ['nonInterference'] });
    expect(report.failures.map(formatFailure)).toEqual([]);
    expect(report.variants).toBe(52 * 4 * 3);   // 52 open decisions, four viewers who are not the bidder, three draws
    expect(report.throughNextStep).toBe(0);
  }, LONG);

  it('asks for three hidden variants of every state for every viewer, each with a random source of its own', async () => {
    const asked = new Map<RefbidState, Map<number | 'spectator', number[]>>();
    const testing: GameTesting<RefbidTypes> = {
      hiddenVariant(state, viewer, rng) {
        const mine = asked.get(state) ?? new Map<number | 'spectator', number[]>();
        asked.set(state, mine);
        mine.set(viewer, [...(mine.get(viewer) ?? []), rng.next()]);
        return refbidTesting.hiddenVariant(state, viewer, rng);
      },
    };
    const report = await checkGameProperties(refbidEntry, testing, { ...smallConfig, tables: [refbidTable('sealed', 3)], matches: 1, only: ['nonInterference'] });
    expect(report.failures).toEqual([]);
    expect(asked.size).toBe(14);   // the first state and the one after each of thirteen rounds
    for (const viewers of asked.values()) {
      expect([...viewers.keys()]).toEqual([0, 1, 2, 'spectator']);
      for (const draws of viewers.values()) expect(new Set(draws).size).toBe(3);
    }
    const all = [...asked.values()].flatMap((viewers) => [...viewers.values()].flat());
    expect(new Set(all).size).toBe(14 * 4 * 3);
  }, LONG);

  it('asks for three other batches of every step for every viewer, each with a random source of its own', async () => {
    const asked = new Map<RefbidState, Map<number | 'spectator', number[]>>();
    const testing: GameTesting<RefbidTypes> = {
      hiddenVariant: () => null,
      hiddenBatch(state, viewer, batch, rng) {
        const mine = asked.get(state) ?? new Map<number | 'spectator', number[]>();
        asked.set(state, mine);
        mine.set(viewer, [...(mine.get(viewer) ?? []), rng.next()]);
        return refbidTesting.hiddenBatch!(state, viewer, batch, rng);
      },
    };
    const report = await checkGameProperties(refbidEntry, testing, { ...smallConfig, tables: [refbidTable('sequential', 3)], matches: 1, only: ['nonInterference'] });
    expect(report.failures).toEqual([]);
    expect(asked.size).toBe(39);   // one state before each of 39 steps: thirteen rounds of three bids
    for (const viewers of asked.values()) {
      // Every seat and the spectator: a leak to the spectator alone is one too.
      expect([...viewers.keys()]).toEqual([0, 1, 2, 'spectator']);
      for (const draws of viewers.values()) expect(new Set(draws).size).toBe(3);
    }
    const all = [...asked.values()].flatMap((viewers) => [...viewers.values()].flat());
    expect(new Set(all).size).toBe(39 * 4 * 3);
    // What the game gave was counted: the first two bids of twelve rounds, for the three viewers who are not the bidder, three times.
    expect(report.hiddenBatches).toBe(12 * 2 * 3 * 3);
  }, LONG);

  it('refuses a run it cannot repeat: a seed that is not 64 hex characters, or no table', async () => {
    await expect(checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, seed: 'abc' })).rejects.toThrow(/seed/);
    await expect(checkGameProperties(refbidEntry, refbidTesting, { ...smallConfig, tables: [] })).rejects.toThrow(/table/);
  });
});
