// Golden replays of refbid version 1 (engine contract, section 9; tasks T049): how the freeze of the
// published rules version is checked. Each file in `golden/` is one recorded match: its config, its
// steps, the hash of the state and of the events after every step, the outcome and the facts. Each
// is replayed here through `initialState` and `applyStep`, the functions the host uses, and any
// difference fails. A change that makes this fail changes what refbid version 1 does: it belongs in
// a new rules version, not in this one.
//
// The files were made by the simulator from a made-up run seed and the registry's bots, never from
// a live match (engine contract, section 6, rule 7):
//
//   node tools/sim/match.ts --game refbid --table 0,7,12,17,18 --matches 1 --seed 2049 --golden games/refbid/rules/test/golden
//
// The file runs unchanged under Vitest on Node and under `bun test`, on every change and nightly.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkGolden, goldenText } from '@chosen8/engine-testkit';
import type { GoldenReplay } from '@chosen8/engine-testkit';
import { describe, expect, it } from 'vitest';
import { refbid } from '../src/index.ts';
import type { RefbidTypes } from '../src/index.ts';

const DIR = join(import.meta.dirname, 'golden');
const files = readdirSync(DIR, { withFileTypes: true }).filter((file) => file.isFile() && file.name.endsWith('.json')).map((file) => file.name).sort();
const replays = files.map((name) => {
  const text = readFileSync(join(DIR, name), 'utf8');
  return { name, text, golden: JSON.parse(text) as GoldenReplay<RefbidTypes> };
});

describe('refbid version 1 against its golden replays', () => {
  it('has a handful of them: both variants, team tables, and tables of 2, 5 and 8 seats', () => {
    expect(files).toEqual([
      'refbid-v1-table00-c7d4fcc3.json', 'refbid-v1-table07-d0b8415b.json', 'refbid-v1-table12-966538c3.json',
      'refbid-v1-table17-ca2d2f4e.json', 'refbid-v1-table18-1cf27696.json',
    ]);
    expect(replays.map(({ golden }) => golden.table)).toEqual([
      'sealed, 2 seats', 'sequential, 5 seats', 'sealed, 8 seats', 'sequential, 4 seats in teams 0 1 0 1', 'sealed, 5 seats in teams 0 0 0 1 1',
    ]);
    // Whole matches: thirteen rounds each, one step a round when sealed and one a bid when sequential.
    expect(replays.map(({ golden }) => golden.steps.length)).toEqual([13, 65, 13, 52, 13]);
    for (const { golden } of replays) {
      expect(golden.config).toMatchObject({ v: 1, gameId: 'refbid', rulesVersion: 1 });
      // Bots in every seat: nothing here was played by a person.
      expect(golden.config.seats.every((seat) => seat.occupant.kind === 'bot')).toBe(true);
      expect(golden.facts).toHaveLength(golden.config.seats.length);
    }
  });

  for (const { name, text, golden } of replays) {
    it(`${name} (${golden.table}): the rules replay it exactly`, () => {
      expect(checkGolden(refbid, golden)).toBeNull();
      // The file is as the simulator writes it, so making it again changes no byte.
      expect(goldenText(golden)).toBe(text);
    });
  }

  it('a changed rule fails every one of them, at the step where it first shows', () => {
    // R7 changed: the lowest unmatched bid wins the prize. Every state up to the first reveal is the same.
    const lowestWins = {
      ...refbid,
      resolve(...args: Parameters<typeof refbid.resolve>) {
        const out = refbid.resolve(...args);
        const before = args[0].rounds.length;
        const round = out.state.rounds[before];
        if (round === undefined) return out;
        const unmatched = round.bids.filter((bid) => round.bids.filter((other) => other === bid).length === 1);
        if (unmatched.length < 2) return out;
        const winner = round.bids.indexOf(Math.min(...unmatched));
        const scores = args[0].scores.map((score, seat) => (seat === winner ? score + round.prize : score));
        return { state: { ...out.state, scores, rounds: [...out.state.rounds.slice(0, before), { ...round, winner }] }, events: out.events };
      },
    };
    const found = replays.map(({ golden }) => checkGolden(lowestWins, golden));
    for (const difference of found) expect(difference).toMatch(/^the state after step \d+ differs$/);
    // A sealed round reveals in its one step; the first round of five sequential seats in its fifth.
    expect(found[1]).toBe('the state after step 5 differs');
    // A changed number is caught as well: fourteen cards in a hand, so another first state.
    const moreCards = { ...refbid, setup: (...args: Parameters<typeof refbid.setup>) => { const state = refbid.setup(...args); return { ...state, hands: state.hands.map((hand) => [...hand, 14]) }; } };
    for (const { golden } of replays) expect(checkGolden(moreCards, golden)).toBe('the state before the first step differs');
  });
});
