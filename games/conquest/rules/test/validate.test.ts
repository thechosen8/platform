// Income, Brace cost and every validation error code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, incomeBreakdownOf, incomeOf, isBehind, validateOrders } from '../src/index.ts';
import type { OrderErrorCode, Orders } from '../src/index.ts';
import { DRAFT1_PARAMS, ord, position } from './helpers.ts';

test('income: 4 + floor(shards / 3) + 1 per complete Reach + 1 per Heartring shard', () => {
  assert.equal(incomeOf(createMatch(3), 0), 4);
  // Full Reach 0 (5 shards) + Heartring 40 + Heartring 41 = 7 shards.
  const cells = { 0: [0, 1], 1: [0, 1], 2: [0, 1], 3: [0, 1], 4: [0, 1], 40: [0, 1], 41: [0, 1] } as const;
  const s = position(cells);
  assert.equal(incomeOf(s, 0), 4 + 2 + 1 + 2);
  assert.deepEqual(incomeBreakdownOf(s, 0), {
    base: 4, countedShards: 7, fromShards: 2, completeReaches: 1, fromReaches: 1, heartring: 2, fromHeartring: 2, catchUp: 0, total: 9,
  });
  // A complete Reach that is not the home Reach counts too.
  const t = position({ 5: [0, 1], 6: [0, 1], 7: [0, 1], 8: [0, 1], 9: [0, 1] });
  assert.equal(incomeOf(t, 0), 4 + 1 + 1);
  // Adrift: base income.
  assert.equal(incomeOf(t, 3), 4);
  // Draft-1 parameters reproduce the original formula: 4 + floor(shards / 2) + 2 per complete Reach.
  assert.equal(incomeOf(position(cells, 0, DRAFT1_PARAMS), 0), 4 + 3 + 2 + 2);
  // Base income lever: the Adrift allowance follows it.
  assert.equal(incomeOf(position({}, 0, { baseIncome: 5 }), 0), 5);
});

test('unlit income mode: a Dim shard does not count toward income only under glow-and-income', () => {
  const cells = { 0: [0, 1], 1: [0, 1], 2: [0, 0], 3: [0, 1], 4: [0, 1], 40: [0, 0] } as const;
  assert.equal(incomeOf(position(cells), 0), 4 + 2 + 1 + 1); // 'glow': income ignores Dim
  const s = position(cells, 0, { unlit: 'glow-and-income' });
  assert.equal(incomeOf(s, 0), 4 + 1); // 4 lit shards, Reach broken, Heartring Dim
});

test('catch-up income (Tailwind, off by default): +1 below the 4th-highest Glow after a Bell, never when Adrift', () => {
  const cells = { 0: [0, 1], 5: [1, 1], 10: [2, 1], 15: [3, 1], 20: [4, 1], 25: [5, 1], 30: [6, 1] } as const;
  const def = position(cells, 2);
  def.glow = [10, 9, 8, 7, 7, 6, 0, 0];
  def.bells = [{ bell: 1, tide: 2, scores: [] }];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((seat) => incomeOf(def, seat)), [4, 4, 4, 4, 4, 4, 4, 4]);
  const s = position(cells, 2, { catchUpIncome: 1 });
  s.glow = [10, 9, 8, 7, 7, 6, 0, 0];
  assert.equal(incomeOf(s, 0), 4); // no Bell recorded yet
  s.bells = [{ bell: 1, tide: 2, scores: [] }];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((seat) => incomeOf(s, seat)), [4, 4, 4, 4, 4, 5, 5, 4]);
  assert.equal(incomeBreakdownOf(s, 6).catchUp, 1);
  assert.equal(isBehind(s, 7), true); // seat 7 is behind but Adrift: base income only
});

test('Brace costs 1 spark of income', () => {
  const s = position({ 0: [0, 2], 1: [0, 1], 3: [0, 1] }); // income 4 + floor(3 / 3) = 5
  assert.equal(validateOrders(s, 0, ord({ kindles: [{ shard: 0, count: 4 }], braces: [{ shard: 1 }] })).ok, true);
  const r = validateOrders(s, 0, ord({ kindles: [{ shard: 0, count: 5 }], braces: [{ shard: 1 }] }));
  assert.deepEqual(r.ok ? null : [r.code, r.order], ['OVER_BUDGET', { kind: 'brace', index: 0 }]);
});

function code(state: Parameters<typeof validateOrders>[0], seat: number, o: Partial<Orders> | unknown): [OrderErrorCode, string, number] | 'ok' {
  const r = validateOrders(state, seat, (o && typeof o === 'object' && !Array.isArray(o) ? ord(o as Partial<Orders>) : o) as Orders);
  return r.ok ? 'ok' : [r.code, r.order.kind, r.order.index];
}

test('validation error codes', () => {
  // Seat 0: haven 0 (5), left wing 1 (2), hearth 3 (8). Seat 1: hearth 8 (3).
  const s = position({ 0: [0, 5], 1: [0, 2], 3: [0, 8], 8: [1, 3] }); // income 4 + 1 = 5
  assert.equal(code(s, 0, {}), 'ok');
  assert.deepEqual(code({ ...s, tide: 16 }, 0, {}), ['MATCH_OVER', 'orders', 0]);
  assert.deepEqual(code(s, 8, {}), ['BAD_SEAT', 'orders', 0]);
  assert.deepEqual(code(s, 0, 'nope'), ['MALFORMED', 'orders', 0]);
  assert.deepEqual(code(s, 0, { kindles: [null as never] }), ['MALFORMED', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 48, count: 1 }] }), ['UNKNOWN_SHARD', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 0, count: 0 }] }), ['BAD_COUNT', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 0, count: 1.5 }] }), ['BAD_COUNT', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 8, count: 1 }] }), ['NOT_OWNER', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 0, count: 3 }, { shard: 0, count: 1 }] }), ['KINDLE_OVER_CAP', 'kindle', 1]);
  assert.equal(code(s, 0, { kindles: [{ shard: 0, count: 3 }] }), 'ok'); // exactly 8 is fine
  assert.deepEqual(code(s, 0, { kindles: [{ shard: 1, count: 6 }] }), ['OVER_BUDGET', 'kindle', 0]);
  assert.deepEqual(code(s, 0, { braces: [{ shard: 0 }, { shard: 0 }] }), ['DUPLICATE_BRACE', 'brace', 1]);
  assert.deepEqual(code(s, 0, { braces: [{ shard: 8 }] }), ['NOT_OWNER', 'brace', 0]);
  assert.deepEqual(
    code(s, 0, {
      braces: [{ shard: 0 }],
      drifts: [
        { from: 3, to: 4, count: 1 },
        { from: 3, to: 2, count: 1 },
        { from: 3, to: 8, count: 1 },
        { from: 1, to: 3, count: 1 },
      ],
    }),
    ['TOO_MANY_ACTIONS', 'drift', 3],
  );
  assert.deepEqual(code(s, 0, { drifts: [{ from: 0, to: 3, count: 1 }] }), ['NOT_LINKED', 'drift', 0]);
  assert.deepEqual(code(s, 0, { drifts: [{ from: 0, to: 0, count: 1 }] }), ['NOT_LINKED', 'drift', 0]);
  assert.deepEqual(code(s, 0, { drifts: [{ from: 8, to: 3, count: 1 }] }), ['NOT_OWNER', 'drift', 0]);
  assert.deepEqual(code(s, 0, { braces: [{ shard: 3 }], drifts: [{ from: 3, to: 8, count: 1 }] }), ['BRACED_ORIGIN', 'drift', 0]);
  assert.deepEqual(
    code(s, 0, {
      drifts: [
        { from: 3, to: 8, count: 1 },
        { from: 3, to: 8, count: 2 },
      ],
    }),
    ['DUPLICATE_DRIFT', 'drift', 1],
  );
  assert.deepEqual(
    code(s, 0, {
      drifts: [
        { from: 0, to: 1, count: 4 },
        { from: 0, to: 2, count: 2 },
      ],
    }),
    ['DRIFT_EXCEEDS_SPARKS', 'drift', 1],
  );
  // Kindled sparks may drift: 5 + 2 kindled = 7.
  assert.equal(
    code(s, 0, {
      kindles: [{ shard: 0, count: 2 }],
      drifts: [
        { from: 0, to: 1, count: 5 },
        { from: 0, to: 2, count: 2 },
      ],
    }),
    'ok',
  );
  assert.deepEqual(code(s, 0, { rekindle: { shard: 5 } }), ['REKINDLE_NOT_ADRIFT', 'rekindle', 0]);
  // Seat 2 is Adrift: neutral shards and home shards with <= 2 sparks qualify.
  assert.equal(code(s, 2, { rekindle: { shard: 20 } }), 'ok');
  assert.deepEqual(code(s, 2, { rekindle: { shard: 8 } }), ['REKINDLE_BAD_TARGET', 'rekindle', 0]);
  assert.deepEqual(code(s, 2, { rekindle: { shard: 99 } }), ['UNKNOWN_SHARD', 'rekindle', 0]);
});
