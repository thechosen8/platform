import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import type { BattleEvent } from '@chosen8/conquest-rules';
import { buildGeometry } from '../src/geometry.ts';
import { layoutBattleLabels, orderBattles } from '../src/labels.ts';

function makeBattle(shard: number, winnerSeat: number, loserSeat: number, captured = true): BattleEvent {
  return {
    type: 'battle',
    step: 'battle',
    shard,
    ownerBefore: loserSeat,
    ownerAfter: captured ? winnerSeat : loserSeat,
    sparksBefore: 2,
    sparksAfter: 3,
    braced: false,
    captured,
    tie: false,
    ownerTied: false,
    winner: 0,
    runnerUpStrength: 3,
    defenderCapped: false,
    forces: [
      { seat: winnerSeat, role: 'attacker', sparks: 6, footing: 0, braceBonus: 0, strength: 6, result: 'won' },
      { seat: loserSeat, role: 'defender', sparks: 2, footing: 1, braceBonus: 0, strength: 3, result: 'lost' },
    ],
  };
}

describe('battle result labels and numbered-marker fallback (T037)', () => {
  it('places full labels deterministically with no label-label or label-shard overlaps', () => {
    const state = createMatch(2027);
    const geom = buildGeometry(state.map, state.seed, 0);
    // Crowd all 8 Heartring shards + 4 Gates with simultaneous battles.
    const heartIds = state.map.shards.filter((s) => s.kind === 'heart').map((s) => s.id);
    const gateIds = state.map.shards.filter((s) => s.kind === 'gate').slice(0, 4).map((s) => s.id);
    const battles = [...heartIds, ...gateIds].map((id, i) => makeBattle(id, i % 8, (i + 1) % 8, i % 2 === 0));

    const opts = { me: 0, compactOthers: false, scale: 1, halfX: 100, halfY: 100 };
    const run1 = layoutBattleLabels(geom, battles, opts);
    const run2 = layoutBattleLabels(geom, battles, opts);
    assert.deepEqual(run1, run2, 'label layout must be deterministic');

    // Every battle gets a unique 1..N index matching orderBattles().
    const ordered = orderBattles(battles, 0);
    assert.equal(run1.length, ordered.length);
    const indices = new Set(run1.map((c) => c.index));
    assert.equal(indices.size, ordered.length);
    for (const c of run1) {
      assert.equal(ordered[c.index - 1]?.shard, c.battle.shard);
    }

    // No two placed full labels may overlap, and no full label may overlap any shard circle.
    const fulls = run1.filter((c) => c.full);
    assert.ok(fulls.length > 0);
    for (let i = 0; i < fulls.length; i++) {
      const a = fulls[i]!;
      const ax0 = a.x - (a.w * a.scale) / 2;
      const ax1 = a.x + (a.w * a.scale) / 2;
      const ay0 = a.y - (a.h * a.scale) / 2;
      const ay1 = a.y + (a.h * a.scale) / 2;
      for (let j = i + 1; j < fulls.length; j++) {
        const b = fulls[j]!;
        const bx0 = b.x - (b.w * b.scale) / 2;
        const bx1 = b.x + (b.w * b.scale) / 2;
        const by0 = b.y - (b.h * b.scale) / 2;
        const by1 = b.y + (b.h * b.scale) / 2;
        const overlaps = ax0 < bx1 && bx0 < ax1 && ay0 < by1 && by0 < ay1;
        assert.equal(overlaps, false, `full labels ${a.index} and ${b.index} must not overlap`);
      }
      for (const s of geom.shards) {
        const nx = Math.max(ax0, Math.min(s.c.x, ax1));
        const ny = Math.max(ay0, Math.min(s.c.y, ay1));
        const dist = Math.hypot(nx - s.c.x, ny - s.c.y);
        assert.ok(dist >= s.r * 0.92 - 0.01, `full label ${a.index} overlaps shard ${s.id}`);
      }
    }
  });

  it('uses numbered-marker fallback for non-player battles when compactOthers is true', () => {
    const state = createMatch(2027);
    const geom = buildGeometry(state.map, state.seed, 0);
    const battles = [makeBattle(0, 0, 1, true), makeBattle(10, 2, 3, true), makeBattle(20, 4, 5, false)];
    const placed = layoutBattleLabels(geom, battles, { me: 0, compactOthers: true, scale: 1.2, halfX: 100, halfY: 100 });
    const mine = placed.find((c) => c.battle.shard === 0);
    const others = placed.filter((c) => c.battle.shard !== 0);
    assert.ok(mine?.full === true && mine.index === 1);
    assert.equal(others.length, 2);
    for (const o of others) {
      assert.equal(o.full, false);
      assert.ok(o.index >= 2 && o.index <= 3);
    }
  });
});
