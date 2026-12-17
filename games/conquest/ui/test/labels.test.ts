import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import type { BattleEvent } from '@chosen8/conquest-rules';
import { BUSY_TIDES_SEED, extractBusyTides } from '../../../../tools/sim/conquest/busy-tides.ts';
import { buildGeometry } from '../src/geometry.ts';
import { MARKER_R, layoutBattleLabels, orderBattles } from '../src/labels.ts';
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

          // Full label vs numbered marker (Finding 3)
          for (const m of markers) {
            const nx = Math.max(ax0, Math.min(m.x, ax1));
            const ny = Math.max(ay0, Math.min(m.y, ay1));
            const dist = Math.hypot(nx - m.x, ny - m.y);
            assert.ok(
              dist >= MARKER_R * m.scale - 0.01,
              `seed ${fx.seed} T${fx.tide}: full label ${a.index} overlaps marker ${m.index}`,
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

  it('renders markers with winner sigil + battle number and matches PlaybackBar list order 1..N (Findings 4 & 14)', async () => {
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
    // Entry 1 (player's full label) has class chip-num "1"; markers 2 and 3 carry both sigil paths and marker-num "2"/"3".
    assert.ok(boardHtml.includes('data-battle-shard="0" data-battle-index="1" data-chip="full" data-interactive="false"'), boardHtml);
    assert.ok(boardHtml.includes('class="chip-num'), boardHtml);
    assert.ok(boardHtml.includes('data-battle-shard="10" data-battle-index="2" data-chip="marker" data-interactive="false"'), boardHtml);
    assert.ok(boardHtml.includes('data-battle-shard="20" data-battle-index="3" data-chip="marker" data-interactive="false"'), boardHtml);
    assert.ok(boardHtml.includes('>2</text>') && boardHtml.includes('>3</text>'), boardHtml);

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
