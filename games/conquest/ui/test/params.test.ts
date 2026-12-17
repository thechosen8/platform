import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_PARAMS } from '@chosen8/conquest-rules';
import type { RuleParams } from '@chosen8/conquest-rules';
import {
  bellAfter,
  bellRhythm,
  braceRule,
  dimScoresNothing,
  incomeRule,
  multiplierOf,
  multiplierTag,
  scoringRule,
  tailwindRule,
  tidesIn,
  tollOn,
  tollRule,
} from '../src/rulesText.ts';

describe('rule numbers and options come from match params (T086)', () => {
  it('follows non-default RuleParams for tides, Bells, costs, Toll and Tailwind', () => {
    const custom: RuleParams = {
      ...DEFAULT_PARAMS,
      baseIncome: 6,
      incomeDivisor: 4,
      braceCost: 2,
      catchUpIncome: 2,
      tidesPerBell: 3,
      bellWeights: [1, 1, 1, 2, 1, 1, 1, 3],
      bellTollFrom: 2,
      bellTollAmount: 2,
      shardGlow: 2,
      heartringGlowBonus: 3,
      reachGlowBonus: 5,
    };

    assert.equal(tidesIn(custom), 24);
    assert.equal(bellAfter(custom, 2), null);
    assert.equal(bellAfter(custom, 3), 1);
    assert.equal(bellRhythm(custom), 'after every third Tide');
    assert.equal(multiplierOf(custom, 4), 2);
    assert.equal(multiplierTag(custom, 4), '×2');
    assert.equal(multiplierTag(custom, 8), '×3');
    assert.equal(multiplierTag(custom, 1), '');
    assert.ok(/^Each Tide: 6 \+ 1 per 4 shards/.test(incomeRule(custom)));
    assert.ok(/^Costs 2 income\./.test(braceRule(custom)));
    assert.ok(/\+2 more, the Tailwind/.test(tailwindRule(custom) ?? ''));
    assert.ok(/2 Glow per lit shard/.test(scoringRule(custom)));
    assert.ok(/\+3 per lit Heartring/.test(scoringRule(custom)));
    assert.ok(/\+5 per Reach/.test(scoringRule(custom)));
    assert.ok(/Bell 4 counts double/.test(scoringRule(custom)));
    assert.ok(/Bell 8 counts triple/.test(scoringRule(custom)));
    assert.ok(/holding 2 or more gives 2 sparks/.test(tollRule(custom) ?? ''));

    const quiet: RuleParams = {
      ...DEFAULT_PARAMS,
      unlit: 'off',
      bellTollAmount: 0,
      catchUpIncome: 0,
    };
    assert.equal(dimScoresNothing(quiet), false);
    assert.equal(tollOn(quiet), false);
    assert.equal(tollRule(quiet), null);
    assert.equal(tailwindRule(quiet), null);
  });

  it('contains no hardcoded rule numbers in interface copy under games/conquest/ui/src', () => {
    const srcDir = resolve('src');
    const files = readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    const forbidden = [/above the cap of \d+/, /\b16 Tides\b/, /\b24 Tides\b/, /Costs 1 income/];
    for (const file of files) {
      const text = readFileSync(join(srcDir, file), 'utf8');
      for (const re of forbidden) {
        assert.equal(re.test(text), false, `${file} contains hardcoded rule text matching ${re}`);
      }
    }
  });
});
