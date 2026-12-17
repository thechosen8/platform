// Bot behaviour: valid orders, speed, Rekindle choice, turtle restraint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEATS, createMatch, createRng, isAdrift, rekindleTargets, resolveTide, validateOrders } from '@chosen8/conquest-rules';
import type { LanternreachView, MatchState } from '@chosen8/conquest-rules';
import { PERSONALITIES, decideOrders, planOrders, runBotMatch } from '../src/index.ts';
import type { PersonalityName } from '../src/index.ts';

const NAMES = Object.keys(PERSONALITIES) as PersonalityName[];

test('every personality returns valid orders from the start position and opens by expanding', () => {
  const s = createMatch(11);
  for (const name of NAMES) {
    for (let seat = 0; seat < SEATS; seat++) {
      const o = decideOrders(s, seat, name, createRng(seat));
      assert.ok(validateOrders(s, seat, o).ok, name);
      assert.ok(o.drifts.length > 0, `${name} should expand on Tide 1`);
    }
  }
});

test('a decision takes well under 5 ms', () => {
  const states: MatchState[] = [];
  runBotMatch(3, ['expander', 'balanced', 'cautious', 'turtle', 'expander', 'balanced', 'cautious', 'expander'], (b) => {
    states.push(b);
  });
  const t0 = performance.now();
  let n = 0;
  for (const s of states) {
    for (let seat = 0; seat < SEATS; seat++) {
      for (const name of NAMES) {
        decideOrders(s, seat, name, createRng(n));
        n++;
      }
    }
  }
  const avg = (performance.now() - t0) / n;
  assert.ok(avg < 1, `average ${avg.toFixed(3)} ms`);
});

test('an Adrift bot Rekindles on the weakest qualifying shard', () => {
  const s = createMatch(1);
  for (const sh of s.shards) {
    sh.owner = 1;
    sh.sparks = 5;
  }
  s.shards[2] = { owner: 1, sparks: 2 };
  s.shards[3] = { owner: 1, sparks: 1 };
  assert.ok(isAdrift(s, 0));
  assert.deepEqual(rekindleTargets(s, 0), [2, 3]);
  const o = decideOrders(s, 0, 'balanced', createRng(1));
  assert.deepEqual(o.rekindle, { shard: 3 });
  assert.ok(validateOrders(s, 0, o).ok);
});

test('the turtle never drifts into a shard owned by another guild', () => {
  const ps: PersonalityName[] = ['turtle', 'expander', 'expander', 'balanced', 'cautious', 'expander', 'balanced', 'cautious'];
  for (let m = 0; m < 10; m++) {
    runBotMatch(m, ps, (before, orders) => {
      for (const d of orders[0]?.drifts ?? []) {
        const owner = before.shards[d.to]?.owner;
        assert.ok(owner === null || owner === 0);
      }
    });
  }
});

test('decideOrders is deterministic for the same rng seed', () => {
  let s = createMatch(8);
  for (let t = 0; t < 5; t++) {
    const orders = [];
    for (let seat = 0; seat < SEATS; seat++) {
      const a = decideOrders(s, seat, 'balanced', createRng(seat + t));
      const b = decideOrders(s, seat, 'balanced', createRng(seat + t));
      assert.deepEqual(a, b);
      orders.push(a);
    }
    s = resolveTide(s, orders).state;
  }
});

test('bots decide from a LanternreachView: a JSON copy of the view and any tally give the same orders', () => {
  let s = createMatch(21);
  for (let t = 0; t < 6; t++) {
    const view: LanternreachView = JSON.parse(JSON.stringify(s)) as LanternreachView;
    const tallied: LanternreachView = { ...view, tally: { ...view.tally, captures: [9, 9, 9, 9, 9, 9, 9, 9], aggression: view.tally.aggression.map((r) => r.map(() => 50)) } };
    const orders = [];
    for (let seat = 0; seat < SEATS; seat++) {
      const fromState = decideOrders(s, seat, 'expander', createRng(seat * 31 + t));
      assert.deepEqual(decideOrders(view, seat, 'expander', createRng(seat * 31 + t)), fromState);
      assert.deepEqual(planOrders(tallied, seat, 'expander', createRng(seat * 31 + t)), planOrders(s, seat, 'expander', createRng(seat * 31 + t)));
      assert.ok(validateOrders(view, seat, fromState).ok);
      orders.push(fromState);
    }
    s = resolveTide(s, orders).state;
  }
});

test('under unlit scoring bots keep shards lit: drifts never strip a lit shard, Dim shards are relit before a Bell', () => {
  const ps: PersonalityName[] = ['balanced', 'cautious', 'expander', 'balanced', 'cautious', 'expander', 'balanced', 'cautious'];
  let dimAtBells = 0;
  let ownedAtBells = 0;
  for (let m = 0; m < 10; m++) {
    const end = runBotMatch(createMatch(m), ps, (before, orders, _after, events) => {
      for (let seat = 0; seat < SEATS; seat++) {
        const o = orders[seat];
        if (!o) continue;
        const left = before.shards.map((s) => s.sparks);
        for (const k of o.kindles) left[k.shard] = (left[k.shard] ?? 0) + k.count;
        for (const d of o.drifts) left[d.from] = (left[d.from] ?? 0) - d.count;
        for (const d of o.drifts) {
          const wasDim = (before.shards[d.from]?.sparks ?? 0) === 0;
          assert.ok(wasDim || (left[d.from] ?? 0) >= 1, `seat ${seat} stripped lit shard ${d.from}`);
        }
      }
      // Measured when the Bell scores (before the Bell toll).
      for (const e of events) {
        if (e.type !== 'bell') continue;
        for (const sc of e.scores) {
          ownedAtBells += sc.shards;
          dimAtBells += sc.dimShards;
        }
      }
    });
    assert.equal(end.params.unlit, 'glow');
  }
  assert.ok(dimAtBells / ownedAtBells < 0.03, `${dimAtBells} of ${ownedAtBells} owned shards Dim at Bells`);
});
