import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUSY_TIDES_SEED, extractBusyTides } from '../conquest/busy-tides.ts';

describe('busy-Tide fixtures (T036)', () => {
  it('extracts deterministic busy Tides with at least 4 battles and a Bell+Toll fixture', () => {
    const run1 = extractBusyTides(BUSY_TIDES_SEED, 25, 5);
    const run2 = extractBusyTides(BUSY_TIDES_SEED, 25, 5);
    assert.equal(run1.length, 5);
    assert.deepEqual(
      run1.map((f) => ({ seed: f.seed, tide: f.tide, battles: f.battles.length, dimmed: f.dimmedByToll })),
      run2.map((f) => ({ seed: f.seed, tide: f.tide, battles: f.battles.length, dimmed: f.dimmedByToll })),
    );
    for (const f of run1) {
      assert.ok(f.battles.length >= 4, `expected >= 4 battles, got ${f.battles.length}`);
    }
    assert.ok(
      run1.some((f) => f.bell !== null && f.dimmedByToll > 0),
      'fixtures must include at least one busy Bell+Toll Tide with Dim shards',
    );
  });
});
