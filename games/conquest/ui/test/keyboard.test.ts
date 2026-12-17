import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch, isAdrift, rekindleTargets } from '@chosen8/conquest-rules';
import type { MatchState, ShardDef } from '@chosen8/conquest-rules';
import { buildGeometry, neighbourInDirection } from '../src/geometry.ts';
import type { BoardGeom, ShardGeom } from '../src/geometry.ts';
import { arrowPressBound, boardKeyCommand, boardShortcutEffect, linkedNeighbourInDirection, nextShardInDirection } from '../src/keyboard.ts';

/** A hand-made board: only what the navigation reads (centres and links). Screen y grows downward. */
function handGeom(points: ReadonlyArray<{ x: number; y: number; links: number[] }>): BoardGeom {
  const shards = points.map((p, id) => {
    const def: ShardDef = { id, kind: 'wing', side: 'left', reach: 0, sector: 0, x: 0, y: 0, links: p.links };
    return { id, def, c: { x: p.x, y: p.y } } as ShardGeom;
  });
  return { shards, links: [], stars: [], sectorAngle: [], minDist: 1, fitHalf: 1, centreR: 0, kx: 1, ky: 1 };
}

describe('keyboard navigation and shortcuts (T031)', () => {
  it('maps arrow keys, Enter, Space, letter shortcuts and Escape', () => {
    assert.deepEqual(boardKeyCommand('ArrowUp'), { type: 'move', dir: 'up' });
    assert.deepEqual(boardKeyCommand('ArrowDown'), { type: 'move', dir: 'down' });
    assert.deepEqual(boardKeyCommand('ArrowLeft'), { type: 'move', dir: 'left' });
    assert.deepEqual(boardKeyCommand('ArrowRight'), { type: 'move', dir: 'right' });
    assert.deepEqual(boardKeyCommand('Enter'), { type: 'activate' });
    assert.deepEqual(boardKeyCommand(' '), { type: 'activate' });
    assert.deepEqual(boardKeyCommand('k'), { type: 'shortcut', action: 'kindle' });
    assert.deepEqual(boardKeyCommand('K'), { type: 'shortcut', action: 'kindle' });
    assert.deepEqual(boardKeyCommand('d'), { type: 'shortcut', action: 'drift' });
    assert.deepEqual(boardKeyCommand('b'), { type: 'shortcut', action: 'brace' });
    assert.deepEqual(boardKeyCommand('r'), { type: 'shortcut', action: 'rekindle' });
    assert.deepEqual(boardKeyCommand('Escape'), { type: 'shortcut', action: 'cancel' });
    assert.equal(boardKeyCommand('x'), null);
  });

  it('leaves keys held with Ctrl, Meta or Alt to the browser', () => {
    for (const key of ['k', 'd', 'b', 'r', 'ArrowLeft', 'Enter', ' ', 'Escape']) {
      assert.equal(boardKeyCommand(key, { ctrlKey: true }), null, `Ctrl+${key}`);
      assert.equal(boardKeyCommand(key, { metaKey: true }), null, `Meta+${key}`);
      assert.equal(boardKeyCommand(key, { altKey: true }), null, `Alt+${key}`);
    }
    assert.deepEqual(boardKeyCommand('d', { altKey: false }), { type: 'shortcut', action: 'drift' });
  });

  // Shard 0 in the middle. Straight up sits an unlinked shard (1), close; further up and a little
  // to the side a linked one (2). Below: a linked shard (3). Left: only an unlinked shard (4).
  // Right: nothing at all.
  const fixed = handGeom([
    { x: 0, y: 0, links: [2, 3] },
    { x: 0, y: -10, links: [] },
    { x: 6, y: -20, links: [0] },
    { x: 0, y: 12, links: [0] },
    { x: -15, y: 0, links: [] },
  ]);

  it('follows a link in the arrow direction before a nearer shard that is not linked', () => {
    // The nearest shard upward is 1, and the directional fallback alone would pick it.
    assert.equal(neighbourInDirection(fixed, 0, 'up'), 1);
    assert.equal(linkedNeighbourInDirection(fixed, 0, 'up'), 2);
    assert.equal(nextShardInDirection(fixed, 0, 'up'), 2);
  });

  it('tells Up from Down and Left from Right', () => {
    assert.equal(nextShardInDirection(fixed, 0, 'up'), 2);
    assert.equal(nextShardInDirection(fixed, 0, 'down'), 3);
    assert.equal(nextShardInDirection(fixed, 3, 'up'), 0);
    assert.equal(nextShardInDirection(fixed, 2, 'down'), 0);
    assert.equal(nextShardInDirection(fixed, 4, 'right'), 0);
    assert.equal(nextShardInDirection(fixed, 0, 'left'), 4);
  });

  it('falls back to the nearest shard that way when no link leads there, and stops at the edge', () => {
    assert.equal(linkedNeighbourInDirection(fixed, 0, 'left'), null);
    assert.equal(nextShardInDirection(fixed, 0, 'left'), 4);
    assert.equal(nextShardInDirection(fixed, 0, 'right'), null);
    assert.equal(nextShardInDirection(fixed, 3, 'down'), null);
  });

  it('picks the linked neighbour closest to the arrow direction, not the nearest linked one', () => {
    // Two links upward: 1 is nearer but 50 degrees off, 2 is further and almost straight up.
    const g = handGeom([
      { x: 0, y: 0, links: [1, 2] },
      { x: 7.66, y: -6.43, links: [0] },
      { x: 1, y: -30, links: [0] },
    ]);
    assert.equal(nextShardInDirection(g, 0, 'up'), 2);
    assert.equal(nextShardInDirection(g, 0, 'right'), 1);
  });

  it('on the real map every arrow move along a link direction lands on a linked shard', () => {
    for (const seed of [1, 17, 2027]) {
      const state = createMatch(seed);
      const geom = buildGeometry(state.map, state.seed, 0);
      for (const s of geom.shards) {
        for (const dir of ['up', 'down', 'left', 'right'] as const) {
          const linked = linkedNeighbourInDirection(geom, s.id, dir);
          const next = nextShardInDirection(geom, s.id, dir);
          if (linked !== null) {
            assert.equal(next, linked);
            assert.ok(s.def.links.includes(linked), `shard ${s.id} ${dir}: ${linked} is not linked`);
          }
          if (next !== null) assert.notEqual(next, s.id);
        }
      }
    }
  });

  // SC-006: any shard from any other in at most 12 arrow presses. Searched over fixed seeds, every
  // viewing seat and the stretched layouts of tablet and desktop; the worst case found is asserted
  // exactly so a change in navigation shows up here.
  it('reaches any shard from any other in at most 12 arrow presses (SC-006)', () => {
    let worst = 0;
    let at = '';
    for (const seed of [1, 2, 3, 5, 8, 13, 17, 21, 34, 2027]) {
      const state = createMatch(seed);
      for (let seat = 0; seat < 8; seat++) {
        for (const [kx, ky] of [
          [1, 1],
          [1.5, 1],
          [1.75, 1],
          [1, 1.45],
        ] as const) {
          const bound = arrowPressBound(buildGeometry(state.map, state.seed, seat, kx, ky));
          if (bound > worst) {
            worst = bound;
            at = `seed ${seed}, seat ${seat}, stretch ${kx}x${ky}`;
          }
        }
      }
    }
    assert.ok(worst <= 12, `worst case ${worst} presses (${at})`);
    assert.equal(worst, WORST_ARROW_PRESSES, `worst case moved to ${worst} presses (${at})`);
  });
});

/** Worst case found by the search above (320 layouts). */
const WORST_ARROW_PRESSES = 8;

function adriftState(seed: number): MatchState {
  const base = createMatch(seed);
  return { ...base, shards: base.shards.map((s) => (s.owner === 0 ? { owner: 1, sparks: s.sparks } : s)) };
}

describe('letter shortcuts on the board (T031, T032)', () => {
  const state = createMatch(17);
  const haven = state.map.shards.find((d) => d.kind === 'haven' && d.reach === 0)!.id;
  const linked = state.map.shards[haven]!.links[0]!;
  const foreign = state.map.shards.find((d) => d.kind === 'haven' && d.reach === 3)!.id;
  const ctx = { state, me: 0, planning: true, adrift: false, selected: null as number | null };

  it('K kindles on the focused own shard, or on the selected shard when the focus is elsewhere', () => {
    assert.deepEqual(boardShortcutEffect(ctx, 'kindle', haven), { type: 'kindle', shard: haven });
    assert.deepEqual(boardShortcutEffect({ ...ctx, selected: haven }, 'kindle', linked), { type: 'kindle', shard: haven });
    assert.deepEqual(boardShortcutEffect(ctx, 'kindle', foreign), { type: 'none' });
  });

  it('B braces the focused own shard, or the selected shard', () => {
    assert.deepEqual(boardShortcutEffect(ctx, 'brace', haven), { type: 'brace', shard: haven });
    assert.deepEqual(boardShortcutEffect({ ...ctx, selected: haven }, 'brace', foreign), { type: 'brace', shard: haven });
    assert.deepEqual(boardShortcutEffect(ctx, 'brace', foreign), { type: 'none' });
  });

  it('D selects an origin or drifts to the focused shard, and never deselects', () => {
    assert.deepEqual(boardShortcutEffect(ctx, 'drift', haven), { type: 'activate', shard: haven });
    assert.deepEqual(boardShortcutEffect({ ...ctx, selected: haven }, 'drift', linked), { type: 'activate', shard: linked });
    assert.deepEqual(boardShortcutEffect({ ...ctx, selected: haven }, 'drift', haven), { type: 'none' });
  });

  it('Escape deselects only when something is selected', () => {
    assert.deepEqual(boardShortcutEffect({ ...ctx, selected: haven }, 'cancel', linked), { type: 'deselect' });
    assert.deepEqual(boardShortcutEffect(ctx, 'cancel', haven), { type: 'none' });
  });

  it('R does nothing for a guild that still holds a shard', () => {
    assert.deepEqual(boardShortcutEffect(ctx, 'rekindle', haven), { type: 'none' });
    assert.deepEqual(boardShortcutEffect(ctx, 'rekindle', foreign), { type: 'none' });
  });

  it('R rekindles on an allowed shard while Adrift, and nothing else works then', () => {
    const lost = adriftState(17);
    assert.equal(isAdrift(lost, 0), true);
    const targets = rekindleTargets(lost, 0);
    assert.ok(targets.length > 0);
    const target = targets[0]!;
    const notTarget = lost.shards.findIndex((_, i) => !targets.includes(i));
    const actx = { state: lost, me: 0, planning: true, adrift: true, selected: null };
    assert.deepEqual(boardShortcutEffect(actx, 'rekindle', target), { type: 'rekindle', shard: target });
    assert.deepEqual(boardShortcutEffect(actx, 'rekindle', notTarget), { type: 'none' });
    assert.deepEqual(boardShortcutEffect(actx, 'kindle', target), { type: 'none' });
    assert.deepEqual(boardShortcutEffect(actx, 'brace', target), { type: 'none' });
    assert.deepEqual(boardShortcutEffect(actx, 'drift', target), { type: 'none' });
  });

  it('does nothing outside planning, when watching, or for an unknown shard', () => {
    assert.deepEqual(boardShortcutEffect({ ...ctx, planning: false }, 'kindle', haven), { type: 'none' });
    assert.deepEqual(boardShortcutEffect({ ...ctx, me: null }, 'kindle', haven), { type: 'none' });
    assert.deepEqual(boardShortcutEffect(ctx, 'kindle', 999), { type: 'none' });
  });
});
