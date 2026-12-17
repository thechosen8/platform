// One focused test per numbered resolution rule in RULES.md, plus the listed edge cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InvalidOrdersError, MatchOverError, resolveTide } from '../src/index.ts';
import { battleOn, bySeat, position } from './helpers.ts';

// Ids used below. Reach 0: 0 haven, 1 left wing, 2 right wing, 3 hearth, 4 gate.
// Reach 1: 5 haven, 6 left wing, 7 right wing, 8 hearth, 9 gate. Heartring: 40, 41 (40-41 linked).
// Cross links: 2-6 (right wing 0 - left wing 1), 3-8 (hearths), 4-40, 9-41.

test('rule 1: kindles are placed before drifts, kindled sparks may drift', () => {
  const s = position({ 0: [0, 2] });
  const { state, events } = resolveTide(s, bySeat({ 0: { kindles: [{ shard: 0, count: 4 }], drifts: [{ from: 0, to: 1, count: 6 }] } }));
  assert.deepEqual(events.find((e) => e.type === 'kindle'), { type: 'kindle', step: 'kindle', seat: 0, shard: 0, count: 4, sparksAfter: 6 });
  assert.deepEqual(state.shards[0], { owner: 0, sparks: 0 });
  assert.deepEqual(state.shards[1], { owner: 0, sparks: 5 }); // 6 vs neutral 0 (strength 1)
});

test('rule 2: braces are marked and reported on the battle', () => {
  const s = position({ 0: [0, 4], 3: [0, 2], 8: [1, 8] });
  const { events } = resolveTide(s, bySeat({ 0: { braces: [{ shard: 3 }] }, 1: { drifts: [{ from: 8, to: 3, count: 5 }] } }));
  assert.ok(events.some((e) => e.type === 'brace' && e.shard === 3 && e.seat === 0));
  const b = battleOn(events, 3);
  assert.equal(b?.braced, true);
  assert.equal(b?.forces[0]?.strength, 2 + 1 + 1 + 1); // sparks + footing + 1 + ceil(2/2)
});

test('rule 3: all drifts leave at once (a shard can send and receive; origins are emptied first)', () => {
  // Seat 0 swaps sparks between two of its own shards.
  const s = position({ 1: [0, 3], 3: [0, 5] });
  const { state, events } = resolveTide(s, bySeat({ 0: { drifts: [{ from: 1, to: 3, count: 3 }, { from: 3, to: 1, count: 5 }] } }));
  assert.equal(state.shards[1]?.sparks, 5);
  assert.equal(state.shards[3]?.sparks, 3);
  assert.equal(events.filter((e) => e.type === 'clash').length, 0, 'own drifts never clash');
  const departs = events.filter((e) => e.type === 'depart');
  assert.equal(departs.length, 2);
});

test('rule 4: border clash, unequal forces: smaller subtracted, survivors travel on', () => {
  const s = position({ 2: [0, 5], 6: [1, 3] });
  const { state, events } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 5 }] }, 1: { drifts: [{ from: 6, to: 2, count: 3 }] } }),
  );
  const clash = events.find((e) => e.type === 'clash');
  assert.ok(clash && clash.type === 'clash');
  assert.equal(clash.a.survivors + clash.b.survivors, 2);
  // 2 survivors hit Dim shard 6 (strength 1) and take it with 1.
  assert.deepEqual(state.shards[6], { owner: 0, sparks: 1 });
  assert.deepEqual(state.shards[2], { owner: 0, sparks: 0 });
});

test('rule 4: border clash, equal forces destroy each other', () => {
  const s = position({ 2: [0, 4], 6: [1, 4] });
  const { state, events } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 2, to: 6, count: 4 }] }, 1: { drifts: [{ from: 6, to: 2, count: 4 }] } }),
  );
  assert.deepEqual(state.shards[2], { owner: 0, sparks: 0 });
  assert.deepEqual(state.shards[6], { owner: 1, sparks: 0 });
  assert.equal(events.filter((e) => e.type === 'arrive' || e.type === 'battle').length, 0);
});

test("rule 5: the owner's arriving sparks join its garrison", () => {
  const s = position({ 1: [0, 3], 3: [0, 2], 8: [1, 5] });
  const { state, events } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 1, to: 3, count: 3 }] }, 1: { drifts: [{ from: 8, to: 3, count: 5 }] } }),
  );
  const own = events.find((e) => e.type === 'arrive' && e.seat === 0);
  assert.ok(own && own.type === 'arrive' && own.joinsGarrison && own.garrisonAfter === 5);
  const b = battleOn(events, 3);
  assert.equal(b?.forces[0]?.sparks, 5);
  assert.equal(b?.forces[0]?.strength, 6);
  assert.deepEqual(state.shards[3], { owner: 0, sparks: 1 });
});

test('rule 5: forces of different guilds never combine', () => {
  // Neutral Heartring 40 with 3 (strength 4). Seat 0 sends 5 from gate 4, seat 1 sends 6 from Heartring 41.
  const s = position({ 4: [0, 5], 41: [1, 6], 40: [null, 3] });
  const { state, events } = resolveTide(
    s,
    bySeat({ 0: { drifts: [{ from: 4, to: 40, count: 5 }] }, 1: { drifts: [{ from: 41, to: 40, count: 6 }] } }),
  );
  const b = battleOn(events, 40);
  assert.equal(b?.forces.length, 3);
  assert.equal(b?.runnerUpStrength, 5);
  assert.deepEqual(state.shards[40], { owner: 1, sparks: 1 });
});

test('rule 6: Footing, attacker equal to the sparks loses; neutrals defend the same way', () => {
  const s = position({ 4: [0, 6], 40: [null, 3] });
  const lost = resolveTide(s, bySeat({ 0: { drifts: [{ from: 4, to: 40, count: 3 }] } }));
  assert.deepEqual(lost.state.shards[40], { owner: null, sparks: 1 }); // 4 - 3
  const won = resolveTide(s, bySeat({ 0: { drifts: [{ from: 4, to: 40, count: 5 }] } }));
  assert.deepEqual(won.state.shards[40], { owner: 0, sparks: 1 }); // 5 - 4
});

test('rule 6: the Brace bonus is +1 + ceil(sparks / 2)', () => {
  // Braced 3 sparks: 3 + 1 + 1 + 2 = 7.
  const s = position({ 3: [0, 3], 0: [0, 0], 8: [1, 8] });
  const r8 = resolveTide(s, bySeat({ 0: { braces: [{ shard: 3 }] }, 1: { drifts: [{ from: 8, to: 3, count: 8 }] } }));
  assert.equal(battleOn(r8.events, 3)?.forces[0]?.braceBonus, 3);
  assert.equal(battleOn(r8.events, 3)?.forces[0]?.strength, 7);
  assert.deepEqual(r8.state.shards[3], { owner: 1, sparks: 1 });
  const r7 = resolveTide(s, bySeat({ 0: { braces: [{ shard: 3 }] }, 1: { drifts: [{ from: 8, to: 3, count: 7 }] } }));
  assert.equal(battleOn(r7.events, 3)?.tie, true);
});

test('rule 7: the winner keeps its strength minus the runner-up; a defender never keeps more than it had', () => {
  // Braced 2 sparks: strength 2 + 1 + 2 = 5 against 1 attacker -> 4, capped to 2.
  const s = position({ 3: [0, 2], 8: [1, 3] });
  const { state, events } = resolveTide(
    s,
    bySeat({ 0: { braces: [{ shard: 3 }] }, 1: { drifts: [{ from: 8, to: 3, count: 1 }] } }),
  );
  const b = battleOn(events, 3);
  assert.equal(b?.defenderCapped, true);
  assert.equal(b?.winner, 0);
  assert.deepEqual(state.shards[3], { owner: 0, sparks: 2 });
});

test('rule 8: tie at the top with the owner among the tied: attackers destroyed, garrison drops to 0', () => {
  const s = position({ 3: [0, 3], 8: [1, 6] });
  const { state, events } = resolveTide(s, bySeat({ 1: { drifts: [{ from: 8, to: 3, count: 4 }] } }));
  const b = battleOn(events, 3);
  assert.equal(b?.tie, true);
  assert.equal(b?.ownerTied, true);
  assert.equal(b?.winner, null);
  assert.deepEqual(state.shards[3], { owner: 0, sparks: 0 });
  assert.deepEqual(state.shards[8], { owner: 1, sparks: 2 });
});

test('rule 8: only attackers tied: every arriving force destroyed, garrison untouched', () => {
  // Neutral Heartring 40 with 1 (strength 2), attackers 5 and 5, plus a third smaller attacker 3.
  const s = position({ 4: [0, 5], 41: [1, 5], 47: [2, 3], 40: [null, 1] });
  const { state, events } = resolveTide(
    s,
    bySeat({
      0: { drifts: [{ from: 4, to: 40, count: 5 }] },
      1: { drifts: [{ from: 41, to: 40, count: 5 }] },
      2: { drifts: [{ from: 47, to: 40, count: 3 }] },
    }),
  );
  const b = battleOn(events, 40);
  assert.equal(b?.tie, true);
  assert.equal(b?.ownerTied, false);
  assert.deepEqual(b?.forces.map((f) => f.result), ['lost', 'tied', 'tied', 'lost']);
  assert.deepEqual(state.shards[40], { owner: null, sparks: 1 });
});

test('rule 9: Scatter removes sparks above 8 (own arrivals and a large capture)', () => {
  const s = position({ 1: [0, 8], 3: [0, 5], 2: [0, 8], 6: [null, 1], 7: [0, 8], 5: [0, 8] });
  // 3 -> 1 joins an 8 garrison: 13 -> 8. Two drifts into neutral 6 (from 2 and 5): 16 vs 2 -> 14 -> 8.
  const { state, events } = resolveTide(
    s,
    bySeat({
      0: {
        drifts: [
          { from: 3, to: 1, count: 5 },
          { from: 2, to: 6, count: 8 },
          { from: 5, to: 6, count: 8 },
        ],
      },
    }),
  );
  assert.deepEqual(state.shards[1], { owner: 0, sparks: 8 });
  assert.deepEqual(state.shards[6], { owner: 0, sparks: 8 });
  const scatters = events.filter((e) => e.type === 'scatter');
  assert.deepEqual(
    scatters.map((e) => (e.type === 'scatter' ? [e.shard, e.lost] : [])),
    [
      [1, 5],
      [6, 6],
    ],
  );
});

test('taking a Dim shard: an owned shard with 0 sparks still has Footing', () => {
  const s = position({ 3: [0, 0], 0: [0, 1], 8: [1, 6] });
  const one = resolveTide(s, bySeat({ 1: { drifts: [{ from: 8, to: 3, count: 1 }] } }));
  assert.equal(battleOn(one.events, 3)?.tie, true);
  assert.deepEqual(one.state.shards[3], { owner: 0, sparks: 0 });
  const two = resolveTide(s, bySeat({ 1: { drifts: [{ from: 8, to: 3, count: 2 }] } }));
  assert.deepEqual(two.state.shards[3], { owner: 1, sparks: 1 });
  assert.equal(battleOn(two.events, 3)?.captured, true);
});

test('events are grouped in resolution order', () => {
  const s = position({ 0: [0, 5], 1: [0, 1], 3: [0, 3], 8: [1, 6] });
  const { events } = resolveTide(
    s,
    bySeat({
      0: { kindles: [{ shard: 0, count: 3 }], braces: [{ shard: 3 }], drifts: [{ from: 0, to: 2, count: 4 }] },
      1: { drifts: [{ from: 8, to: 3, count: 6 }] },
    }),
  );
  const order = ['start', 'kindle', 'brace', 'depart', 'clash', 'arrive', 'battle', 'scatter', 'status', 'bell', 'end'];
  const idx = events.map((e) => order.indexOf(e.step));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
});

test('resolveTide is pure, treats missing orders as no orders, and throws on invalid input', () => {
  const s = position({ 0: [0, 5] });
  const copy = structuredClone(s);
  const r = resolveTide(s, []);
  assert.deepEqual(s, copy);
  assert.deepEqual(r.state.shards, s.shards);
  assert.equal(r.state.tide, 1);
  assert.throws(() => resolveTide(s, bySeat({ 0: { kindles: [{ shard: 5, count: 1 }] } })), InvalidOrdersError);
  assert.throws(() => resolveTide({ ...s, tide: 16 }, []), MatchOverError);
});
