import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import type { BattleEvent } from '@chosen8/conquest-rules';
import { BUSY_TIDES_SEED, extractBusyTides, playTideBattles } from '../../../../tools/sim/conquest/busy-tides.ts';
import { buildGeometry } from '../src/geometry.ts';
import {
  MARKER_BADGE_OFFSET,
  MARKER_BADGE_R,
  MARKER_COLLISION_R,
  MARKER_DIAMOND_R,
  MARKER_R,
  layoutBattleLabels,
  orderBattles,
} from '../src/labels.ts';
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

  it('never throws and keeps zero label-marker or badge-spark overlaps on real sweep seeds & phone scale 1.8 (Findings 1, 2 & round-3 #1, #4)', () => {
    // Real crashing combinations from the 143,982-layout sweep.
    const crashCases: Array<[number, number, number]> = [
      [137, 6, 5],
      [203, 2, 5],
      [285, 2, 3],
      [455, 1, 3],
      [575, 12, 0],
      [603, 8, 0],
    ];
    for (const [seed, tide, me] of crashCases) {
      const { after, battles } = playTideBattles(seed, tide);
      assert.equal(after.tide, tide, `playTideBattles(${seed}, ${tide}) reached Tide ${after.tide}`);
      const geom = buildGeometry(after.map, after.seed, me);
      for (const opts of [
        { me, compactOthers: false, scale: 1, halfX: 100, halfY: 100 },
        { me, compactOthers: true, scale: 1.8, halfX: 98.15, halfY: 98.15 },
      ]) {
        const placed = layoutBattleLabels(geom, battles, opts);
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
            assert.ok(
              Math.hypot(nx - m.x, ny - m.y) >= MARKER_COLLISION_R * m.scale - 0.01,
              `seed ${seed} T${tide} me=${me} compact=${opts.compactOthers}: label ${a.index} overlaps marker ${m.index}`,
            );
          }
        }
      }
    }

    // Real phone bounds (98.15) & marker-vs-marker + diamond reach + badge-spark checks (round-4 #1, #2, #3).
    const PHONE_HALF = 98.15;
    const phoneCases: Array<[number, number, number]> = [
      [3, 14, 0], // round-4 repro: adjacent markers #1/#5 at scale 1.8
      [2, 11, 3], // round-4 repro: marker #5 badge on marker #4 body at 390 px
      [4, 5, 0], // round-5 #2: exercises board-bound clamping at scale 1.8
      [18, 11, 5], // round-5 #2: exercises board-bound clamping at scale 1.8
      [348, 15, 3], // round-5 #4: fallback marker-vs-marker (#2 and #3) at scale 1.8
      ...Array.from({ length: 30 }, (_, i): [number, number, number] => [i + 1, 1, 0]),
    ];
    for (const [seed, tide, me] of phoneCases) {
      const { after, battles } = playTideBattles(seed, tide);
      assert.equal(after.tide, tide);
      const geom = buildGeometry(after.map, after.seed, me);
      const placed = layoutBattleLabels(geom, battles, {
        me,
        compactOthers: true,
        scale: 1.8,
        halfX: PHONE_HALF,
        halfY: PHONE_HALF,
      });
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
          assert.ok(
            Math.hypot(nx - m.x, ny - m.y) >= MARKER_COLLISION_R * m.scale - 0.01,
            `phone seed ${seed} T${tide}: full label ${a.index} overlaps pre-placed marker ${m.index}`,
          );
        }
      }
      for (let i = 0; i < markers.length; i++) {
        const m = markers[i]!;
        const mr = (m.result === 'took' ? MARKER_DIAMOND_R : MARKER_R) * m.scale;
        const bx = m.x + MARKER_BADGE_OFFSET * m.scale;
        const by = m.y - MARKER_BADGE_OFFSET * m.scale;
        const br = MARKER_BADGE_R * m.scale;
        // Board bounds check (using diamond reach for took markers, round-4 #2 & #3).
        assert.ok(
          Math.abs(m.x) + mr <= PHONE_HALF + 0.01 && Math.abs(m.y) + mr <= PHONE_HALF + 0.01,
          `phone seed ${seed} T${tide}: marker ${m.index} body clips phone board edge`,
        );
        assert.ok(
          Math.abs(bx) + br <= PHONE_HALF + 0.01 && Math.abs(by) + br <= PHONE_HALF + 0.01,
          `phone seed ${seed} T${tide}: marker ${m.index} badge clips phone board edge`,
        );
        // Badge vs neighbouring shard spark numbers.
        for (const other of geom.shards) {
          if (other.id === m.battle.shard) continue;
          const dist = Math.hypot(bx - other.c.x, by - other.c.y);
          assert.ok(
            dist >= br + other.r * 0.75 - 0.05,
            `phone seed ${seed} T${tide}: marker ${m.index} badge on shard ${m.battle.shard} overlaps shard ${other.id} spark number (dist=${dist.toFixed(2)})`,
          );
        }
        // Marker vs marker (body and badge, round-4 #1).
        for (let j = i + 1; j < markers.length; j++) {
          const n = markers[j]!;
          const nr = (n.result === 'took' ? MARKER_DIAMOND_R : MARKER_R) * n.scale;
          const nbx = n.x + MARKER_BADGE_OFFSET * n.scale;
          const nby = n.y - MARKER_BADGE_OFFSET * n.scale;
          const nbr = MARKER_BADGE_R * n.scale;
          assert.ok(
            Math.hypot(m.x - n.x, m.y - n.y) >= mr + nr - 0.05,
            `phone seed ${seed} T${tide}: marker ${m.index} body overlaps marker ${n.index} body`,
          );
          assert.ok(
            Math.hypot(m.x - nbx, m.y - nby) >= mr + nbr - 0.05,
            `phone seed ${seed} T${tide}: marker ${m.index} body overlaps marker ${n.index} badge`,
          );
          assert.ok(
            Math.hypot(bx - n.x, by - n.y) >= br + nr - 0.05,
            `phone seed ${seed} T${tide}: marker ${m.index} badge overlaps marker ${n.index} body`,
          );
          assert.ok(
            Math.hypot(bx - nbx, by - nby) >= br + nbr - 0.05,
            `phone seed ${seed} T${tide}: marker ${m.index} badge overlaps marker ${n.index} badge`,
          );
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

  it('fallback treats board bounds, other shards, and placed markers as hard limits over own-shard margin (round-6 #4)', () => {
    // Hand-made BoardGeom where no rim spot clears both hard limits and own-shard margin:
    // - Shard 0 at (0, 0) with r = 5.0 at scale 1.8 (mr = 5.4, br = 3.78).
    // - Diagonal neighbours at (±14, ±14) with r = 8.5 plus tight board halfX/halfY = 14.0:
    //   1.75x spots clear own shard (+1.10) but clip a neighbour or board edge (-0.52),
    //   while 1.25x/1.48x cardinal spots clear every hard limit (>= 0) and give way only on own-shard margin.
    const state = createMatch(1);
    const baseGeom = buildGeometry(state.map, state.seed, 0);
    const mkShard = (id: number, x: number, y: number, r: number) => ({
      ...baseGeom.shards[id]!,
      id,
      c: { x, y },
      r,
    });
    const tightGeom = {
      ...baseGeom,
      shards: [
        mkShard(0, 0, 0, 5.0),
        mkShard(1, -12.5, 12.5, 8.5),
        mkShard(2, 12.5, 12.5, 8.5),
        mkShard(3, -12.5, -12.5, 8.5),
        mkShard(4, 12.5, -12.5, 8.5),
      ],
    };
    const HALF = 11.4;
    const scale = 1.8;
    // Battle on shard 0 (not involving me = 7) with compactOthers: true forces marker placement.
    const battle = makeBattle(0, 1, 2, false);
    const placed = layoutBattleLabels(tightGeom, [battle], {
      me: 7,
      compactOthers: true,
      scale,
      halfX: HALF,
      halfY: HALF,
    });
    assert.equal(placed.length, 1);
    const m = placed[0]!;
    assert.equal(m.full, false);
    const mr = MARKER_R * scale;
    const br = MARKER_BADGE_R * scale;
    const bx = m.x + MARKER_BADGE_OFFSET * scale;
    const by = m.y - MARKER_BADGE_OFFSET * scale;

    // Must clear board edge (with 0.5 margin) for both body and badge.
    assert.ok(Math.abs(m.x) + mr <= HALF - 0.5 + 0.01 && Math.abs(m.y) + mr <= HALF - 0.5 + 0.01, 'marker body must clear board edge');
    assert.ok(Math.abs(bx) + br <= HALF - 0.5 + 0.01 && Math.abs(by) + br <= HALF - 0.5 + 0.01, 'marker badge must clear board edge');
    // Must clear every neighbouring shard's spark-number zone.
    for (const other of tightGeom.shards.slice(1)) {
      assert.ok(
        Math.hypot(m.x - other.c.x, m.y - other.c.y) >= mr + other.r * 0.72 - 0.01,
        `marker body overlapped neighbour shard ${other.id}`,
      );
      assert.ok(
        Math.hypot(bx - other.c.x, by - other.c.y) >= br + other.r * 0.8 - 0.01,
        `marker badge overlapped neighbour shard ${other.id}`,
      );
    }
    // Confirm the fallback actually engaged (gave way on own-shard margin).
    const ownBodyClear = Math.hypot(m.x, m.y) - (mr + 5.0 * 0.45);
    const ownBadgeClear = Math.hypot(bx, by) - (br + 5.0 * 0.55);
    assert.ok(Math.min(ownBodyClear, ownBadgeClear) < 0, 'test must exercise the fallback path where own-shard margin gives way');
  });

  it('renders per-marker shapes for took, held and tie, keeps badge inside MARKER_COLLISION_R, and matches PlaybackBar legend & list 1..N (round-3 #1, #2, #3)', async () => {
    const state = createMatch(2027);
    const tieBattle: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 30,
      ownerBefore: 6,
      ownerAfter: 6,
      sparksBefore: 3,
      sparksAfter: 0,
      braced: false,
      captured: false,
      tie: true,
      ownerTied: true,
      winner: null,
      runnerUpStrength: 4,
      defenderCapped: false,
      forces: [
        { seat: 6, role: 'defender', sparks: 3, footing: 1, braceBonus: 0, strength: 4, result: 'tied' },
        { seat: 7, role: 'attacker', sparks: 4, footing: 0, braceBonus: 0, strength: 4, result: 'tied' },
      ],
    };
    const battles = [makeBattle(20, 4, 5, false), makeBattle(0, 0, 1, true), makeBattle(10, 2, 3, true), tieBattle];
    const ordered = orderBattles(battles, 0);
    assert.deepEqual(
      ordered.map((b) => b.shard),
      [0, 10, 20, 30],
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
    // Extract each rendered battle <g> element by shard id so swapping shapes between markers fails.
    const chipChunks = boardHtml.split('<g class="chip ');
    const chipGroup = (shardId: number): string => {
      const found = chipChunks.find((chunk) => chunk.includes(`data-battle-shard="${shardId}"`));
      assert.ok(found, `missing rendered battle group for shard ${shardId}`);
      return found;
    };
    // Entry 1 (player's full label)
    assert.ok(boardHtml.includes('data-battle-shard="0" data-battle-index="1" data-chip="full" data-interactive="false"'), boardHtml);
    assert.ok(/class="chip-num[^"]*"[^>]*>1<\/text>/.test(boardHtml), 'full label 1 must render its number "1"');
    // Entry 2 (took marker): diamond <polygon class="marker-bg marker-took">, no <circle class="marker-bg>, carries sigil <path> and badge "2".
    const tookGroup = chipGroup(10);
    assert.ok(tookGroup.includes('data-battle-index="2" data-chip="marker"'));
    assert.ok(tookGroup.includes('<polygon class="marker-bg marker-took'), 'took marker must render diamond polygon');
    assert.equal(tookGroup.includes('<circle class="marker-bg'), false, 'took marker must not render circle bg');
    assert.ok(tookGroup.includes('<path '), 'took marker must render winner sigil');
    assert.ok(tookGroup.includes('>2</text>'));
    // Entry 3 (held marker): <circle class="marker-bg>, no marker-took polygon, carries sigil <path> and badge "3".
    const heldGroup = chipGroup(20);
    assert.ok(heldGroup.includes('data-battle-index="3" data-chip="marker"'));
    assert.ok(heldGroup.includes('<circle class="marker-bg'), 'held marker must render circle');
    assert.equal(heldGroup.includes('marker-took'), false, 'held marker must not render took diamond');
    assert.ok(heldGroup.includes('<path '), 'held marker must render winner sigil');
    assert.ok(heldGroup.includes('>3</text>'));
    // Entry 4 (tie marker): <circle class="marker-bg> + "=" glyph + badge "4".
    const tieGroup = chipGroup(30);
    assert.ok(tieGroup.includes('data-battle-index="4" data-chip="marker"'));
    assert.ok(tieGroup.includes('<circle class="marker-bg'), 'tie marker must render circle');
    assert.ok(/class="marker-tie[^"]*"[^>]*>=<\/text>/.test(tieGroup), 'tie marker must render "=" glyph');
    assert.ok(tieGroup.includes('>4</text>'));

    // Verify rendered badge furthest reach is <= MARKER_COLLISION_R (round-3 #1).
    const badgePos = /class="marker-badge[^"]*"\s+transform="translate\(([-\d.]+)\s+([-\d.]+)\)"/.exec(tookGroup);
    const badgeRad = /class="marker-badge-bg[^"]*"\s+r="([\d.]+)"/.exec(tookGroup);
    assert.ok(badgePos && badgeRad, 'marker badge transform and radius must be present in SVG');
    const reach = Math.hypot(Number(badgePos[1]), Number(badgePos[2])) + Number(badgeRad[1]);
    assert.ok(
      reach <= MARKER_COLLISION_R + 0.001,
      `rendered marker badge reach ${reach.toFixed(3)} exceeds MARKER_COLLISION_R (${MARKER_COLLISION_R})`,
    );
    assert.ok(MARKER_R < MARKER_COLLISION_R);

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
      [1, 2, 3, 4],
      'All battles list must be numbered 1..N without off-by-one',
    );
    assert.ok(listItems[0]?.text.startsWith('You took'), `item 1 should be player battle, got "${listItems[0]?.text}"`);
    // PlaybackBar legend matches map shapes, asserting each icon next to its own word (round-3 #2 & round-4 #4).
    assert.ok(
      /<span class="key[^"]*"><i class="ring took[^"]*"[^>]*><\/i>changed hands<\/span>/.test(barHtml),
      'legend must pair rotated diamond (.ring.took) with "changed hands"',
    );
    assert.ok(
      /<span class="key[^"]*"><i class="ring svelte-[^"]*"[^>]*><\/i>held<\/span>/.test(barHtml),
      'legend must pair plain circle (.ring without took/tie or "=") with "held"',
    );
    assert.ok(
      /<span class="key[^"]*"><i class="ring tie[^"]*"[^>]*>=<\/i>tie<\/span>/.test(barHtml),
      'legend must pair dashed circle with "=" (.ring.tie) with "tie"',
    );
    const barSrc = readFileSync(resolve('src', 'PlaybackBar.svelte'), 'utf8');
    assert.ok(
      /\.ring\.took\s*\{[^}]*border-radius:\s*1px[^}]*transform:\s*rotate\(45deg\)|\.ring\.took\s*\{[^}]*transform:\s*rotate\(45deg\)[^}]*border-radius:\s*1px/.test(
        barSrc,
      ),
      'PlaybackBar.svelte .ring.took must have both square border-radius (1px) and rotate(45deg) to form a diamond',
    );
    assert.ok(
      /\.ring\.tie\s*\{[^}]*border-style:\s*dashed/.test(barSrc),
      'PlaybackBar.svelte .ring.tie must have a dashed border',
    );
  });
});
