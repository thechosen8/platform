import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import type { BattleEvent } from '@chosen8/conquest-rules';
import { BUSY_TIDES_SEED, extractBusyTides, playTide1Battles } from '../../../../tools/sim/conquest/busy-tides.ts';
import { buildGeometry } from '../src/geometry.ts';
import { MARKER_COLLISION_R, layoutBattleLabels, orderBattles } from '../src/labels.ts';
import { renderComponent } from './render.ts';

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
  it('places full labels and markers with zero label-label, label-marker, or label-shard overlaps across busy Tides', () => {
    const fixtures = extractBusyTides(BUSY_TIDES_SEED, 40, 5);
    assert.equal(fixtures.length, 5);

    for (const fx of fixtures) {
      const geom = buildGeometry(fx.after.map, fx.after.seed, 0);
      for (const compactOthers of [false, true]) {
        const opts = { me: 0, compactOthers, scale: compactOthers ? 1.2 : 1, halfX: 100, halfY: 100 };
        const run1 = layoutBattleLabels(geom, fx.battles, opts);
        const run2 = layoutBattleLabels(geom, fx.battles, opts);
        assert.deepEqual(run1, run2, `layout must be deterministic on seed ${fx.seed} Tide ${fx.tide}`);

        const ordered = orderBattles(fx.battles, 0);
        assert.equal(run1.length, ordered.length);
        for (let i = 0; i < run1.length; i++) {
          const c = run1[i]!;
          assert.equal(c.index, i + 1, 'indices must be contiguous 1..N');
          assert.equal(ordered[i]?.shard, c.battle.shard, 'layout order must match orderBattles()');
          if (c.full) {
            const numPart = c.parts.find((p) => p.kind === 'num');
            assert.equal(numPart?.text, String(c.index), 'every full label must carry its 1-based number');
          }
        }

        const fulls = run1.filter((c) => c.full);
        const markers = run1.filter((c) => !c.full);
        for (let i = 0; i < fulls.length; i++) {
          const a = fulls[i]!;
          const ax0 = a.x - (a.w * a.scale) / 2;
          const ax1 = a.x + (a.w * a.scale) / 2;
          const ay0 = a.y - (a.h * a.scale) / 2;
          const ay1 = a.y + (a.h * a.scale) / 2;

          // Full label vs full label
          for (let j = i + 1; j < fulls.length; j++) {
            const b = fulls[j]!;
            const bx0 = b.x - (b.w * b.scale) / 2;
            const bx1 = b.x + (b.w * b.scale) / 2;
            const by0 = b.y - (b.h * b.scale) / 2;
            const by1 = b.y + (b.h * b.scale) / 2;
            const overlaps = ax0 < bx1 && bx0 < ax1 && ay0 < by1 && by0 < ay1;
            assert.equal(overlaps, false, `seed ${fx.seed} T${fx.tide}: full labels ${a.index} and ${b.index} overlap`);
          }

          // Full label vs numbered marker including badge (Findings 2, 3, 7)
          for (const m of markers) {
            const nx = Math.max(ax0, Math.min(m.x, ax1));
            const ny = Math.max(ay0, Math.min(m.y, ay1));
            const dist = Math.hypot(nx - m.x, ny - m.y);
            assert.ok(
              dist >= MARKER_COLLISION_R * m.scale - 0.01,
              `seed ${fx.seed} T${fx.tide}: full label ${a.index} overlaps marker ${m.index} (dist=${dist.toFixed(2)} < ${(MARKER_COLLISION_R * m.scale).toFixed(2)})`,
            );
          }

          // Full label vs shard circle
          for (const s of geom.shards) {
            const nx = Math.max(ax0, Math.min(s.c.x, ax1));
            const ny = Math.max(ay0, Math.min(s.c.y, ay1));
            const dist = Math.hypot(nx - s.c.x, ny - s.c.y);
            assert.ok(dist >= s.r * 0.92 - 0.01, `seed ${fx.seed} T${fx.tide}: full label ${a.index} overlaps shard ${s.id}`);
          }
        }
      }
    }
  });

  it('never throws and keeps zero label-marker overlaps on crowded synthetic and reproducing seeds (Findings 1 & 2)', () => {
    // Reproducing seeds from round-2 review (285, 292, 371, 373, 377, 455, 575, 603).
    for (const seed of [285, 292, 371, 373, 377, 455, 575, 603]) {
      const { after, battles } = playTide1Battles(seed);
      const geom = buildGeometry(after.map, after.seed, 3);
      const placed = layoutBattleLabels(geom, battles, { me: 3, compactOthers: false, scale: 1, halfX: 100, halfY: 100 });
      assert.equal(placed.length, battles.length);
      const fulls = placed.filter((c) => c.full);
      const markers = placed.filter((c) => !c.full);
      for (const a of fulls) {
        const ax0 = a.x - (a.w * a.scale) / 2;
        const ax1 = a.x + (a.w * a.scale) / 2;
        const ay0 = a.y - (a.h * a.scale) / 2;
        const ay1 = a.y + (a.h * a.scale) / 2;
        for (const m of markers) {
          const nx = Math.max(ax0, Math.min(m.x, ax1));
          const ny = Math.max(ay0, Math.min(m.y, ay1));
          assert.ok(Math.hypot(nx - m.x, ny - m.y) >= MARKER_COLLISION_R * m.scale - 0.01, `seed ${seed}: label ${a.index} overlaps marker ${m.index}`);
        }
      }
    }

    // Crowded synthetic case: all 8 Heartring shards + all 8 Gates fighting simultaneously (forces demotion).
    const state = createMatch(455);
    const geom = buildGeometry(state.map, state.seed, 0);
    const crowdedIds = state.map.shards.filter((s) => s.kind === 'heart' || s.kind === 'gate').map((s) => s.id);
    const crowdedBattles = crowdedIds.map((id, i) => makeBattle(id, i % 8, (i + 1) % 8, i % 2 === 0));
    const placed = layoutBattleLabels(geom, crowdedBattles, { me: 0, compactOthers: false, scale: 1, halfX: 100, halfY: 100 });
    const fulls = placed.filter((c) => c.full);
    const markers = placed.filter((c) => !c.full);
    assert.ok(markers.length > 0, 'crowded 16-battle centre must trigger fallback demotion');
    for (const a of fulls) {
      const ax0 = a.x - (a.w * a.scale) / 2;
      const ax1 = a.x + (a.w * a.scale) / 2;
      const ay0 = a.y - (a.h * a.scale) / 2;
      const ay1 = a.y + (a.h * a.scale) / 2;
      for (const m of markers) {
        const nx = Math.max(ax0, Math.min(m.x, ax1));
        const ny = Math.max(ay0, Math.min(m.y, ay1));
        assert.ok(Math.hypot(nx - m.x, ny - m.y) >= MARKER_COLLISION_R * m.scale - 0.01);
      }
    }
  });

  it('renders markers with distinct shapes for took vs held, winner sigil + number, and matches PlaybackBar list order 1..N (Findings 4, 8 & 14)', async () => {
    const state = createMatch(2027);
    const battles = [makeBattle(20, 4, 5, false), makeBattle(0, 0, 1, true), makeBattle(10, 2, 3, true)];
    const ordered = orderBattles(battles, 0);
    assert.deepEqual(
      ordered.map((b) => b.shard),
      [0, 10, 20],
    );

    const boardHtml = await renderComponent('Board', {
      map: state.map,
      seed: state.seed,
      viewSeat: 0,
      me: 0,
      shards: state.shards,
      chips: battles,
      chipsLive: true,
      fit: 'width',
    });
    // Entry 1 (player's full label) has class chip-num with "1"; markers 2 (took -> polygon diamond) and 3 (held -> circle) carry distinct shapes + sigils + numbers.
    assert.ok(boardHtml.includes('data-battle-shard="0" data-battle-index="1" data-chip="full" data-interactive="false"'), boardHtml);
    assert.ok(/class="chip-num[^"]*"[^>]*>1<\/text>/.test(boardHtml), 'full label 1 must render its number "1"');
    assert.ok(boardHtml.includes('data-battle-shard="10" data-battle-index="2" data-chip="marker" data-interactive="false"'), boardHtml);
    assert.ok(boardHtml.includes('data-battle-shard="20" data-battle-index="3" data-chip="marker" data-interactive="false"'), boardHtml);
    assert.ok(boardHtml.includes('class="marker-bg marker-took'), 'took marker must use diamond polygon shape (FR-016)');
    assert.ok(boardHtml.includes('<circle class="marker-bg'), 'held marker must use circle shape (FR-016)');
    assert.ok(boardHtml.includes('>2</text>') && boardHtml.includes('>3</text>'), boardHtml);
    // Marker for seat 2 (crescent) and seat 4 (peak) must render Sigil SVG <path> elements.
    const markerSlice = boardHtml.slice(boardHtml.indexOf('data-battle-shard="10"'));
    assert.ok(markerSlice.includes('<path '), 'markers must render the winner sigil');

    const barHtml = await renderComponent('PlaybackBar', {
      session: {
        mode: 'play',
        me: 0,
        viewSeat: 0,
        state,
        phase: 'playback',
        orders: { kindles: [], drifts: [], braces: [], rekindle: null },
        selected: null,
        focusDrift: null,
        notice: null,
        speed: 1,
        paused: false,
        held: false,
        reduced: false,
        steps: [],
        stepIndex: 0,
        step: null,
        chips: battles,
        bell: null,
        bellPhase: 'sweep',
        bellDone: false,
        rules: state.params,
        tideNumber: 1,
        plan: null,
        adrift: false,
        bellAhead: null,
        income: null,
        bellForecast: [],
        deselect: () => undefined,
        kindle: () => undefined,
        canKindle: () => false,
        toggleBrace: () => undefined,
        driftBy: () => undefined,
        canDrift: () => false,
        removeDrift: () => undefined,
        removeKindle: () => undefined,
        removeBrace: () => undefined,
        clearOrders: () => undefined,
        suggest: () => undefined,
        lockIn: () => undefined,
        setSpeed: () => undefined,
        togglePause: () => undefined,
        nextStep: () => undefined,
        skip: () => undefined,
        continueAfterBell: () => undefined,
      },
    });
    const listItems = [...barHtml.matchAll(/<li[^>]*><b[^>]*>(\d+)\.<\/b>\s*([^<]+)/g)].map((m) => ({
      n: Number(m[1]),
      text: m[2]?.trim() ?? '',
    }));
    assert.deepEqual(
      listItems.map((x) => x.n),
      [1, 2, 3],
      'All battles list must be numbered 1..N without off-by-one',
    );
    assert.ok(listItems[0]?.text.startsWith('You took'), `item 1 should be player battle, got "${listItems[0]?.text}"`);
  });
});
