import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_PARAMS, createMatch, emptyOrders } from '@chosen8/conquest-rules';
import type { BattleEvent, BellEvent, TideEvent } from '@chosen8/conquest-rules';
import { battleSentence, bellBreakdown, bellRecap, recapFor } from '../src/describe.ts';
import { guild } from '../src/guilds.ts';
import { buildTollSummary } from '../src/playback.ts';
import { renderComponent } from './render.ts';

describe('Tide recap, battle explanations, Dim/Toll and Tailwind accessibility (T038, T039, T071-T073)', () => {
  it('explains captures, braced holds, defender cap and both tie kinds in battleSentence (T038, Finding 13)', () => {
    const state = createMatch(12);

    // Braced hold: 4 sparks + 1 Footing + 3 Brace = 8 vs 5 -> keeps 8 - 5 = 3 sparks.
    const bracedHold: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 0,
      ownerBefore: 0,
      ownerAfter: 0,
      sparksBefore: 4,
      sparksAfter: 3,
      braced: true,
      captured: false,
      tie: false,
      ownerTied: false,
      winner: 0,
      runnerUpStrength: 5,
      defenderCapped: false,
      forces: [
        { seat: 0, role: 'defender', sparks: 4, footing: 1, braceBonus: 3, strength: 8, result: 'won' },
        { seat: 1, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'lost' },
      ],
    };
    const holdText = battleSentence(state.map, bracedHold, 0);
    assert.ok(/You held /.test(holdText));
    assert.ok(/\+1 Footing/.test(holdText));
    assert.ok(/\+3 Brace/.test(holdText));
    assert.ok(/3 sparks remain\./.test(holdText));

    // Capture from neutral garrison.
    const captureNeutral: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 1,
      ownerBefore: null,
      ownerAfter: 0,
      sparksBefore: 1,
      sparksAfter: 4,
      braced: false,
      captured: true,
      tie: false,
      ownerTied: false,
      winner: 0,
      runnerUpStrength: 2,
      defenderCapped: false,
      forces: [
        { seat: 0, role: 'attacker', sparks: 6, footing: 0, braceBonus: 0, strength: 6, result: 'won' },
        { seat: null, role: 'defender', sparks: 1, footing: 1, braceBonus: 0, strength: 2, result: 'lost' },
      ],
    };
    const capText = battleSentence(state.map, captureNeutral, 0);
    assert.ok(/You took .* from the neutral garrison/.test(capText));
    assert.ok(/4 sparks remain\./.test(capText));

    // Owner-tied Dim.
    const ownerTie: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 1,
      ownerBefore: 0,
      ownerAfter: 0,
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
        { seat: 0, role: 'defender', sparks: 3, footing: 1, braceBonus: 0, strength: 4, result: 'tied' },
        { seat: 2, role: 'attacker', sparks: 4, footing: 0, braceBonus: 0, strength: 4, result: 'tied' },
      ],
    };
    const ownerTieText = battleSentence(state.map, ownerTie, 0);
    assert.ok(/^Tie at /.test(ownerTieText));
    assert.ok(/goes Dim/.test(ownerTieText));
    assert.equal(/\b(took|held)\b/.test(ownerTieText), false, 'tie sentence must not name a winner');

    // Attackers-only tie (defender untouched).
    const attackersTie: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 10,
      ownerBefore: 2,
      ownerAfter: 2,
      sparksBefore: 1,
      sparksAfter: 1,
      braced: false,
      captured: false,
      tie: true,
      ownerTied: false,
      winner: null,
      runnerUpStrength: 5,
      defenderCapped: false,
      forces: [
        { seat: 2, role: 'defender', sparks: 1, footing: 1, braceBonus: 0, strength: 2, result: 'won' },
        { seat: 0, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'tied' },
        { seat: 1, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'tied' },
      ],
    };
    const atkTieText = battleSentence(state.map, attackersTie, 0);
    assert.ok(/^Tie at /.test(atkTieText));
    assert.ok(/garrison is untouched/.test(atkTieText));
    assert.equal(/\b(took|held)\b/.test(atkTieText), false, 'tie sentence must not name a winner');
  });

  it('names only the tied opponent (not the untouched defender) in 3-way tie Recap (Finding 8)', () => {
    const state = createMatch(12);
    const threeWayTie: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 10,
      ownerBefore: 2,
      ownerAfter: 2,
      sparksBefore: 1,
      sparksAfter: 1,
      braced: false,
      captured: false,
      tie: true,
      ownerTied: false,
      winner: null,
      runnerUpStrength: 5,
      defenderCapped: false,
      forces: [
        { seat: 2, role: 'defender', sparks: 1, footing: 1, braceBonus: 0, strength: 2, result: 'won' },
        { seat: 0, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'tied' },
        { seat: 1, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'tied' },
      ],
    };
    const lines = recapFor(state.map, [threeWayTie], 0, state.shards);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.shard, 10);
    const tiedClause = lines[0]?.text.match(/tied with ([^;]+);/)?.[1] ?? '';
    assert.equal(tiedClause, guild(1).name, 'only the tied opponent (not the untouched defender) must appear after "tied with"');
  });

  it('includes Scatter and exact shard links on battle gains in recapFor (T039, Finding 14)', () => {
    const state = createMatch(12);
    const capture: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 1,
      ownerBefore: null,
      ownerAfter: 0,
      sparksBefore: 1,
      sparksAfter: 4,
      braced: false,
      captured: true,
      tie: false,
      ownerTied: false,
      winner: 0,
      runnerUpStrength: 2,
      defenderCapped: false,
      forces: [
        { seat: 0, role: 'attacker', sparks: 6, footing: 0, braceBonus: 0, strength: 6, result: 'won' },
        { seat: null, role: 'defender', sparks: 1, footing: 1, braceBonus: 0, strength: 2, result: 'lost' },
      ],
    };
    const events: TideEvent[] = [
      {
        type: 'clash',
        step: 'clash',
        a: { seat: 0, from: 0, to: 1, sent: 4, survivors: 2 },
        b: { seat: 1, from: 1, to: 0, sent: 2, survivors: 0 },
      },
      capture,
      { type: 'scatter', step: 'scatter', shard: 0, lost: 2, sparksAfter: 8 },
      { type: 'scatter', step: 'scatter', shard: 6, lost: 1, sparksAfter: 8 }, // owned by seat 1, not seat 0
      { type: 'adrift', step: 'status', seat: 0 },
    ];
    const lines = recapFor(state.map, events, 0, state.shards);
    assert.equal(lines.length, 4);
    const clashLine = lines.find((l) => /met /.test(l.text));
    assert.deepEqual(clashLine?.shards?.map((s) => s.id), [0, 1], 'clash line must link both from and to shards');
    const took = lines.find((l) => l.text.startsWith('You took'));
    assert.equal(took?.shard, 1);
    assert.deepEqual(took?.shards?.map((s) => s.id), [1]);
    const scatter = lines.find((l) => l.text.startsWith('Scatter'));
    assert.equal(scatter?.shard, 0);
    assert.ok(/2 sparks lost/.test(scatter?.text ?? ''));
    const adriftLine = lines.find((l) => /Adrift/.test(l.text));
    assert.ok(adriftLine?.text.includes('Adrift'));
  });

  it('links every Dim, unlit-Reach, and Toll shard in bellRecap and counts Dim separately from lit (T071, T072, Findings 9, 10 & 14)', async () => {
    const state = createMatch(12);
    // Give seat 0 shards 0..4 (complete Reach 0) plus shard 6 (in Reach 1, also pre-Dim to verify Reach filter!),
    // with shard 2 pre-Dim (0 sparks) and shards 0 & 1 dimmed by Toll.
    const shardsAfter = state.shards.map((s, id) => {
      if (id === 0 || id === 1 || id === 2 || id === 6) return { owner: 0, sparks: 0 };
      if (id === 3 || id === 4) return { owner: 0, sparks: 2 };
      return s;
    });
    const bell: BellEvent = {
      type: 'bell',
      step: 'bell',
      tide: 2,
      bell: 1,
      scores: Array.from({ length: 8 }, (_, seat) => ({
        seat,
        shards: seat === 0 ? 5 : 2,
        scoringShards: seat === 0 ? 4 : 2,
        dimShards: seat === 0 ? 1 : 0,
        shardGlow: seat === 0 ? 4 : 2,
        heartring: 0,
        scoringHeartring: 0,
        heartringGlow: 0,
        completeReaches: [],
        unlitReaches: seat === 0 ? [0] : [],
        reachGlow: 0,
        subtotal: seat === 0 ? 4 : 2,
        multiplier: 1,
        glow: seat === 0 ? 4 : 2,
        total: seat === 0 ? 4 : 2,
      })),
      toll: [
        { shard: 0, owner: 0, sparksBefore: 1, lost: 1, sparksAfter: 0, dimmed: true },
        { shard: 1, owner: 0, sparksBefore: 1, lost: 1, sparksAfter: 0, dimmed: true },
        { shard: 3, owner: 0, sparksBefore: 3, lost: 1, sparksAfter: 2, dimmed: false },
      ],
    };

    const bd = bellBreakdown(bell.scores[0]!, 0);
    assert.ok(/4 lit/.test(bd) && /1 Dim/.test(bd) && /unlit, no bonus/.test(bd));

    const recap = bellRecap(state.map, bell, 0, DEFAULT_PARAMS, shardsAfter);
    const scoreLine = recap.find((l) => l.text.startsWith('Bell 1:'));
    assert.ok(scoreLine?.text.includes('4 lit shards'), scoreLine?.text);
    const dimLine = recap.find((l) => /Dim and scored nothing/.test(l.text));
    assert.deepEqual(dimLine?.shards?.map((s) => s.id), [2, 6]);
    const unlitLine = recap.find((l) => /Dim shard cost its/.test(l.text));
    assert.deepEqual(unlitLine?.shards?.map((s) => s.id), [2], 'unlit-Reach line must only link Dim shards in that Reach');
    const tollLine = recap.find((l) => /The Toll took/.test(l.text));
    assert.deepEqual(tollLine?.shards?.map((s) => s.id), [0, 1]);

    // buildTollSummary must filter strictly by `me` (ignoring other seats' toll entries).
    const multiSeatBell: BellEvent = {
      ...bell,
      toll: [
        ...bell.toll,
        { shard: 10, owner: 1, sparksBefore: 2, lost: 1, sparksAfter: 1, dimmed: false },
      ],
    };
    const summary = buildTollSummary(state.map, multiSeatBell, 0);
    assert.equal(summary.paid, 3, 'buildTollSummary must ignore seat 1 entries when me=0');
    assert.deepEqual(summary.dimmedShards, [0, 1]);
    assert.ok(/You give 3 sparks to the Toll/.test(summary.caption));

    const zeroSummary = buildTollSummary(state.map, { ...bell, toll: [{ shard: 10, owner: 1, sparksBefore: 2, lost: 1, sparksAfter: 1, dimmed: false }] }, 0);
    assert.equal(zeroSummary.caption, 'None of your shards paid the Toll.');

    // When Toll is off in RuleParams, PlaybackBar must not show the Toll caption (Finding 10).
    const noTollParams = { ...DEFAULT_PARAMS, bellTollAmount: 0 };
    const noTollHtml = await renderComponent('PlaybackBar', {
      session: {
        mode: 'play',
        me: 0,
        viewSeat: 0,
        state: { ...state, params: noTollParams },
        phase: 'bell',
        orders: emptyOrders(),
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
        chips: [],
        bell: { ...bell, toll: [] },
        bellPhase: 'toll',
        bellDone: false,
        rules: noTollParams,
        tideNumber: 2,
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
    assert.equal(noTollHtml.includes('paid the Toll'), false, 'PlaybackBar must hide Toll caption when Toll is off');
  });

  it('renders Recap shard links with exact shard IDs and renders Tailwind note only when catchUp > 0 (Findings 2 & 14)', async () => {
    const recapHtml = await renderComponent('Recap', {
      tide: 3,
      lines: [
        { tone: 'gain', shard: 7, shards: [{ id: 7, label: 'Emberwick Left wing' }], text: 'You took Emberwick Left wing.' },
        {
          tone: 'loss',
          shard: 0,
          shards: [
            { id: 0, label: 'your Haven' },
            { id: 1, label: 'your Left wing' },
          ],
          text: 'The Toll took 2 sparks; your Haven and your Left wing went Dim.',
        },
      ],
      onfocusshard: () => undefined,
    });
    assert.ok(recapHtml.includes('data-recap-shard="7"'), recapHtml);
    assert.ok(recapHtml.includes('data-recap-shard="0"'), recapHtml);
    assert.ok(recapHtml.includes('data-recap-shard="1"'), recapHtml);

    // OrderTray must not render Tailwind note when catchUp === 0, and must never use hover-only title tooltip.
    const src = readFileSync(resolve('src', 'OrderTray.svelte'), 'utf8');
    assert.equal(/title=\{tailwindReason/.test(src), false, 'Tailwind reason must not rely on a hover-only title attribute');

    const state = createMatch(12);
    const trayHtml = await renderComponent('OrderTray', {
      session: {
        mode: 'play',
        me: 0,
        viewSeat: 0,
        state,
        phase: 'plan',
        orders: emptyOrders(),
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
        chips: [],
        bell: null,
        bellPhase: 'sweep',
        bellDone: false,
        rules: state.params,
        tideNumber: 1,
        plan: { income: 4, spent: 0, left: 4, actions: 0, afterKindle: [], leaving: [] },
        adrift: false,
        bellAhead: null,
        income: { base: 4, fromShards: 0, countedShards: 1, fromReaches: 0, fromHeartring: 0, catchUp: 0, total: 4 },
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
    assert.equal(trayHtml.includes('tailwind-note'), false, 'Tailwind note must not render when catchUp === 0');
    assert.equal(trayHtml.includes('Tailwind'), false, 'Tailwind must not appear when catchUp === 0');
  });

  it('caps Toll shard pills when > 4 shards paid the Toll (both non-Dim and Dim branches, round-3 #5)', () => {
    const state = createMatch(12);
    const makeBell = (dimmed: boolean): BellEvent => ({
      type: 'bell',
      step: 'bell',
      tide: 2,
      bell: 1,
      scores: Array.from({ length: 8 }, (_, seat) => ({
        seat,
        shards: seat === 0 ? 5 : 1,
        scoringShards: seat === 0 ? 5 : 1,
        dimShards: 0,
        shardGlow: seat === 0 ? 5 : 1,
        heartring: 0,
        scoringHeartring: 0,
        heartringGlow: 0,
        completeReaches: [],
        unlitReaches: [],
        reachGlow: 0,
        subtotal: seat === 0 ? 5 : 1,
        multiplier: 1,
        glow: seat === 0 ? 5 : 1,
        total: seat === 0 ? 5 : 1,
      })),
      toll: [0, 1, 2, 3, 4].map((shard) => ({
        shard,
        owner: 0,
        sparksBefore: dimmed ? 1 : 3,
        lost: 1,
        sparksAfter: dimmed ? 0 : 2,
        dimmed,
      })),
    });

    const nonDimLines = bellRecap(state.map, makeBell(false), 0, state.params, state.shards);
    const nonDimToll = nonDimLines.find((l) => l.text.startsWith('The Toll took'));
    assert.ok(nonDimToll, 'expected Toll recap line for 5 non-Dim shards');
    assert.equal(nonDimToll.shards, undefined, 'Toll pill cap must omit shard pills when > 4 non-Dim shards paid Toll');

    const dimLines = bellRecap(state.map, makeBell(true), 0, state.params, state.shards);
    const dimToll = dimLines.find((l) => l.text.startsWith('The Toll took'));
    assert.ok(dimToll, 'expected Toll recap line for 5 Dim shards');
    assert.equal(dimToll.shards, undefined, 'Toll pill cap must also omit shard pills when > 4 shards went Dim');
  });
});
