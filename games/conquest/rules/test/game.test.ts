// The prototype wrapper (specs/002-engine-core, Story 5, tasks T038 and T039): the rules core as a
// `GameDefinition` of engine contract version 1. The wrapper adds no rule, so for the same map seed
// and the same recorded orders it must reach the state the core reaches (scenario 2).
//
// The orders are recorded from the game's own bots playing the core, with the core's own bot
// generator, and one seat a Tide gives no orders at all. The bots are reached by their file: the
// rules package does not depend on the bots package, and only a test may look that way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_HOST_SETTINGS, applyStep, checkOutcome, createRng, initialState, publicSeedOf } from '@chosen8/engine';
import type { MatchConfig, Move, Viewer } from '@chosen8/engine';
import { MIXED_PERSONALITIES, botOrders } from '../../bots/src/index.ts';
import {
  FIRST_PLAN_MS, PLAN_MS, SEATS, TIDES,
  conquestPrototype, conquestPrototypeTesting, createMatch, emptyOrders, isOver, ranking, resolveTide, validateOrders,
} from '../src/index.ts';
import type { LanternreachOptions, MatchState, Orders } from '../src/index.ts';
import { bySeat, position } from './helpers.ts';

const def = conquestPrototype;

/** Made-up match seeds: 64 hex characters that differ in every match. */
function matchSeed(n: number): string {
  return (0x9e3779b1 * (n + 1)).toString(16).padStart(16, '0').repeat(4).slice(0, 64);
}

/** A config as a shell would store it: eight seats, no teams, the game's one clock preset. */
function configOf(seed: string): MatchConfig<LanternreachOptions> {
  return {
    v: 1,
    gameId: def.id,
    rulesVersion: def.rulesVersion,
    seats: Array.from({ length: SEATS }, (_, seat) => ({ seat, team: null, occupant: { kind: 'bot' as const, bot: 'balanced' } })),
    options: {},
    clock: { ...def.clockPresets['standard']! },
    seed,
    standInBot: 'balanced',
    settings: { ...DEFAULT_HOST_SETTINGS },
  };
}

/** The action as the host hands it on: the output of the action schema. */
function parsed(orders: unknown): Orders {
  const result = def.actionSchema['~standard'].validate(orders);
  if (result instanceof Promise) throw new Error('the action schema must answer at once');
  assert.equal(result.issues, undefined, JSON.stringify(result.issues));
  if (result.issues !== undefined) throw new Error('unreachable');
  return result.value;
}

function refused(schema: typeof def.actionSchema | typeof def.optionsSchema, value: unknown): boolean {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) throw new Error('a schema must answer at once');
  return result.issues !== undefined && result.issues.length > 0;
}

test('20 map seeds, the same recorded orders: the wrapper and the core reach the same final state', () => {
  const mapSeeds = new Set<number>();
  for (let n = 0; n < 20; n++) {
    const config = configOf(matchSeed(n));
    let wrapped: MatchState = initialState(def, config);

    // The map seed is drawn from the public source, and the core builds the same match from it.
    assert.equal(wrapped.seed, createRng(publicSeedOf(config.seed)).int(2 ** 32));
    mapSeeds.add(wrapped.seed);
    let core = createMatch(wrapped.seed);
    assert.deepEqual(wrapped, core);

    const lineup = Array.from({ length: SEATS }, (_, seat) => MIXED_PERSONALITIES[(seat + n) % MIXED_PERSONALITIES.length]!);
    let step = 0;
    while (def.decision(wrapped) !== null) {
      step++;
      assert.deepEqual(def.decision(wrapped), { seats: [0, 1, 2, 3, 4, 5, 6, 7], resolveWhen: 'all', revisable: true });
      // The recorded orders of this Tide; one seat passes, which is a missing move for the wrapper
      // and no orders for the core.
      const recorded: (Orders | null)[] = botOrders(core, lineup);
      recorded[(step + n) % SEATS] = null;
      const batch: Move<Orders>[] = [];
      recorded.forEach((orders, seat) => {
        if (orders === null) return;
        assert.deepEqual(def.validate(def.view(wrapped, seat), seat, orders), { ok: true });
        // The schema hands the orders on as they are: nothing is added, dropped or reordered.
        assert.deepEqual(parsed(orders), orders);
        batch.push({ seat, action: parsed(orders) });
      });

      const viaCore = resolveTide(core, recorded);
      const viaWrapper = applyStep(def, config, wrapped, { step, batch });
      assert.deepEqual(viaWrapper.state, viaCore.state, `match ${n}, Tide ${step}`);
      assert.deepEqual(viaWrapper.events, viaCore.events.map((data) => ({ to: 'all', data })), `match ${n}, Tide ${step}`);
      core = viaCore.state;
      wrapped = viaWrapper.state;

      // The ranking is the core's at every state, and a valid outcome.
      const outcome = def.outcome(wrapped);
      assert.deepEqual(outcome.placements, ranking(core).map(({ seat, place }) => ({ seat, place })));
      assert.deepEqual(checkOutcome(outcome, config.seats), { ok: true });
      assert.equal(outcome.reason, isOver(core) ? 'tides-complete' : 'unfinished');
    }
    assert.equal(isOver(core), true);
    assert.equal(step, TIDES);
    assert.equal(step, def.maxSteps({ seats: config.seats, options: config.options }));
    assert.deepEqual(wrapped, core);
    assert.ok(wrapped.glow.some((glow) => glow > 0), 'the match was really played');
  }
  assert.equal(mapSeeds.size, 20);
});

test('the definition is the mapping of engine contract section 11', () => {
  assert.equal(def.id, 'conquest-prototype');
  assert.equal(def.rulesVersion, 1);
  assert.deepEqual(def.seats, { min: SEATS, max: SEATS });
  assert.equal(def.teams, 'ffa');
  assert.deepEqual(def.clockPresets, { standard: { turnMs: PLAN_MS, firstTurnMs: FIRST_PLAN_MS, bankMs: 0, incrementMs: 0 } });
  assert.equal(def.facts, undefined);
  // One object serves every match on a server: a write to it throws.
  assert.throws(() => { (def as { id: string }).id = 'other'; }, TypeError);
  assert.throws(() => { (def.clockPresets['standard'] as { turnMs: number }).turnMs = 1; }, TypeError);
});

test('every viewer sees the state itself, and nobody gets a default action', () => {
  const state = initialState(def, configOf(matchSeed(3)));
  for (const viewer of [0, 7, 'spectator', 'omniscient'] as Viewer[]) assert.equal(def.view(state, viewer), state);
  for (let seat = 0; seat < SEATS; seat++) assert.equal(def.defaultAction(def.view(state, seat), seat), null);
});

test('validate gives the core\'s verdict, with the failing order and its message as the detail', () => {
  const state = position({ 0: [0, 5], 5: [1, 5] });
  const orders: Orders = { ...emptyOrders(), drifts: [{ from: 0, to: 5, count: 2 }] };
  const core = validateOrders(state, 0, orders);
  assert.equal(core.ok, false);
  if (core.ok) return;
  assert.equal(core.code, 'NOT_LINKED');
  assert.deepEqual(def.validate(state, 0, orders), { ok: false, code: 'NOT_LINKED', detail: { order: core.order, message: core.message } });
  assert.deepEqual(def.validate(state, 0, emptyOrders()), { ok: true });
});

test('resolve takes a missing seat as no orders and an empty batch as a Tide in which nobody acts', () => {
  const state = position({ 0: [0, 5], 1: [null, 1] });
  const orders = bySeat({ 0: { drifts: [{ from: 0, to: 1, count: 3 }] } });
  const rng = createRng(matchSeed(1));
  assert.deepEqual(def.resolve(state, [{ seat: 0, action: orders[0]! }], rng).state, resolveTide(state, orders).state);
  assert.deepEqual(def.resolve(state, [], rng).state, resolveTide(state, []).state);
});

test('the action schema hands on orders of whole numbers alone, in the core\'s shape', () => {
  const full = { kindles: [{ shard: 0, count: 2 }], drifts: [{ from: 0, to: 1, count: 1 }], braces: [{ shard: 3 }], rekindle: { shard: 4 } };
  assert.deepEqual(parsed(full), full);
  // What the core's own normalising takes as empty is empty here too; unknown keys are not handed on.
  assert.deepEqual(parsed({}), emptyOrders());
  assert.deepEqual(parsed({ kindles: null, rekindle: undefined, extra: 1 }), emptyOrders());
  assert.deepEqual(parsed({ kindles: [{ shard: 0, count: 2, note: 'x' }] }), { ...emptyOrders(), kindles: [{ shard: 0, count: 2 }] });
  // A count or a shard out of range is for `validate`, which names the order; -0 is handed on as 0.
  assert.deepEqual(parsed({ kindles: [{ shard: 99, count: -5 }] }), { ...emptyOrders(), kindles: [{ shard: 99, count: -5 }] });
  assert.ok(Object.is(parsed({ braces: [{ shard: -0 }] }).braces[0]!.shard, 0));
  for (const bad of [
    null, undefined, 7, 'orders', [], [full],
    { kindles: {} }, { drifts: 'none' }, { braces: [null] }, { rekindle: [] }, { rekindle: 4 },
    { kindles: [{ shard: 0 }] }, { kindles: [{ shard: 0.5, count: 1 }] }, { kindles: [{ shard: 0, count: Number.NaN }] },
    { drifts: [{ from: 0, to: 1, count: Number.POSITIVE_INFINITY }] }, { drifts: [{ from: '0', to: 1, count: 1 }] },
    { braces: [{ shard: 2 ** 53 }] }, { rekindle: { shard: null } },
  ]) {
    assert.equal(refused(def.actionSchema, bad), true, JSON.stringify(bad) ?? String(bad));
  }
});

test('the options schema takes the empty options and nothing else', () => {
  const result = def.optionsSchema['~standard'].validate({});
  assert.deepEqual(result, { value: {} });
  for (const bad of [null, undefined, 3, 'x', [], { unlit: 'off' }]) assert.equal(refused(def.optionsSchema, bad), true);
});

test('the testing hooks: one table of eight, nothing hidden, the map as the public part', () => {
  const testing = conquestPrototypeTesting;
  assert.deepEqual(testing.tables, [{ label: '8 seats', options: {}, teams: [null, null, null, null, null, null, null, null] }]);
  const state = initialState(def, configOf(matchSeed(5)));
  const rng = createRng(matchSeed(6));
  for (const viewer of [0, 3, 'spectator'] as const) assert.equal(testing.hiddenVariant(state, viewer, rng), null);
  assert.equal(testing.hiddenBatch, undefined);
  assert.deepEqual(testing.publicParts!(def.view(state, 0)), { seed: state.seed, map: state.map });
});
