// Golden replays (engine contract, section 9; tasks T049): a recorded match is replayed through
// `initialState` and `applyStep`, and any difference from what was recorded is named.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { refbid, refbidTable } from '@chosen8/refbid-rules';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { checkGolden, goldenOf, goldenText, playMatch, stateHash } from '../src/index.ts';
import type { GoldenReplay } from '../src/index.ts';
import { neverEnds } from './broken-games/never-ends.ts';
import { RUN_SEED, refbidEntry } from './tables.ts';

const sealed = playMatch(refbidEntry, { table: refbidTable('sealed', 3), seed: RUN_SEED });
const sequential = playMatch(refbidEntry, { table: refbidTable('sequential', [0, 1, 0, 1]), seed: RUN_SEED });

/** A golden replay as its file gives it back. */
function stored(golden: GoldenReplay<RefbidTypes>): GoldenReplay<RefbidTypes> {
  return JSON.parse(goldenText(golden)) as GoldenReplay<RefbidTypes>;
}

describe('goldenOf', () => {
  it('records the config, maxSteps, every step with the hashes after it, the outcome and the facts', () => {
    const golden = goldenOf(sequential);
    expect(golden.golden).toBe(1);
    expect(golden.table).toBe('sequential, 4 seats in teams 0 1 0 1');
    expect(golden.config).toEqual(sequential.config);
    expect(golden.maxSteps).toBe(52);
    const HASH = /^[0-9a-f]{64}$/;
    expect(golden.initial).toEqual({ state: expect.stringMatching(HASH), views: expect.stringMatching(HASH), decision: expect.stringMatching(HASH) });
    expect(golden.steps.map((step) => step.step)).toEqual(Array.from({ length: 52 }, (_, index) => index + 1));
    for (const step of golden.steps) {
      expect(step.batch).toHaveLength(1);
      expect(Object.keys(step.batch[0]!).sort()).toEqual(['action', 'seat']);   // who acted (`by`) is the host's record, not the replay's
      expect(step.state).toMatch(/^[0-9a-f]{64}$/);
      expect(step.events).toMatch(/^[0-9a-f]{64}$/);
      expect(step.views).toMatch(/^[0-9a-f]{64}$/);
      expect(step.decision).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(step).sort()).toEqual(['batch', 'decision', 'events', 'state', 'step', 'views']);   // one hash for all the views, none per viewer
    }
    expect(new Set(golden.steps.map((step) => step.state)).size).toBe(52);
    expect(new Set(golden.steps.map((step) => step.views)).size).toBe(52);
    // The views are every seat's in order and then the spectator's, in one list; the decision after the last step is null.
    const last = sequential.states[52]!;
    expect(golden.steps[51]!.views).toBe(stateHash([0, 1, 2, 3, 'spectator' as const].map((viewer) => refbid.view(last, viewer))));
    expect(golden.steps[51]!.decision).toBe(stateHash(null));
    expect(golden.initial.decision).toBe(stateHash(refbid.decision(sequential.states[0]!)));
    expect(golden.outcome).toEqual(sequential.end.how === 'finished' ? sequential.end.result.outcome : null);
    expect(golden.facts).toEqual(sequential.end.how === 'finished' ? sequential.end.result.facts : null);
  });

  it('gives the same file text for the same match, and one line for each step', () => {
    const text = goldenText(goldenOf(sealed));
    expect(goldenText(goldenOf(playMatch(refbidEntry, { table: refbidTable('sealed', 3), seed: RUN_SEED })))).toBe(text);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.split('\n').filter((line) => line.startsWith('{"batch"'))).toHaveLength(13);
    expect(stored(goldenOf(sealed))).toEqual(goldenOf(sealed));
  });

  it('refuses a match that did not play to the game\'s own end', () => {
    expect(() => goldenOf(playMatch(neverEnds.entry, { table: refbidTable('sealed', 3), seed: RUN_SEED }))).toThrow(/played to its end/);
    expect(() => goldenOf(playMatch(refbidEntry, { table: refbidTable('sealed', 3), seed: RUN_SEED, maxSteps: 4 }))).toThrow(/played to its end/);
  });
});

describe('checkGolden', () => {
  it('passes the rules that recorded the match', () => {
    expect(checkGolden(refbid, stored(goldenOf(sealed)))).toBeNull();
    expect(checkGolden(refbid, stored(goldenOf(sequential)))).toBeNull();
  });

  it('names the first step at which a state, an event or the setup differs', () => {
    const golden = stored(goldenOf(sequential));
    const other = '0'.repeat(64);
    const withStep = (index: number, change: object): GoldenReplay<RefbidTypes> =>
      ({ ...golden, steps: golden.steps.map((step, at) => (at === index ? { ...step, ...change } : step)) });
    expect(checkGolden(refbid, { ...golden, initial: { ...golden.initial, state: other } })).toBe('the state before the first step differs');
    expect(checkGolden(refbid, withStep(6, { state: other }))).toBe('the state after step 7 differs');
    expect(checkGolden(refbid, withStep(6, { events: other }))).toBe('the events of step 7 differ');
    // Another card laid in step 3: the state after it is another one.
    const bid = golden.steps[2]!.batch[0]!;
    const hand = Array.from({ length: 13 }, (_, index) => index + 1).filter((card) => card !== bid.action.bid);
    expect(checkGolden(refbid, withStep(2, { batch: [{ seat: bid.seat, action: { bid: hand[0]! } }] }))).toMatch(/of step 3 differ|after step 3 differs/);
    // Another seed deals another deck.
    expect(checkGolden(refbid, { ...golden, config: { ...golden.config, seed: golden.config.seed.replace(/^../, 'ab') } })).toBe('the state before the first step differs');
  });

  it('names the first step at which a view or a decision differs, and another maxSteps', () => {
    const golden = stored(goldenOf(sequential));
    const other = '0'.repeat(64);
    const withStep = (index: number, change: object): GoldenReplay<RefbidTypes> =>
      ({ ...golden, steps: golden.steps.map((step, at) => (at === index ? { ...step, ...change } : step)) });
    expect(checkGolden(refbid, { ...golden, initial: { ...golden.initial, views: other } })).toBe('the views before the first step differ');
    expect(checkGolden(refbid, { ...golden, initial: { ...golden.initial, decision: other } })).toBe('the decision before the first step differs');
    expect(checkGolden(refbid, withStep(6, { views: other }))).toBe('the views after step 7 differ');
    expect(checkGolden(refbid, withStep(6, { decision: other }))).toBe('the decision after step 7 differs');
    expect(checkGolden(refbid, withStep(51, { decision: other }))).toBe('the decision after step 52 differs');
    expect(checkGolden(refbid, { ...golden, maxSteps: 51 })).toBe('maxSteps differs: 52 for this table, 51 in the replay');

    // Rules changed where no state, event, outcome or fact shows it.
    // A view: the spectator is shown the scores one higher once the fourth round is over. Every seat's view is as it was.
    const spectator = { ...refbid, view: (...args: Parameters<typeof refbid.view>) => {
      const view = refbid.view(...args);
      return args[1] === 'spectator' && args[0].rounds.length >= 4 ? { ...view, scores: view.scores.map((score) => score + 1) } : view;
    } };
    expect(checkGolden(spectator, golden)).toBe('the views after step 16 differ');
    // One seat's view from the start.
    const lastSeat = { ...refbid, view: (...args: Parameters<typeof refbid.view>) => (args[1] === 3 ? { ...refbid.view(...args), note: 1 } : refbid.view(...args)) };
    expect(checkGolden(lastSeat, golden)).toBe('the views before the first step differ');
    // The content of a decision: a second more to answer from the third decision on.
    const slower = { ...refbid, decision: (...args: Parameters<typeof refbid.decision>) => {
      const open = refbid.decision(...args);
      return open === null || args[0].bids.filter((bid) => bid !== null).length !== 2 || args[0].rounds.length > 0 ? open : { ...open, turnMs: 31_000 };
    } };
    expect(checkGolden(slower, golden)).toBe('the decision after step 2 differs');
    // The step limit of the version.
    expect(checkGolden({ ...refbid, maxSteps: (...args: Parameters<typeof refbid.maxSteps>) => refbid.maxSteps(...args) + 1 }, golden)).toBe('maxSteps differs: 53 for this table, 52 in the replay');
    expect(checkGolden({ ...refbid, maxSteps: () => { throw new Error('no limit'); } }, golden)).toBe('the rules failed while the replay was played: Error: no limit');
  });

  it('names a changed rule that leaves every state alone: the outcome and the facts', () => {
    const golden = stored(goldenOf(sealed));
    const reason = { ...refbid, outcome: (...args: Parameters<typeof refbid.outcome>) => ({ ...refbid.outcome(...args), reason: 'done' }) };
    expect(checkGolden(reason, golden)).toBe('the outcome differs at $.reason: "complete" against "done"');
    const facts = { ...refbid, facts: (...args: Parameters<NonNullable<typeof refbid.facts>>) => refbid.facts!(...args).map((fact) => ({ ...fact, score: fact.score + 1 })) };
    expect(checkGolden(facts, golden)).toMatch(/^the facts differ at \$\[0\]\.score/);
  });

  it('names a match that is longer or shorter than its replay, and rules that fail', () => {
    const golden = stored(goldenOf(sealed));
    expect(checkGolden(refbid, { ...golden, steps: golden.steps.slice(0, 12) })).toBe('the match is not over after step 12, the last of the replay');
    const extra = { ...golden.steps[12]!, step: 14 };
    expect(checkGolden(refbid, { ...golden, steps: [...golden.steps, extra] })).toBe('the match is over after step 13, the replay goes on to step 14');
    expect(checkGolden(refbid, { ...golden, steps: golden.steps.map((step, index) => (index === 4 ? { ...step, step: 9 } : step)) })).toBe('the steps are not numbered from 1 without gaps at step 5');
    const failing = { ...refbid, resolve: () => { throw new Error('no rules'); } };
    expect(checkGolden(failing, golden)).toBe('the rules failed while the replay was played: Error: no rules');
  });

  it('refuses a replay of another game or version, and something that is no replay', () => {
    const golden = stored(goldenOf(sealed));
    expect(checkGolden({ ...refbid, rulesVersion: 2 }, golden)).toBe('the replay is of refbid version 1, the definition is refbid version 2');
    expect(checkGolden(refbid, { ...golden, golden: 2 as 1 })).toBe('this is not a golden replay of format 1');
    expect(checkGolden(refbid, null as unknown as GoldenReplay<RefbidTypes>)).toBe('this is not a golden replay of format 1');
    // A file without the views, the decisions and maxSteps is none either: it would check less than it seems to.
    const { maxSteps: _limit, ...without } = golden;
    expect(checkGolden(refbid, without as GoldenReplay<RefbidTypes>)).toBe('this is not a golden replay of format 1');
    expect(checkGolden(refbid, { ...golden, initial: golden.initial.state as unknown as GoldenReplay<RefbidTypes>['initial'] })).toBe('this is not a golden replay of format 1');
  });
});
