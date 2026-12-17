import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import { buildGeometry } from '../src/geometry.ts';
import { boardKeyCommand, nextShardInDirection } from '../src/keyboard.ts';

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
    assert.equal(boardKeyCommand('k', { ctrlKey: true }), null);
    assert.equal(boardKeyCommand('k', { metaKey: true }), null);
    assert.equal(boardKeyCommand('x'), null);
  });

  it('moves along links with directional fallback across all 48 shards', () => {
    const state = createMatch(17);
    const geom = buildGeometry(state.map, state.seed, 0);
    for (const s of geom.shards) {
      let moved = 0;
      for (const dir of ['up', 'down', 'left', 'right'] as const) {
        const next = nextShardInDirection(geom, s.id, dir);
        if (next !== null) {
          assert.notEqual(next, s.id);
          assert.ok(next >= 0 && next < 48);
          moved++;
        }
      }
      assert.ok(moved >= 2, `shard ${s.id} should be able to move in at least two directions`);
    }
  });
});
