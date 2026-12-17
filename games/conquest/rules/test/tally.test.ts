// The tally: per-match counters for facts, updated by resolveTide and read by no rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DRIFT_AND_BRACE,
  SEATS,
  SHARD_COUNT,
  SPARK_CAP,
  createMatch,
  createRng,
  emptyOrders,
  emptyTally,
  hashSeed,
  incomeBreakdownOf,
  incomeOf,
  isAdrift,
  isBehind,
  isOver,
  finalBellGlow,
  paramsOf,
  ranking,
  rekindleTargets,
  resolveTide,
  validateOrders,
} from '../src/index.ts';
import type { MatchState, Orders, Rng, Tally } from '../src/index.ts';
import { bySeat, position } from './helpers.ts';

// Ids used below. Reach 0: 0 haven, 1 left wing, 2 right wing, 3 hearth, 4 gate.
// Reach 1: 5 haven, 6 left wing, 8 hearth. Heartring 40-47 in a ring; gate 4 - Heartring 40.
// Cross links: 2-6 (right wing 0 - left wing 1), 3-8 (hearths), 40-41, 40-47.

const zeros = (): number[] => new Array<number>(SEATS).fill(0);
const matrix = (cells: Array<[number, number, number]> = []): number[][] => {
  const m = Array.from({ length: SEATS }, zeros);
  for (const [a, b, v] of cells) (m[a] as number[])[b] = v;
  return m;
};
const row = (cells: Record<number, number>): number[] => {
  const r = zeros();
  for (const [k, v] of Object.entries(cells)) r[Number(k)] = v;
  return r;
};

test('a new match starts with an empty tally', () => {
  const s = createMatch(7);
  assert.deepEqual(s.tally, emptyTally());
  assert.deepEqual(s.tally, {
    maxHeartring: zeros(),
    wentAdrift: new Array<boolean>(SEATS).fill(false),
    reentered: new Array<boolean>(SEATS).fill(false),
    captures: zeros(),
    aggression: matrix(),
    battlesWon: matrix(),
  });
});

test('an attacker that takes a shard: drifted sparks, the defender it destroyed, the battle and the capture', () => {
  // 6 attack 2 (strength 3): seat 0 keeps 3, so it lost 3 to seat 1.
  const s = position({ 2: [0, 6], 6: [1, 2] });
  const { state } = resolveTide(s, bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 6 }] } }));
  assert.deepEqual(state.shards[6], { owner: 0, sparks: 3 });
  assert.deepEqual(state.tally.aggression, matrix([[0, 1, 6 + 2], [1, 0, 3]]));
  assert.deepEqual(state.tally.battlesWon, matrix([[0, 1, 1]]));
  assert.deepEqual(state.tally.captures, row({ 0: 1 }));
  assert.equal(state.tally.wentAdrift[1], true, 'seat 1 lost its last shard');
  assert.equal(state.tally.reentered[1], false);
});

test('a defender that holds: it destroyed the attack, the attacker destroyed part of the garrison', () => {
  // 3 attack 5 (strength 6): the defender keeps min(6 - 3, 5) = 3, so it lost 2.
  const s = position({ 2: [0, 3], 6: [1, 5], 5: [1, 1] });
  const { state } = resolveTide(s, bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 3 }] } }));
  assert.deepEqual(state.shards[6], { owner: 1, sparks: 3 });
  assert.deepEqual(state.tally.aggression, matrix([[0, 1, 3 + 2], [1, 0, 3]]));
  assert.deepEqual(state.tally.battlesWon, matrix([[1, 0, 1]]));
  assert.deepEqual(state.tally.captures, zeros());
});

test('a border clash counts both drifts and the sparks each side destroyed', () => {
  // 5 against 3 on link 2-6: 3 destroyed each way, 2 survivors take the now Dim shard 6 and keep 1.
  const s = position({ 2: [0, 5], 6: [1, 3] });
  const { state } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 5 }] }, 1: { drifts: [{ from: 6, to: 2, count: 3 }] } }),
  );
  assert.deepEqual(state.shards[6], { owner: 0, sparks: 1 });
  assert.deepEqual(
    state.tally.aggression,
    matrix([
      [0, 1, 5 + 3],
      [1, 0, 3 + 3 + 1],
    ]),
  );
  assert.deepEqual(state.tally.battlesWon, matrix([[0, 1, 1]]));
  assert.deepEqual(state.tally.captures, row({ 0: 1 }));
});

test('several attackers: each lost spark goes to the strongest opposing force; neutral defenders count for nobody', () => {
  // Neutral 40 (strength 1) attacked by 6, 4 and 2: seat 0 wins and keeps 6 - 4 = 2.
  const s = position({ 4: [0, 6], 41: [1, 4], 47: [7, 2] });
  const { state } = resolveTide(
    s,
    bySeat({
      0: { drifts: [{ from: 4, to: 40, count: 6 }] },
      1: { drifts: [{ from: 41, to: 40, count: 4 }] },
      7: { drifts: [{ from: 47, to: 40, count: 2 }] },
    }),
  );
  assert.deepEqual(state.shards[40], { owner: 0, sparks: 2 });
  assert.deepEqual(
    state.tally.aggression,
    matrix([
      [0, 1, 4],
      [0, 7, 2],
      [1, 0, 4],
    ]),
  );
  assert.deepEqual(state.tally.battlesWon, matrix([[0, 1, 1], [0, 7, 1]]));
  assert.deepEqual(state.tally.captures, row({ 0: 1 }));
});

test('a tie at the top: tied forces destroy each other; an untouched neutral garrison counts for nobody', () => {
  const s = position({ 4: [0, 4], 41: [1, 4] });
  const { state } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 4, to: 40, count: 4 }] }, 1: { drifts: [{ from: 41, to: 40, count: 4 }] } }),
  );
  assert.deepEqual(state.shards[40], { owner: null, sparks: 0 });
  assert.deepEqual(state.tally.aggression, matrix([[0, 1, 4], [1, 0, 4]]));
  assert.deepEqual(state.tally.battlesWon, matrix());
  assert.deepEqual(state.tally.captures, zeros());
});

test('several forces share the top strength: each counts in full for every one of them', () => {
  const s = position({ 4: [0, 4], 41: [1, 4], 47: [7, 4] });
  const { state } = resolveTide(
    s,
    bySeat({
      0: { drifts: [{ from: 4, to: 40, count: 4 }] },
      1: { drifts: [{ from: 41, to: 40, count: 4 }] },
      7: { drifts: [{ from: 47, to: 40, count: 4 }] },
    }),
  );
  assert.deepEqual(
    state.tally.aggression,
    matrix([
      [0, 1, 4],
      [0, 7, 4],
      [1, 0, 4],
      [1, 7, 4],
      [7, 0, 4],
      [7, 1, 4],
    ]),
  );
});

test('a tie with the owner: the garrison that drops to 0 counts for the attacker', () => {
  // Garrison 3 (strength 4) against 4: rule 8, the owner keeps the shard at 0.
  const s = position({ 3: [0, 3], 8: [1, 4] });
  const { state } = resolveTide(s, bySeat({ 1: { drifts: [{ from: 8, to: 3, count: 4 }] } }));
  assert.deepEqual(state.shards[3], { owner: 0, sparks: 0 });
  assert.deepEqual(state.tally.aggression, matrix([[1, 0, 4 + 3], [0, 1, 4]]));
  assert.deepEqual(state.tally.battlesWon, matrix());
});

test('maxHeartring keeps the most lit Heartring shards at any Bell; the Toll is not aggression', () => {
  // Bell 1 after Tide 2: 40 and 41 lit, 42 Dim -> 2 scoring. After the Toll only 40 stays lit.
  let s = position({ 40: [0, 2], 41: [0, 1], 42: [0, 0], 5: [1, 3] }, 1);
  s = resolveTide(s, []).state;
  assert.equal(s.bells.length, 1);
  assert.deepEqual(s.tally.maxHeartring, row({ 0: 2 }));
  s = resolveTide(s, []).state;
  s = resolveTide(s, []).state;
  assert.equal(s.bells.length, 2);
  assert.equal(s.bells[1]?.scores[0]?.scoringHeartring, 1);
  assert.deepEqual(s.tally.maxHeartring, row({ 0: 2 }), 'a lower count at a later Bell does not lower the maximum');
  assert.deepEqual(s.tally.aggression, matrix());
});

test('a guild that goes Adrift and Rekindles is marked Adrift, then re-entered, and its Rekindle capture counts', () => {
  let s = position({ 2: [0, 6], 6: [1, 2] });
  s = resolveTide(s, bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 6 }] } })).state;
  assert.equal(isAdrift(s, 1), true);
  const target = rekindleTargets(s, 1).find((id) => s.shards[id]?.owner === null);
  assert.ok(target !== undefined);
  s = resolveTide(s, bySeat({ 1: { rekindle: { shard: target } } })).state;
  assert.equal(isAdrift(s, 1), false);
  assert.equal(s.tally.wentAdrift[1], true);
  assert.equal(s.tally.reentered[1], true);
  assert.deepEqual(s.tally.captures, row({ 0: 1, 1: 1 }));
  assert.equal(s.tally.wentAdrift[0], false);
});

// ---------------------------------------------------------------------------
// No rule reads the tally
// ---------------------------------------------------------------------------

/** Random valid orders: kindle the whole income, up to the order limit of random drifts. */
function randomOrders(state: MatchState, seat: number, rng: Rng): Orders {
  const orders = emptyOrders();
  if (isAdrift(state, seat)) {
    const targets = rekindleTargets(state, seat);
    const t = targets[rng.int(targets.length)];
    if (t !== undefined) orders.rekindle = { shard: t };
    return orders;
  }
  const owned: number[] = [];
  for (let i = 0; i < SHARD_COUNT; i++) if (state.shards[i]?.owner === seat) owned.push(i);
  const sparks = state.shards.map((s) => s.sparks);
  const kindled = new Array<number>(SHARD_COUNT).fill(0);
  let budget = incomeOf(state, seat);
  for (let tries = 0; budget > 0 && tries < 40; tries++) {
    const id = owned[rng.int(owned.length)];
    if (id === undefined || (sparks[id] ?? 0) >= SPARK_CAP) continue;
    sparks[id] = (sparks[id] ?? 0) + 1;
    kindled[id] = (kindled[id] ?? 0) + 1;
    budget--;
  }
  for (let i = 0; i < SHARD_COUNT; i++) if ((kindled[i] ?? 0) > 0) orders.kindles.push({ shard: i, count: kindled[i] ?? 0 });
  const used = new Set<string>();
  for (let tries = 0; orders.drifts.length < MAX_DRIFT_AND_BRACE && tries < 12; tries++) {
    const from = owned[rng.int(owned.length)];
    if (from === undefined || (sparks[from] ?? 0) < 1) continue;
    const links = state.map.shards[from]?.links ?? [];
    const to = links[rng.int(links.length)];
    if (to === undefined || used.has(`${from}>${to}`)) continue;
    const count = 1 + rng.int(sparks[from] ?? 1);
    orders.drifts.push({ from, to, count });
    sparks[from] = (sparks[from] ?? 0) - count;
    used.add(`${from}>${to}`);
  }
  return validateOrders(state, seat, orders).ok ? orders : { ...orders, drifts: [] };
}

/** A tally full of nonsense, of the right shape. */
function garbageTally(rng: Rng): Tally {
  const n = (): number => rng.int(1000) - 500;
  const b = (): boolean => rng.int(2) === 1;
  return {
    maxHeartring: Array.from({ length: SEATS }, n),
    wentAdrift: Array.from({ length: SEATS }, b),
    reentered: Array.from({ length: SEATS }, b),
    captures: Array.from({ length: SEATS }, n),
    aggression: Array.from({ length: SEATS }, () => Array.from({ length: SEATS }, n)),
    battlesWon: Array.from({ length: SEATS }, () => Array.from({ length: SEATS }, n)),
  };
}

function withoutTally(s: MatchState): Omit<MatchState, 'tally'> {
  const { tally: _tally, ...rest } = s;
  return rest;
}

test('no rule reads the tally: any tally gives the same resolution, events and validation (40 random-order matches)', () => {
  let fights = 0;
  for (let m = 0; m < 40; m++) {
    const rng = createRng(hashSeed(2026, m));
    let state = createMatch(hashSeed(m, 0x7a11));
    while (!isOver(state)) {
      const orders: Orders[] = [];
      for (let seat = 0; seat < SEATS; seat++) orders.push(randomOrders(state, seat, rng));
      const garbled: MatchState = { ...state, tally: garbageTally(rng) };
      for (let seat = 0; seat < SEATS; seat++) {
        assert.deepEqual(validateOrders(garbled, seat, orders[seat] ?? emptyOrders()), validateOrders(state, seat, orders[seat] ?? emptyOrders()));
      }
      const real = resolveTide(state, orders);
      const other = resolveTide(garbled, orders);
      assert.deepEqual(withoutTally(other.state), withoutTally(real.state), `match ${m} Tide ${state.tide + 1}`);
      assert.deepEqual(other.events, real.events, `match ${m} Tide ${state.tide + 1}`);
      state = real.state;
    }
    fights += state.tally.aggression.flat().reduce((a, v) => a + v, 0);
  }
  assert.ok(fights > 0, 'the random matches did fight');
});

test('no rule reads the tally: state readers work on a state whose tally throws on any access', () => {
  const s = createMatch(3);
  const boom = (): never => {
    throw new Error('a rule read the tally');
  };
  const trap = new Proxy({}, { get: boom, has: boom, ownKeys: boom, getOwnPropertyDescriptor: boom }) as Tally;
  const guarded: MatchState = { ...s, tally: trap };
  for (let seat = 0; seat < SEATS; seat++) {
    validateOrders(guarded, seat, { ...emptyOrders(), kindles: [{ shard: seat * 5, count: 1 }] });
    incomeOf(guarded, seat);
    incomeBreakdownOf(guarded, seat);
    isAdrift(guarded, seat);
    isBehind(guarded, seat);
    rekindleTargets(guarded, seat);
    finalBellGlow(guarded, seat);
  }
  paramsOf(guarded);
  isOver(guarded);
  ranking(guarded);
});
