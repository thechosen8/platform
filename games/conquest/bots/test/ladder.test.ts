// Skill-ladder bots: valid orders, speed, determinism.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEATS, createMatch, createRng, validateOrders } from '@chosen8/conquest-rules';
import type { MatchState } from '@chosen8/conquest-rules';
import { decideBotOrders, runBotMatch, strongOrders, weakOrders } from '../src/index.ts';
import type { BotKind } from '../src/index.ts';

test('weak and strong bots always produce valid orders, including in 24-Tide matches', () => {
  const kinds: BotKind[] = ['strong', 'weak', 'balanced', 'expander', 'weak', 'cautious', 'weak', 'balanced'];
  for (const [m, params] of [[1, {}], [2, { tidesPerBell: 3 }]] as const) {
    runBotMatch(createMatch(m, params), kinds, (before, orders) => {
      for (let seat = 0; seat < SEATS; seat++) {
        const v = validateOrders(before, seat, orders[seat] ?? { kindles: [], drifts: [], braces: [], rekindle: null });
        assert.ok(v.ok, `match ${m} tide ${before.tide} seat ${seat} ${JSON.stringify(v)}`);
      }
    });
  }
});

test('strong decisions take under 50 ms and are deterministic', () => {
  const states: MatchState[] = [];
  runBotMatch(createMatch(9), ['balanced', 'expander', 'cautious', 'balanced', 'expander', 'cautious', 'balanced', 'expander'], (b) => {
    if (b.tide % 4 === 1) states.push(b);
  });
  const t0 = performance.now();
  for (const s of states) {
    const a = strongOrders(s, 3, createRng(5));
    const b = strongOrders(s, 3, createRng(5));
    assert.deepEqual(a, b);
  }
  const avg = (performance.now() - t0) / (states.length * 2);
  assert.ok(avg < 50, `average ${avg.toFixed(1)} ms`);
});

test('the weak bot prefers no defence: it never braces; decideBotOrders dispatches by kind', () => {
  const s = createMatch(4);
  for (let seat = 0; seat < SEATS; seat++) {
    const o = weakOrders(s, seat, createRng(seat));
    assert.equal(o.braces.length, 0);
    assert.ok(validateOrders(s, seat, o).ok);
    assert.deepEqual(decideBotOrders(s, seat, 'weak', createRng(seat)), o);
  }
});
