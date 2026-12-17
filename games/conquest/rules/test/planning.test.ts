// The planning times exported by the rules package mirror RULES.md ("A Tide", step 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIRST_PLAN_MS, PLAN_MS } from '../src/index.ts';

test('PLAN_MS and FIRST_PLAN_MS mirror the planning times in RULES.md', () => {
  const rules = readFileSync(join(import.meta.dirname, '..', '..', 'RULES.md'), 'utf8');
  const m = /\*\*Plan\*\* \((\d+) s; (\d+) s on Tide 1\)/.exec(rules);
  assert.ok(m, 'RULES.md states the planning time as "**Plan** (N s; M s on Tide 1)"');
  assert.equal(PLAN_MS, Number(m[1]) * 1000);
  assert.equal(FIRST_PLAN_MS, Number(m[2]) * 1000);
});
