import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { BELLS, DEFAULT_PARAMS, MAX_DRIFT_AND_BRACE, SPARK_CAP, createMatch, emptyOrders, incomeBreakdownOf, isAdrift, matchTides } from '@chosen8/conquest-rules';
import type { BellEvent, BellScore, MatchState, RuleParams } from '@chosen8/conquest-rules';
import { bellRecap, battleSentence } from '../src/describe.ts';
import { setBrace, summarise } from '../src/planner.ts';
import type { ConquestSession } from '../src/types.ts';
import { SRC_DIR, attrValues, cleanup, renderComponent, visibleText } from './render.ts';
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
    // Found from this file's own location, so the search covers src/ from any working directory.
    const srcDir = SRC_DIR;
    assert.ok(readdirSync(srcDir, { withFileTypes: true }).some((e) => e.name === 'rulesText.ts'), `${srcDir} is not the package's src folder`);
    const files = readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    const forbidden = [/above the cap of \d+/, /\b16 Tides\b/, /\b24 Tides\b/, /Costs 1 income/, /adds 1 income/, /Rekindle your \d/, /\bBRACE_COST\b/, /\bBASE_INCOME\b/, /\bTIDES\b/];
    for (const file of files) {
      const text = readFileSync(join(srcDir, file), 'utf8');
      for (const re of forbidden) {
        assert.equal(re.test(text), false, `${file} contains hardcoded rule text matching ${re}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Render tests: the panels drawn with parameters that differ from the defaults in every number
// they show. A rule number written into a component as fixed text shows up here in two ways: the
// sentence with the match's own number is missing, and a number appears that the match's
// parameters do not explain.
// ---------------------------------------------------------------------------------------------

/** No value equals its default, a rules constant (8, 4, 5) or the fixed 1 and 0 of the rules text. */
const CUSTOM: RuleParams = {
  ...DEFAULT_PARAMS,
  baseIncome: 6,
  incomeDivisor: 7,
  reachIncomeBonus: 2,
  heartringIncomeBonus: 3,
  catchUpIncome: 2,
  braceCost: 3,
  shardGlow: 2,
  heartringGlowBonus: 9,
  reachGlowBonus: 11,
  bellTollFrom: 2,
  bellTollAmount: 2,
  tidesPerBell: 3,
  bellWeights: [1, 1, 1, 2, 1, 1, 1, 3],
};

/** Numbers the custom match explains: its parameters, its length, and the rules' constants. */
const EXPLAINED = new Set<number>([
  CUSTOM.baseIncome,
  CUSTOM.incomeDivisor,
  CUSTOM.reachIncomeBonus,
  CUSTOM.heartringIncomeBonus,
  CUSTOM.catchUpIncome,
  CUSTOM.braceCost,
  CUSTOM.shardGlow,
  CUSTOM.heartringGlowBonus,
  CUSTOM.reachGlowBonus,
  CUSTOM.bellTollFrom,
  CUSTOM.bellTollAmount,
  matchTides(CUSTOM),
  SPARK_CAP,
  MAX_DRIFT_AND_BRACE,
  BELLS,
]);

/** Numbers in `text` that the custom match does not explain, after taking out the listed fixed wordings. */
function unexplainedNumbers(text: string, fixed: readonly RegExp[]): string[] {
  let rest = text;
  for (const re of fixed) rest = rest.replace(re, ' ');
  return (rest.match(/\d+/g) ?? []).filter((n) => !EXPLAINED.has(Number(n)));
}

const noop = (): void => {};

function stubSession(state: MatchState, over: Partial<ConquestSession> = {}): ConquestSession {
  const orders = over.orders ?? emptyOrders();
  return {
    mode: 'play',
    me: 0,
    viewSeat: 0,
    state,
    phase: 'plan',
    orders,
    selected: null,
    focusDrift: null,
    notice: null,
    speed: 1,
    paused: false,
    held: false,
    reduced: false,
    canStep: false,
    steps: [],
    stepIndex: 0,
    step: null,
    chips: [],
    bell: null,
    bellPhase: 'sweep',
    bellDone: false,
    rules: state.params,
    tideNumber: state.tide + 1,
    plan: summarise(state, 0, orders),
    adrift: isAdrift(state, 0),
    bellAhead: null,
    income: incomeBreakdownOf(state, 0),
    bellForecast: [],
    deselect: noop,
    kindle: noop,
    canKindle: () => true,
    toggleBrace: noop,
    driftBy: noop,
    canDrift: () => true,
    removeDrift: noop,
    removeKindle: noop,
    removeBrace: noop,
    clearOrders: noop,
    suggest: noop,
    lockIn: noop,
    setSpeed: noop,
    togglePause: noop,
    nextStep: noop,
    skip: noop,
    continueAfterBell: noop,
    ...over,
  };
}

/** A custom match after its first Bell in which seat 0 trails, so the Tailwind applies to it. */
function trailingState(): MatchState {
  const base = createMatch(31, CUSTOM);
  return { ...base, tide: 3, glow: [0, 9, 9, 9, 9, 9, 9, 9], bells: [{} as MatchState['bells'][number]] };
}

function adriftState(): MatchState {
  const base = createMatch(31, CUSTOM);
  return { ...base, shards: base.shards.map((sh) => (sh.owner === 0 ? { owner: 1, sparks: sh.sparks } : sh)) };
}

function bellEvent(bell: number): BellEvent {
  const score = { seat: 0, glow: 22, total: 22, subtotal: 11, multiplier: 2, scoringShards: 3, dimShards: 0, unlitReaches: [] } as unknown as BellScore;
  return { type: 'bell', step: 'bell', bell, tide: bell * 3, scores: [score], toll: [{ shard: 0, owner: 0, sparksBefore: 5, lost: CUSTOM.bellTollAmount, dimmed: false }] } as BellEvent;
}

describe('the panels show the match\'s own rule numbers (T086, render test with non-default params)', () => {
  after(cleanup);

  it('How to play: every rule sentence follows the params', async () => {
    const text = visibleText(await renderComponent('HelpDialog', { open: true, params: CUSTOM, onclose: noop }));
    for (const want of [
      'Each Tide: 6 + 1 per 7 shards you hold + 2 per complete Reach + 3 per Heartring shard.',
      'gets +2 more, the Tailwind.',
      'Costs 3 income.',
      'A Bell rings after every third Tide:',
      '2 Glow per lit shard (1 spark or more), +9 per lit Heartring shard, +11 per Reach whose five shards are all lit.',
      'Bell 4 counts double, Bell 8 counts triple.',
      'Most Glow after 24 Tides wins.',
      'every lit shard you hold holding 2 or more gives 2 sparks to the Bell',
      `(at most ${SPARK_CAP} on a shard)`,
      `At most ${MAX_DRIFT_AND_BRACE} Drift and Brace orders per Tide.`,
    ]) {
      assert.ok(text.includes(want), `missing "${want}" in: ${text}`);
    }
    // Fixed wordings of the rules that are not tuning numbers: income counts 1 per so many shards,
    // Footing and the Brace bonus are +1, and a lit shard is one with 1 spark or more.
    const fixed = [/\+ 1 per \d+ shards/, /Defenders get \+1\./, /an extra \+1 and half/, /\(1 spark or more\)/, /\(0 sparks\)/, /left at 0 goes Dim/];
    assert.deepEqual(unexplainedNumbers(text, fixed), [], text);
  });

  it('How to play: the default match reads differently, so the text is not fixed', async () => {
    const text = visibleText(await renderComponent('HelpDialog', { open: true, params: DEFAULT_PARAMS, onclose: noop }));
    assert.ok(text.includes('Each Tide: 4 + 1 per 3 shards you hold'), text);
    assert.ok(text.includes('Costs 1 income.'), text);
    assert.equal(text.includes('Tailwind'), false, 'the base game has no Tailwind');
    assert.ok(text.includes('Most Glow after 16 Tides wins.'), text);
  });

  it('Order tray: income, Brace cost, Tailwind and the weight of the Bell ahead follow the params', async () => {
    const state = trailingState();
    const orders = setBrace(emptyOrders(), state.map.shards.find((d) => d.kind === 'haven' && d.reach === 0)?.id ?? 0, true);
    const inc = incomeBreakdownOf(state, 0);
    assert.equal(inc.catchUp, CUSTOM.catchUpIncome, 'the fixture must trail, or the Tailwind is not drawn');
    const html = await renderComponent('OrderTray', { session: stubSession(state, { orders, plan: summarise(state, 0, orders), bellAhead: 4 }) });
    const text = visibleText(html);
    // Income 6 + 0 shards + Tailwind 2 = 8; one Brace costs 3, so 5 are left.
    assert.equal(inc.total, 8);
    assert.ok(text.includes('5 /8'), text);
    assert.ok(attrValues(html, 'aria-label').includes('5 of 8 sparks of income left'), html);
    assert.ok(text.includes('6 base'), text);
    assert.ok(text.includes('+2 Tailwind'), text);
    assert.ok(attrValues(html, 'title').includes('Your Glow is in the bottom half of the table, so the Tailwind adds 2 income.'), html);
    assert.ok(text.includes('Bell IV rings at the end of this Tide and counts ×2.'), text);
    assert.ok(text.includes('score, then go Dim in the toll'), text);
    // Taken out before the search: the forecast counts, the two meters (5 of 8 left, 1 of 4 orders) and
    // "+0 for 1 shard" (the fixture holds one shard, fewer than one income step).
    assert.deepEqual(unexplainedNumbers(text, [/\+0 for 1 shard\b/, /\b0 (score|Dim)/g, /5 \/8/, /1 \/4/]), [], text);
    for (const t of [...attrValues(html, 'title'), ...attrValues(html, 'aria-label')]) assert.deepEqual(unexplainedNumbers(t, [/^5 of 8 sparks/, /^1 of 4 /]), [], t);
  });

  it('Order tray: an Adrift guild is told the Rekindle size of this match', async () => {
    const state = adriftState();
    assert.equal(isAdrift(state, 0), true);
    const text = visibleText(await renderComponent('OrderTray', { session: stubSession(state) }));
    assert.ok(text.includes('Tap a highlighted shard to Rekindle your 6 sparks there.'), text);
    const base = createMatch(31);
    const lost = { ...base, shards: base.shards.map((sh) => (sh.owner === 0 ? { owner: 1, sparks: sh.sparks } : sh)) };
    const defaults = visibleText(await renderComponent('OrderTray', { session: stubSession(lost) }));
    assert.ok(defaults.includes(`Rekindle your ${DEFAULT_PARAMS.baseIncome} sparks there.`), defaults);
  });

  it('Playback bar: the Bell caption gives this match\'s scoring, weight and toll', async () => {
    const state = createMatch(31, CUSTOM);
    const count = visibleText(await renderComponent('PlaybackBar', { session: stubSession(state, { phase: 'bell', bell: bellEvent(8), bellPhase: 'count' }) }));
    assert.ok(count.includes('This Bell counts ×3.'), count);
    assert.ok(count.includes('2 Glow per lit shard (1 spark or more), +9 per lit Heartring shard, +11 per Reach whose five shards are all lit.'), count);
    assert.ok(count.includes('Then the match ends.'), count);
    assert.deepEqual(unexplainedNumbers(count, [/\(1 spark or more\)/, /\(0 sparks\)/, /1×/, /2×/]), [], count);

    const plain = visibleText(await renderComponent('PlaybackBar', { session: stubSession(state, { phase: 'bell', bell: bellEvent(2), bellPhase: 'count' }) }));
    assert.equal(/This Bell counts/.test(plain), false, plain);

    const toll = visibleText(await renderComponent('PlaybackBar', { session: stubSession(state, { phase: 'bell', bell: bellEvent(2), bellPhase: 'toll' }) }));
    assert.ok(toll.includes('The toll. After a Bell scores, every lit shard you hold holding 2 or more gives 2 sparks to the Bell; a shard left at 0 goes Dim.'), toll);
    assert.ok(toll.includes('You give 2 sparks.'), toll);
    assert.deepEqual(unexplainedNumbers(toll, [/left at 0 goes Dim/, /1×/, /2×/]), [], toll);
  });

  it('a Brace is charged at this match\'s cost', () => {
    const state = createMatch(31, CUSTOM);
    const haven = state.map.shards.find((d) => d.kind === 'haven' && d.reach === 0)?.id ?? 0;
    const sum = summarise(state, 0, setBrace(emptyOrders(), haven, true));
    assert.equal(sum.spent, CUSTOM.braceCost);
    assert.equal(sum.left, sum.income - CUSTOM.braceCost);
  });

  it('battle and Bell sentences take their numbers from the events', () => {
    const state = createMatch(31, CUSTOM);
    const recap = bellRecap(state.map, bellEvent(8), 0, CUSTOM).map((l) => l.text).join(' ');
    assert.ok(recap.includes('you scored 11 Glow from 3 lit shards, counted ×2: 22.'), recap);
    const sentence = battleSentence(
      state.map,
      {
        type: 'battle', step: 'battle', shard: 0, ownerBefore: 0, ownerAfter: 0, sparksBefore: 2, sparksAfter: 2, braced: false, captured: false, tie: false,
        ownerTied: false, winner: 0, runnerUpStrength: 3, defenderCapped: false,
        forces: [
          { seat: 0, role: 'defender', sparks: 2, footing: 2, braceBonus: 0, strength: 4, result: 'won' },
          { seat: 1, role: 'attacker', sparks: 3, footing: 0, braceBonus: 0, strength: 3, result: 'lost' },
        ],
      },
      0,
    );
    assert.ok(sentence.includes('you 4 (2 sparks +2 Footing)'), sentence);
  });
});
