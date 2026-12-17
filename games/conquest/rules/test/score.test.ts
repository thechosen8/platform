// Bell scoring, ranking tiebreakers, Adrift and Rekindle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PARAMS, SEATS, bellAfterTide, bellMultiplier, createMatch, isOver, matchTides, ranking, rekindleTargets, resolveTide } from '../src/index.ts';
import type { BellScore, MatchState } from '../src/index.ts';
import { DRAFT1_PARAMS, bySeat, position } from './helpers.ts';

test('Bell after even Tides only, with breakdown; Bell 8 counts the same by default, double with finalBellMultiplier 2', () => {
  // Seat 0: full Reach 0 + Heartring 40. Seat 1: one shard.
  const cells = { 0: [0, 1], 1: [0, 1], 2: [0, 1], 3: [0, 1], 4: [0, 1], 40: [0, 1], 5: [1, 1] } as const;
  const odd = resolveTide(position({ ...cells }, 0), []);
  assert.equal(odd.events.some((e) => e.type === 'bell'), false);
  assert.equal(odd.state.bells.length, 0);

  const even = resolveTide(position({ ...cells }, 1), []);
  const bell = even.events.find((e) => e.type === 'bell');
  assert.ok(bell && bell.type === 'bell');
  assert.equal(bell.bell, 1);
  const s0 = bell.scores[0] as BellScore;
  assert.deepEqual(
    [s0.shards, s0.heartring, s0.completeReaches, s0.shardGlow, s0.heartringGlow, s0.reachGlow, s0.multiplier, s0.glow],
    [6, 1, [0], 6, 1, 3, 1, 10],
  );
  assert.equal(even.state.glow[0], 10);
  assert.equal(even.state.glow[1], 1);

  const before: MatchState = position({ ...cells }, 15);
  before.glow = [100, 50, 0, 0, 0, 0, 0, 0];
  const last = resolveTide(before, []);
  const b8 = last.events.find((e) => e.type === 'bell');
  assert.ok(b8 && b8.type === 'bell');
  assert.equal(b8.bell, 8);
  assert.equal(b8.scores[0]?.multiplier, 1);
  assert.equal(b8.scores[0]?.glow, 10);
  assert.equal(b8.scores[0]?.total, 110);
  assert.deepEqual(last.state.glow.slice(0, 2), [110, 51]);

  const doubled: MatchState = position({ ...cells }, 15, { finalBellMultiplier: 2 });
  doubled.glow = [100, 50, 0, 0, 0, 0, 0, 0];
  const d8 = resolveTide(doubled, []).events.find((e) => e.type === 'bell');
  assert.ok(d8 && d8.type === 'bell');
  assert.equal(d8.scores[0]?.multiplier, 2);
  assert.equal(d8.scores[0]?.glow, 20);
  assert.equal(d8.scores[0]?.total, 120);
  assert.equal(isOver(last.state), true);
  const end = last.events.at(-1);
  assert.equal(end?.type, 'matchEnd');
});

function withBell8(glow: number[], bell8: number[], s: MatchState): MatchState {
  s.glow = glow;
  s.tide = 16;
  const scores: BellScore[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    const g = bell8[seat] ?? 0;
    scores.push({
      seat,
      shards: 0,
      heartring: 0,
      completeReaches: [],
      scoringShards: 0,
      scoringHeartring: 0,
      dimShards: 0,
      unlitReaches: [],
      shardGlow: 0,
      heartringGlow: 0,
      reachGlow: 0,
      subtotal: g / 2,
      multiplier: 2,
      glow: g,
      total: glow[seat] ?? 0,
    });
  }
  s.bells = [{ bell: 8, tide: 16, scores }];
  return s;
}

test('ranking: total Glow, then Bell 8 Glow, then shards, then sparks; full ties share the place', () => {
  // Seats 0-3 tie on total 50. Seat 0 wins Bell 8 tiebreak. Seats 1 and 2 tie on Bell 8, seat 1 has more shards.
  // Seat 2 vs 3: same Bell 8 and shards, seat 2 more sparks. Seats 4 and 5 fully tied.
  const s = position({ 0: [1, 1], 1: [1, 1], 2: [2, 5], 3: [3, 2], 5: [4, 1], 6: [5, 1] });
  withBell8([50, 50, 50, 50, 10, 10, 5, 0], [20, 10, 10, 10, 4, 4, 2, 0], s);
  // seat 3 needs as many shards as seat 2 for the sparks tiebreak to decide
  const r = ranking(s);
  assert.deepEqual(
    r.map((p) => [p.seat, p.place]),
    [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 5],
      [6, 7],
      [7, 8],
    ],
  );
  assert.equal(r[2]?.sparks, 5);
  assert.equal(r[3]?.sparks, 2);
});

test('Adrift guild keeps its Glow, Rekindles its base income as one force and re-enters', () => {
  const s = position({ 1: [3, 4], 20: [null, 1] });
  s.glow = [7, 0, 0, 0, 0, 0, 0, 0];
  // Seat 0 is Adrift. Its home left wing (1) has 4 sparks: not a target. Neutral 20 is.
  assert.equal(rekindleTargets(s, 0).includes(1), false);
  assert.equal(rekindleTargets(s, 0).includes(20), true);
  const { state, events } = resolveTide(s, bySeat({ 0: { rekindle: { shard: 20 } } }));
  assert.ok(events.some((e) => e.type === 'rekindle' && e.count === 4 && e.shard === 20));
  assert.deepEqual(state.shards[20], { owner: 0, sparks: 2 }); // 4 vs strength 2
  assert.ok(events.some((e) => e.type === 'reenter' && e.seat === 0));
  assert.equal(state.glow[0], 7);
});

test('Rekindle on an enemy-held home shard with 2 or fewer sparks', () => {
  const s = position({ 2: [3, 2], 3: [3, 5] });
  for (const sh of s.shards) {
    if (sh.owner === null) {
      sh.owner = 4; // no neutral shards anywhere
      sh.sparks = 6;
    }
  }
  s.shards[2] = { owner: 3, sparks: 2 };
  assert.deepEqual(rekindleTargets(s, 0), [2]);
  const { state } = resolveTide(s, bySeat({ 0: { rekindle: { shard: 2 } } }));
  assert.deepEqual(state.shards[2], { owner: 0, sparks: 1 }); // 4 vs 3
});

test('Rekindle fallback: no shard qualifies, so the home shards with the fewest sparks qualify', () => {
  const s = position({});
  for (const sh of s.shards) {
    sh.owner = 5;
    sh.sparks = 6;
  }
  s.shards[1] = { owner: 5, sparks: 3 };
  s.shards[3] = { owner: 5, sparks: 3 };
  s.shards[4] = { owner: 5, sparks: 4 };
  assert.deepEqual(rekindleTargets(s, 0), [1, 3]);
  const { state, events } = resolveTide(s, bySeat({ 0: { rekindle: { shard: 3 } } }));
  assert.deepEqual(state.shards[3], { owner: 5, sparks: 0 }); // 4 vs 4: rule 8, owner among tied
  assert.equal(events.some((e) => e.type === 'reenter'), false);
});

test('a guild that loses its last shard goes Adrift (event) and stays ranked by banked Glow', () => {
  const s = position({ 3: [0, 0], 8: [1, 5] });
  s.glow = [30, 0, 0, 0, 0, 0, 0, 0];
  const { state, events } = resolveTide(s, bySeat({ 1: { drifts: [{ from: 8, to: 3, count: 5 }] } }));
  assert.ok(events.some((e) => e.type === 'adrift' && e.seat === 0));
  assert.equal(state.shards[3]?.owner, 1);
  assert.equal(ranking(state)[0]?.seat, 0);
});

test('unlit scoring: a Dim shard scores no Glow and breaks the complete-Reach bonus', () => {
  // Seat 0 owns Reach 0 with its gate Dim, plus a Dim Heartring 40 and a lit Heartring 41.
  const cells = { 0: [0, 2], 1: [0, 1], 2: [0, 1], 3: [0, 1], 4: [0, 0], 40: [0, 0], 41: [0, 3] } as const;
  const { events } = resolveTide(position(cells, 1), []);
  const bell = events.find((e) => e.type === 'bell');
  assert.ok(bell && bell.type === 'bell');
  const sc = bell.scores[0] as BellScore;
  assert.deepEqual(
    [sc.shards, sc.scoringShards, sc.dimShards, sc.heartring, sc.scoringHeartring, sc.completeReaches, sc.unlitReaches, sc.glow],
    [7, 5, 2, 2, 1, [], [0], 5 + 1],
  );
  // With unlit scoring off (draft 1), Dim shards score like any other.
  const off = resolveTide(position(cells, 1, DRAFT1_PARAMS), []).events.find((e) => e.type === 'bell');
  assert.ok(off && off.type === 'bell');
  assert.deepEqual([off.scores[0]?.scoringShards, off.scores[0]?.completeReaches, off.scores[0]?.glow], [7, [0], 7 + 2 + 3]);
});

test('createMatch stores the default params; overrides are kept and survive JSON', () => {
  const s = createMatch(4);
  assert.deepEqual(s.params, { ...DEFAULT_PARAMS });
  assert.deepEqual(
    [s.params.unlit, s.params.incomeDivisor, s.params.reachIncomeBonus, s.params.catchUpIncome, s.params.baseIncome, s.params.bellTollFrom, s.params.bellTollAmount],
    ['glow', 3, 1, 0, 4, 1, 1],
  );
  const t = createMatch(4, { baseIncome: 5, unlit: 'off' });
  assert.equal(t.params.baseIncome, 5);
  assert.equal(t.params.unlit, 'off');
  assert.equal(t.params.incomeDivisor, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(t)), t);
  assert.deepEqual(resolveTide(t, []).state.params, t.params);
});

test('Bell toll: after scoring, every lit owned shard loses 1 spark; a shard at 1 goes Dim; neutrals are not tolled', () => {
  const cells = { 0: [0, 8], 1: [0, 1], 2: [0, 0], 3: [1, 3], 40: [null, 3] } as const;
  const { state, events } = resolveTide(position(cells, 1), []);
  const bell = events.find((e) => e.type === 'bell');
  assert.ok(bell && bell.type === 'bell');
  // Scored before the toll: seat 0 has 2 lit shards (0 and 1), shard 2 is Dim.
  assert.equal(bell.scores[0]?.scoringShards, 2);
  assert.deepEqual(bell.toll, [
    { shard: 0, owner: 0, sparksBefore: 8, lost: 1, sparksAfter: 7, dimmed: false },
    { shard: 1, owner: 0, sparksBefore: 1, lost: 1, sparksAfter: 0, dimmed: true },
    { shard: 3, owner: 1, sparksBefore: 3, lost: 1, sparksAfter: 2, dimmed: false },
  ]);
  assert.deepEqual(
    [0, 1, 2, 3, 40].map((i) => state.shards[i]),
    [
      { owner: 0, sparks: 7 },
      { owner: 0, sparks: 0 },
      { owner: 0, sparks: 0 },
      { owner: 1, sparks: 2 },
      { owner: null, sparks: 3 },
    ],
  );
  // No toll on odd Tides, and none when the lever is off.
  assert.equal(resolveTide(position(cells, 0), []).state.shards[0]?.sparks, 8);
  const off = resolveTide(position(cells, 1, { bellTollFrom: 0 }), []);
  assert.equal(off.state.shards[0]?.sparks, 8);
  const offBell = off.events.find((e) => e.type === 'bell');
  assert.deepEqual(offBell && offBell.type === 'bell' ? offBell.toll : null, []);
});

test('Bell toll variants: a threshold tolls only shards at or above it', () => {
  const cells = { 0: [0, 8], 1: [0, 1], 3: [0, 6], 4: [0, 2] } as const;
  const two = resolveTide(position(cells, 1, { bellTollFrom: 2 }), []).state;
  assert.deepEqual([0, 1, 3, 4].map((i) => state0(two, i)), [7, 1, 5, 1]);
  const six = resolveTide(position(cells, 1, { bellTollFrom: 6, bellTollAmount: 2 }), []).state;
  assert.deepEqual([0, 1, 3, 4].map((i) => state0(six, i)), [6, 1, 4, 2]);
});

function state0(s: MatchState, i: number): number {
  return s.shards[i]?.sparks ?? -1;
}

test('optional tidesPerBell: Bells ring every third Tide and the match lasts 24 Tides', () => {
  const p = { tidesPerBell: 3 };
  assert.equal(matchTides(createMatch(1, p).params), 24);
  assert.equal(matchTides(createMatch(1).params), 16);
  assert.deepEqual([2, 3, 6, 24, 25].map((t) => bellAfterTide(createMatch(1, p).params, t)), [null, 1, 2, 8, null]);
  let s = createMatch(1, p);
  const bells: number[] = [];
  while (!isOver(s)) {
    const r = resolveTide(s, []);
    for (const e of r.events) if (e.type === 'bell') bells.push(e.tide);
    s = r.state;
  }
  assert.equal(s.tide, 24);
  assert.deepEqual(bells, [3, 6, 9, 12, 15, 18, 21, 24]);
  assert.equal(s.bells.at(-1)?.scores[0]?.multiplier, 1);
});

test('optional Bell weights and a final-Bell multiplier of 1', () => {
  const cells = { 0: [0, 3] } as const;
  const flat = resolveTide(position(cells, 15, { finalBellMultiplier: 1 }), []).events.find((e) => e.type === 'bell');
  assert.equal(flat && flat.type === 'bell' ? flat.scores[0]?.glow : null, 1);
  const rising = resolveTide(position(cells, 5, { bellWeights: [1, 1, 3, 1, 1, 1, 1, 1] }), []).events.find((e) => e.type === 'bell');
  assert.deepEqual(rising && rising.type === 'bell' ? [rising.bell, rising.scores[0]?.multiplier, rising.scores[0]?.glow] : null, [3, 3, 3]);
  assert.equal(bellMultiplier(DEFAULT_PARAMS, 8), 1);
  assert.equal(bellMultiplier({ ...DEFAULT_PARAMS, finalBellMultiplier: 2 }, 8), 2);
  assert.equal(bellMultiplier(DEFAULT_PARAMS, 7), 1);
});
