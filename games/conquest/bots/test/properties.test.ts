// Property tests over seeded bot-only matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEATS,
  SHARD_COUNT,
  SPARK_CAP,
  TIDES,
  MatchOverError,
  createMatch,
  isOver,
  resolveTide,
  rotateSeat,
  rotateShard,
  validateOrders,
} from '@chosen8/conquest-rules';
import type { MatchState, Orders } from '@chosen8/conquest-rules';
import { MIXED_PERSONALITIES, botOrders, botRng, planOrders, runBotMatch } from '../src/index.ts';
import type { PersonalityName } from '../src/index.ts';

const MATCHES = 200;

function lineup(m: number): PersonalityName[] {
  const all: PersonalityName[] = [...MIXED_PERSONALITIES, 'turtle'];
  const out: PersonalityName[] = [];
  for (let s = 0; s < SEATS; s++) out.push(all[(m + s * 3 + Math.floor(m / 4)) % all.length] ?? 'balanced');
  return out;
}

test(`${MATCHES} bot matches: end after Tide 16, sparks stay in 0..8, raw bot plans are always valid`, () => {
  let checked = 0;
  for (let m = 0; m < MATCHES; m++) {
    const ps = lineup(m);
    let tides = 0;
    const end = runBotMatch(m * 7919 + 1, ps, (before, _orders, after) => {
      tides++;
      for (let seat = 0; seat < SEATS; seat++) {
        const plan = planOrders(before, seat, ps[seat] ?? 'balanced', botRng(before.seed, before.tide, seat));
        const v = validateOrders(before, seat, plan);
        assert.ok(v.ok, `match ${m} tide ${before.tide} seat ${seat}: ${JSON.stringify(v)}`);
        checked++;
      }
      for (const s of after.shards) {
        assert.ok(Number.isInteger(s.sparks) && s.sparks >= 0 && s.sparks <= SPARK_CAP);
        assert.ok(s.owner === null || (Number.isInteger(s.owner) && s.owner >= 0 && s.owner < SEATS));
      }
    });
    assert.equal(tides, TIDES);
    assert.equal(end.tide, TIDES);
    assert.ok(isOver(end));
    assert.equal(end.bells.length, 8);
    assert.throws(() => resolveTide(end, []), MatchOverError);
  }
  assert.equal(checked, MATCHES * TIDES * SEATS);
});

test('same seed and orders give a deep-equal state and event stream', () => {
  for (let m = 0; m < 20; m++) {
    const ps = lineup(m);
    const a: unknown[] = [];
    const b: unknown[] = [];
    const ea = runBotMatch(m, ps, (_b, o, _a, ev) => a.push(o, ev));
    const eb = runBotMatch(m, ps, (_b, o, _a, ev) => b.push(o, ev));
    assert.deepEqual(ea, eb);
    assert.deepEqual(a, b);
  }
});

test('a JSON round-trip (and structuredClone) of the state mid-match continues identically', () => {
  for (let m = 0; m < 20; m++) {
    const ps = lineup(m);
    let mid: MatchState = createMatch(m);
    for (let t = 0; t < 7 + (m % 5); t++) mid = resolveTide(mid, botOrders(mid, ps)).state;
    const direct = runBotMatch(mid, ps);
    const viaJson = runBotMatch(JSON.parse(JSON.stringify(mid)) as MatchState, ps);
    const viaClone = runBotMatch(structuredClone(mid), ps);
    assert.deepEqual(viaJson, direct);
    assert.deepEqual(viaClone, direct);
  }
});

function rotateOrders(o: Orders): Orders {
  return {
    kindles: o.kindles.map((k) => ({ shard: rotateShard(k.shard, 1), count: k.count })),
    drifts: o.drifts.map((d) => ({ from: rotateShard(d.from, 1), to: rotateShard(d.to, 1), count: d.count })),
    braces: o.braces.map((b) => ({ shard: rotateShard(b.shard, 1) })),
    rekindle: o.rekindle ? { shard: rotateShard(o.rekindle.shard, 1) } : null,
  };
}

function rotateState(s: MatchState): MatchState {
  const shards = new Array<{ owner: number | null; sparks: number }>(SHARD_COUNT);
  s.shards.forEach((sh, i) => {
    shards[rotateShard(i, 1)] = { owner: sh.owner === null ? null : rotateSeat(sh.owner, 1), sparks: sh.sparks };
  });
  const glow = new Array<number>(SEATS).fill(0);
  s.glow.forEach((g, seat) => (glow[rotateSeat(seat, 1)] = g));
  const bells = s.bells.map((b) => {
    const scores = new Array<(typeof b.scores)[number]>(SEATS);
    for (const sc of b.scores) scores[rotateSeat(sc.seat, 1)] = { ...sc, seat: rotateSeat(sc.seat, 1), completeReaches: sc.completeReaches.map((r) => rotateSeat(r, 1)).sort((x, y) => x - y), unlitReaches: sc.unlitReaches.map((r) => rotateSeat(r, 1)).sort((x, y) => x - y) };
    return { ...b, scores };
  });
  const perSeat = <T>(a: T[]): T[] => {
    const out = [...a];
    a.forEach((v, seat) => (out[rotateSeat(seat, 1)] = v));
    return out;
  };
  const pairs = (m: number[][]): number[][] => perSeat(m.map((r) => perSeat(r)));
  const t = s.tally;
  const tally = {
    maxHeartring: perSeat(t.maxHeartring),
    wentAdrift: perSeat(t.wentAdrift),
    reentered: perSeat(t.reentered),
    captures: perSeat(t.captures),
    aggression: pairs(t.aggression),
    battlesWon: pairs(t.battlesWon),
  };
  return { ...s, shards, glow, bells, tally };
}

test('seat symmetry: rotating every seat and its orders by one Reach yields the rotated result', () => {
  for (let m = 0; m < 20; m++) {
    const ps = lineup(m);
    runBotMatch(m + 500, ps, (before, orders, after) => {
      const rotatedOrders: Array<Orders | null> = new Array<Orders | null>(SEATS).fill(null);
      orders.forEach((o, seat) => (rotatedOrders[rotateSeat(seat, 1)] = rotateOrders(o)));
      const r = resolveTide(rotateState(before), rotatedOrders);
      assert.deepEqual(r.state, rotateState(after), `match ${m} tide ${after.tide}`);
    });
  }
});
