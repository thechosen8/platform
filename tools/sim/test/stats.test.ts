// The simulator's summary statistics (tasks T035). The file runs unchanged under Vitest on Node and
// under `bun test`.
import { describe, expect, it } from 'vitest';
import { addMatch, formatStats, runStats, tableStats } from '../stats.ts';

describe('the summary statistics', () => {
  it('count matches, finishes, steps, places by seat, refused bot answers and autopilot uses for each table', () => {
    const table = tableStats(4, 'three seats', 3);
    addMatch(table, { finished: true, steps: 13, places: [1, 2, 2], rejectedBotActions: 0, autopilotUses: 0 });
    addMatch(table, { finished: true, steps: 9, places: [3, 1, 2], rejectedBotActions: 2, autopilotUses: 1 });
    addMatch(table, { finished: false, steps: 20, places: null, rejectedBotActions: 1, autopilotUses: 0 });
    expect(table).toEqual({
      table: 4, label: 'three seats', seats: 3, matches: 3, finished: 2, steps: { total: 42, min: 9, max: 20 },
      places: [[1, 0, 1], [1, 1, 0], [0, 2, 0]], rejectedBotActions: 3, autopilotUses: 1,
    });

    const run = runStats([table]);
    expect(run).toMatchObject({ matches: 3, finished: 2, finishRate: 0.6667, steps: { mean: 14, min: 9, max: 20 }, rejectedBotActions: 3, autopilotUses: 1 });
    // The mean place is over the matches that gave a result: seat 0 was first and third.
    expect(run.tables[0]).toMatchObject({ finishRate: 0.6667, meanSteps: 14, meanPlace: [2, 1.5, 2] });
  });

  it('add the tables up to the run, and leave an unplayed table out of the least and the most', () => {
    const one = tableStats(0, 'one', 2);
    const two = tableStats(1, 'two', 2);
    const none = tableStats(2, 'none', 2);
    addMatch(one, { finished: true, steps: 13, places: [1, 2], rejectedBotActions: 0, autopilotUses: 0 });
    addMatch(two, { finished: true, steps: 26, places: [1, 1], rejectedBotActions: 0, autopilotUses: 0 });
    addMatch(two, { finished: true, steps: 27, places: [2, 1], rejectedBotActions: 4, autopilotUses: 0 });
    const run = runStats([one, two, none]);
    expect(run).toMatchObject({ matches: 3, finished: 3, finishRate: 1, steps: { mean: 22, min: 13, max: 27 }, rejectedBotActions: 4 });
    expect(run.tables.map((table) => table.meanPlace)).toEqual([[1, 2], [1.5, 1], [0, 0]]);
    expect(runStats([])).toMatchObject({ matches: 0, finished: 0, finishRate: 1, steps: { mean: 0, min: 0, max: 0 } });
  });

  it('ignore a place that is none of the table\'s', () => {
    const table = tableStats(0, 'two', 2);
    addMatch(table, { finished: true, steps: 1, places: [0, 3, 1], rejectedBotActions: 0, autopilotUses: 0 });
    expect(table.places).toEqual([[0, 0], [0, 0]]);
  });

  it('are printed as one line for the run and one for each table that was played', () => {
    const one = tableStats(0, 'one', 2);
    addMatch(one, { finished: true, steps: 13, places: [1, 2], rejectedBotActions: 0, autopilotUses: 0 });
    addMatch(one, { finished: false, steps: 13, places: null, rejectedBotActions: 1, autopilotUses: 0 });
    expect(formatStats(runStats([one, tableStats(1, 'unplayed', 2)]))).toEqual([
      'matches 2, finished 1 (finish rate 50%), steps mean 13 min 13 max 13, rejected bot actions 1, autopilot uses 0',
      '  table 0 (one): matches 2, finish rate 50%, steps mean 13 max 13, mean place by seat 1 2, rejected bot actions 1, autopilot uses 0',
    ]);
    const all = tableStats(0, 'all', 2);
    addMatch(all, { finished: true, steps: 1, places: [1, 2], rejectedBotActions: 0, autopilotUses: 0 });
    expect(formatStats(runStats([all]))[0]).toContain('finish rate 100%');
  });
});
