// The prototype definition under the shared property kit (spec 002, Story 5, FR-029): every property
// of the kit on whole matches played through the real match host with the three seat-filling bots.
// A game entry is rules plus bots, so the run lives in the bots package. The registry imports this
// package, so the test builds its own entry, as the registry does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEntry } from '@chosen8/engine';
import { PROPERTIES, formatReport, runGameProperties } from '@chosen8/engine-testkit';
import { conquestPrototype, conquestPrototypeTesting } from '@chosen8/conquest-rules';
import type { LanternreachTypes } from '@chosen8/conquest-rules';
import { MIXED_PERSONALITIES, STAND_IN_BOT, seatBots } from '../src/index.ts';

const entry: GameEntry<LanternreachTypes> = { definition: conquestPrototype, bots: seatBots, standInBot: STAND_IN_BOT };

/** A made-up run seed. */
const SEED = '7a11de0000000000000000000000000000000000000000000000000000c0ffee';
const MATCHES = 2;

test('the seat-filling bots are the three mixed personalities, the balanced one standing in', () => {
  assert.deepEqual(Object.keys(seatBots).sort(), [...MIXED_PERSONALITIES].sort());
  assert.equal(STAND_IN_BOT, 'balanced');
  assert.ok(Object.hasOwn(seatBots, STAND_IN_BOT));
  for (const bot of Object.values(seatBots)) {
    assert.ok(Number.isInteger(bot.strength) && bot.label.length > 0);
    assert.throws(() => { (bot as { strength: number }).strength = 99; }, TypeError);
  }
});

test(`the prototype passes every property of the kit over ${MATCHES} matches`, async () => {
  const report = await runGameProperties(entry, conquestPrototypeTesting, {
    seed: SEED, matches: MATCHES, command: 'bun run --filter @chosen8/conquest-bots test',
  });
  assert.deepEqual(report.failures, [], formatReport(report));
  if (report.replay !== null) return;   // a reproduce line narrowed the run to one case
  for (const property of PROPERTIES) assert.equal(report.checked[property], MATCHES, property);
  // Nothing passes by checking nothing: the map was compared across secret seeds, every seat of
  // every Tide was asked for its default action, and all three bots played.
  assert.ok(report.publicParts > 0);
  assert.equal(report.defaultActions, MATCHES * 16 * 8);
  assert.deepEqual(Object.keys(report.bots).sort(), ['balanced', 'cautious', 'expander']);
  // The state hides nothing, so the game gives no hidden variant and no other batch to compare.
  assert.equal(report.variants, 0);
  assert.equal(report.hiddenBatches, 0);
});
