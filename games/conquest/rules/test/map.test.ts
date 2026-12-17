// Map structure: size, links, connectivity, exact 8-fold symmetry, start position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEARTRING_BASE,
  SHARD_COUNT,
  createMap,
  createMatch,
  havenOf,
  heartringIds,
  reachShardIds,
  rotateShard,
} from '../src/index.ts';
import type { MapDef } from '../src/index.ts';
import { seedWithExtra } from './helpers.ts';

const seeds = [0, 1, 2, 3, 42, 1234567, 0xffffffff, seedWithExtra('none'), seedWithExtra('wings'), seedWithExtra('haven-hearth')];

function connected(map: MapDef): boolean {
  const seen = new Set<number>([0]);
  const queue = [0];
  for (let q = 0; q < queue.length; q++) {
    for (const j of map.shards[queue[q] ?? 0]?.links ?? []) {
      if (!seen.has(j)) {
        seen.add(j);
        queue.push(j);
      }
    }
  }
  return seen.size === SHARD_COUNT;
}

test('48 shards with ids, kinds and positions in -1..1', () => {
  for (const seed of seeds) {
    const map = createMap(seed);
    assert.equal(map.shards.length, 48);
    map.shards.forEach((s, i) => {
      assert.equal(s.id, i);
      assert.ok(Math.abs(s.x) <= 1 && Math.abs(s.y) <= 1);
      assert.ok(Math.hypot(s.x, s.y) <= 1);
    });
    const kinds = map.shards.map((s) => s.kind);
    assert.equal(kinds.filter((k) => k === 'heart').length, 8);
    assert.equal(kinds.filter((k) => k === 'wing').length, 16);
    assert.equal(kinds.filter((k) => k === 'haven').length, 8);
    assert.deepEqual(heartringIds(), [40, 41, 42, 43, 44, 45, 46, 47]);
    assert.deepEqual(reachShardIds(2), [10, 11, 12, 13, 14]);
    assert.equal(havenOf(3), 15);
  }
});

test('links are symmetric, without self-links or duplicates, and the graph is connected', () => {
  for (const seed of seeds) {
    const map = createMap(seed);
    for (const s of map.shards) {
      assert.equal(new Set(s.links).size, s.links.length);
      assert.ok(!s.links.includes(s.id));
      for (const j of s.links) assert.ok(map.shards[j]?.links.includes(s.id), `${s.id}-${j}`);
    }
    assert.ok(connected(map));
  }
});

test('baseline links are present and the extra link follows the seed', () => {
  const linked = (m: MapDef, a: number, b: number): boolean => m.shards[a]?.links.includes(b) ?? false;
  for (const seed of seeds) {
    const m = createMap(seed);
    for (let k = 0; k < 8; k++) {
      const [h, l, r, he, g] = reachShardIds(k) as [number, number, number, number, number];
      const n = reachShardIds((k + 1) % 8) as [number, number, number, number, number];
      for (const [a, b] of [
        [h, l],
        [h, r],
        [l, he],
        [r, he],
        [he, g],
        [g, HEARTRING_BASE + k],
        [HEARTRING_BASE + k, HEARTRING_BASE + ((k + 1) % 8)],
        [r, n[1]],
        [he, n[3]],
      ] as const) {
        assert.ok(linked(m, a, b), `seed ${seed}: ${a}-${b}`);
      }
      assert.equal(linked(m, l, r), m.extraLink === 'wings');
      assert.equal(linked(m, h, he), m.extraLink === 'haven-hearth');
    }
    const total = m.shards.reduce((n, s) => n + s.links.length, 0) / 2;
    assert.equal(total, 72 + (m.extraLink === 'none' ? 0 : 8));
  }
});

test('exact 8-fold rotational symmetry: rotating by one Reach maps shards and links onto themselves', () => {
  for (const seed of seeds) {
    const map = createMap(seed);
    const c = Math.cos(Math.PI / 4);
    const sn = Math.sin(Math.PI / 4);
    for (const s of map.shards) {
      const r = map.shards[rotateShard(s.id, 1)];
      assert.ok(r);
      assert.equal(r.kind, s.kind);
      assert.equal(r.side, s.side);
      assert.deepEqual(
        [...s.links.map((j) => rotateShard(j, 1))].sort((a, b) => a - b),
        r.links,
      );
      // Positions are rounded to 4 decimals, so a rotated position agrees to within the grid.
      assert.ok(Math.abs(s.x * c - s.y * sn - r.x) < 1.5e-4);
      assert.ok(Math.abs(s.x * sn + s.y * c - r.y) < 1.5e-4);
      assert.equal(rotateShard(s.id, 8), s.id);
    }
  }
});

test('the seed only changes positions and the extra link; maps are deterministic', () => {
  assert.deepEqual(createMap(99), createMap(99));
  const extras = new Set<string>();
  for (let s = 0; s < 60; s++) extras.add(createMap(s).extraLink);
  assert.equal(extras.size, 3);
  assert.notDeepEqual(createMap(1).shards[0], createMap(2).shards[0]);
});

test('start: each Haven owned with 5, other Reach shards neutral 1, Heartring neutral 3', () => {
  const s = createMatch(5);
  for (let seat = 0; seat < 8; seat++) {
    assert.deepEqual(s.shards[havenOf(seat)], { owner: seat, sparks: 5 });
    for (const id of reachShardIds(seat).slice(1)) assert.deepEqual(s.shards[id], { owner: null, sparks: 1 });
  }
  for (const id of heartringIds()) assert.deepEqual(s.shards[id], { owner: null, sparks: 3 });
  assert.equal(s.tide, 0);
  assert.deepEqual(s.glow, [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('positions sit on a 4-decimal grid, so a state is the same on every runtime', () => {
  for (const seed of seeds) {
    for (const s of createMap(seed).shards) {
      for (const v of [s.x, s.y]) {
        assert.equal(v, Math.round(v * 1e4) / 1e4, `seed ${seed} shard ${s.id}: ${v}`);
        assert.ok(!Object.is(v, -0), `seed ${seed} shard ${s.id}: -0`);
      }
    }
  }
});
