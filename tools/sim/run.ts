// Headless bot-only simulator for Lanternreach.
//
// Usage:
//   node tools/sim/run.ts [--matches 1000] [--seed 1] [--turtle-matches N] [--handicap-matches N]
//                         [--unlit off|glow|glow-and-income] [--div 2] [--reach-income 2] [--base 4]
//   node tools/sim/run.ts --sweep [--matches 500] [--seed 1] [--grid "key=a,b;key2=c,d"]   (factorial sweep over RuleParams)
//   Extra lever flags: --catch-up N --toll-from N --toll-amount N --final N --tides-per-bell N
//   --strong-matches N adds one-strong-among-7 and one-weak-among-7 runs; --ladder runs the symmetric 4v4 ladder
//
// Rule levers default to the rules package's DEFAULT_PARAMS.
import { MIXED_PERSONALITIES, botOrders } from '@chosen8/conquest-bots';
import type { BotKind } from '@chosen8/conquest-bots';
import {
  BELLS,
  DEFAULT_PARAMS,
  SEATS,
  SPARK_CAP,
  TIDES,
  createMatch,
  createRng,
  emptyOrders,
  hashSeed,
  matchTides,
  ranking,
  resolveTide,
} from '@chosen8/conquest-rules';
import type { MatchState, Orders, RuleParams, UnlitRule } from '@chosen8/conquest-rules';

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function argStr(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function argNum(name: string, fallback: number): number {
  const v = Number(argStr(name));
  return Number.isFinite(v) && argStr(name) !== undefined ? v : fallback;
}
const has = (name: string): boolean => process.argv.includes(`--${name}`);

// ---------------------------------------------------------------------------
// Statistics helpers
// ---------------------------------------------------------------------------

/** Average ranks (1 = best) of a score vector, ties share the mean rank. */
function avgRanks(scores: readonly number[]): number[] {
  const idx = scores.map((_, i) => i).sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0));
  const out = new Array<number>(scores.length).fill(0);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1] ?? 0] === scores[idx[i] ?? 0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k] ?? 0] = r;
    i = j + 1;
  }
  return out;
}

/** Pearson correlation of two rank vectors (= Spearman on average ranks). NaN if a vector is constant. */
function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  const ma = a.reduce((x, y) => x + y, 0) / n;
  const mb = b.reduce((x, y) => x + y, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = (a[i] ?? 0) - ma;
    const y = (b[i] ?? 0) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da === 0 || db === 0 ? NaN : num / Math.sqrt(da * db);
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

/** mixed: random expander/balanced/cautious; balanced: all balanced; turtle / handicap: one special seat among 7 mixed. */
type Scenario = 'mixed' | 'balanced' | 'turtle' | 'handicap' | 'strong1' | 'weak1' | 'ladderStrong' | 'ladderWeak';

interface Metrics {
  matches: number;
  wins: number[];
  persWins: Record<string, number>;
  persSeats: Record<string, number>;
  glowByPosition: number[];
  matchesWithAdrift: number;
  guildsAdrift: number;
  guildsReentered: number;
  rule8: number;
  rule8Saves: number;
  leadChanges16: number;
  leaderChanges: number;
  captures: number;
  ownedAt: number[];
  zeroAt: number[];
  fullAt: number[];
  sparksAt: number[];
  stuck: number;
  guildTides: number;
  flowKindled: number;
  flowScatter: number;
  flowCombat: number;
  flowToll: number;
  flowIncome: number;
  flowEndOnMap: number;
  lostIncome: number;
  lostIncomeSamples: number;
  bottomHalf4: number;
  bottomHalf4Up: number;
  last4: number;
  last4Top4: number;
  rho2Sum: number;
  rho2N: number;
  rho4Sum: number;
  rho4N: number;
  specialWins: number;
  specialPlace: number;
  specialGlow: number;
  tidesPerMatch: number;
  kindPlace: Record<string, number>;
  kindSeats: Record<string, number>;
}

function newMetrics(): Metrics {
  return {
    matches: 0,
    wins: new Array<number>(SEATS).fill(0),
    persWins: {},
    persSeats: {},
    glowByPosition: new Array<number>(SEATS).fill(0),
    matchesWithAdrift: 0,
    guildsAdrift: 0,
    guildsReentered: 0,
    rule8: 0,
    rule8Saves: 0,
    leadChanges16: 0,
    leaderChanges: 0,
    captures: 0,
    ownedAt: new Array<number>(BELLS).fill(0),
    zeroAt: new Array<number>(BELLS).fill(0),
    fullAt: new Array<number>(BELLS).fill(0),
    sparksAt: new Array<number>(BELLS).fill(0),
    stuck: 0,
    guildTides: 0,
    flowKindled: 0,
    flowScatter: 0,
    flowCombat: 0,
    flowToll: 0,
    flowIncome: 0,
    flowEndOnMap: 0,
    lostIncome: 0,
    lostIncomeSamples: 0,
    bottomHalf4: 0,
    bottomHalf4Up: 0,
    last4: 0,
    last4Top4: 0,
    rho2Sum: 0,
    rho2N: 0,
    rho4Sum: 0,
    rho4N: 0,
    specialWins: 0,
    specialPlace: 0,
    specialGlow: 0,
    tidesPerMatch: TIDES,
    kindPlace: {},
    kindSeats: {},
  };
}

function lineup(scenario: Scenario, seed: number, m: number): { ps: BotKind[]; special: number | null } {
  const rng = createRng(hashSeed(seed, m, 7));
  const ps: BotKind[] = [];
  for (let s = 0; s < SEATS; s++) {
    ps.push(scenario === 'balanced' ? 'balanced' : (MIXED_PERSONALITIES[rng.int(MIXED_PERSONALITIES.length)] ?? 'balanced'));
  }
  if (scenario === 'ladderStrong' || scenario === 'ladderWeak') {
    // Four of one kind against four standard bots, alternating seats (parity flips every match).
    for (let s = 0; s < SEATS; s++) {
      if (s % 2 === m % 2) ps[s] = scenario === 'ladderStrong' ? 'strong' : 'weak';
    }
    return { ps, special: null };
  }
  if (scenario === 'turtle' || scenario === 'handicap' || scenario === 'strong1' || scenario === 'weak1') {
    const special = m % SEATS;
    ps[special] = scenario === 'turtle' ? 'turtle' : scenario === 'strong1' ? 'strong' : scenario === 'weak1' ? 'weak' : 'balanced';
    return { ps, special };
  }
  return { ps, special: null };
}

/** Label of a bot kind for per-kind statistics. */
function kindLabel(k: BotKind): string {
  return k === 'strong' || k === 'weak' || k === 'turtle' ? k : 'standard';
}

function playOne(mt: Metrics, params: RuleParams, scenario: Scenario, seed: number, m: number): void {
  const salt = { mixed: 0, balanced: 0xba1, turtle: 0x7a7, handicap: 0x4a4, strong1: 0x571, weak1: 0x3e1, ladderStrong: 0x1a5, ladderWeak: 0x1a3 }[scenario];
  const { ps, special } = lineup(scenario, seed + salt, m);
  let state: MatchState = createMatch(hashSeed(seed, m, salt), params);
  const wentAdrift = new Set<number>();
  const reentered = new Set<number>();
  const standings: number[][] = [];
  let bell7Leaders: number[] = [];
  let leader = -1;

  while (state.tide < matchTides(params)) {
    const orders: Orders[] = botOrders(state, ps);
    if (scenario === 'handicap' && special !== null && state.tide < 2) orders[special] = emptyOrders();
    const { state: next, events } = resolveTide(state, orders);
    const tide = next.tide;
    for (const e of events) {
      if (e.type === 'tideStart') {
        for (let s = 0; s < SEATS; s++) {
          const o = orders[s];
          const inc = e.income[s] ?? 0;
          let spent = 0;
          let kindled = 0;
          if (o?.rekindle) spent = kindled = inc;
          else if (o) {
            kindled = o.kindles.reduce((n, k) => n + k.count, 0);
            spent = kindled + o.braces.length * params.braceCost;
          }
          mt.flowIncome += inc;
          mt.flowKindled += kindled;
          if (!e.adrift[s]) {
            mt.guildTides++;
            if (o && !o.rekindle && o.drifts.length === 0 && spent < inc) mt.stuck++;
          }
          if (tide >= 13) {
            mt.lostIncome += inc - spent;
            mt.lostIncomeSamples++;
          }
        }
      } else if (e.type === 'scatter') {
        mt.flowScatter += e.lost;
      } else if (e.type === 'clash') {
        mt.flowCombat += e.a.sent + e.b.sent - e.a.survivors - e.b.survivors;
      } else if (e.type === 'battle') {
        mt.flowCombat += e.forces.reduce((n, f) => n + f.sparks, 0) - e.sparksAfter;
        if (e.captured) mt.captures++;
        if (e.tie) {
          mt.rule8++;
          const attackers = e.forces.filter((f) => f.role === 'attacker').length;
          if (!e.ownerTied && e.sparksBefore <= 2 && attackers >= 2) mt.rule8Saves++;
        }
      } else if (e.type === 'adrift') wentAdrift.add(e.seat);
      else if (e.type === 'reenter') reentered.add(e.seat);
      else if (e.type === 'bell') {
        const totals = e.scores.map((sc) => sc.total);
        standings.push(totals);
        const top = Math.max(...totals);
        const tied = totals.map((g, s) => (g === top ? s : -1)).filter((s) => s >= 0);
        if (e.bell === BELLS - 1) bell7Leaders = tied;
        const newLeader = tied.includes(leader) ? leader : (tied[0] ?? -1);
        if (leader >= 0 && newLeader !== leader) mt.leaderChanges++;
        leader = newLeader;
        // Spark distribution when the Bell scores (before any toll).
        const pre = next.shards.map((sh) => sh.sparks);
        for (const t of e.toll) {
          pre[t.shard] = t.sparksBefore;
          mt.flowToll += t.lost;
        }
        const b = e.bell - 1;
        next.shards.forEach((sh, i) => {
          if (sh.owner === null) return;
          const sp = pre[i] ?? 0;
          mt.ownedAt[b] = (mt.ownedAt[b] ?? 0) + 1;
          mt.sparksAt[b] = (mt.sparksAt[b] ?? 0) + sp;
          if (sp === 0) mt.zeroAt[b] = (mt.zeroAt[b] ?? 0) + 1;
          if (sp === SPARK_CAP) mt.fullAt[b] = (mt.fullAt[b] ?? 0) + 1;
        });
      }
    }
    state = next;
  }

  mt.matches++;
  mt.tidesPerMatch = matchTides(params);
  for (const sh of state.shards) if (sh.owner !== null) mt.flowEndOnMap += sh.sparks;
  const rank = ranking(state);
  const winners = rank.filter((r) => r.place === 1);
  for (const w of winners) {
    mt.wins[w.seat] = (mt.wins[w.seat] ?? 0) + 1 / winners.length;
    const pk = ps[w.seat] ?? '?';
    const p = typeof pk === 'string' ? pk : pk.name;
    mt.persWins[p] = (mt.persWins[p] ?? 0) + 1 / winners.length;
  }
  for (const p of ps) mt.persSeats[typeof p === 'string' ? p : p.name] = (mt.persSeats[typeof p === 'string' ? p : p.name] ?? 0) + 1;
  for (const r of rank) {
    const k = kindLabel(ps[r.seat] ?? 'balanced');
    mt.kindPlace[k] = (mt.kindPlace[k] ?? 0) + r.place;
    mt.kindSeats[k] = (mt.kindSeats[k] ?? 0) + 1;
  }
  rank.forEach((r, i) => (mt.glowByPosition[i] = (mt.glowByPosition[i] ?? 0) + r.glow));
  if (wentAdrift.size > 0) mt.matchesWithAdrift++;
  mt.guildsAdrift += wentAdrift.size;
  for (const s of wentAdrift) if (reentered.has(s)) mt.guildsReentered++;
  if (!winners.some((w) => bell7Leaders.includes(w.seat))) mt.leadChanges16++;

  // Final standing as average ranks over full ties of the official ranking.
  const finalRank = new Array<number>(SEATS).fill(0);
  for (const r of rank) {
    const group = rank.filter((x) => x.place === r.place).length;
    finalRank[r.seat] = r.place + (group - 1) / 2;
  }
  const r2 = avgRanks(standings[1] ?? []);
  const r4 = avgRanks(standings[3] ?? []);
  const rho2 = pearson(r2, finalRank);
  const rho4 = pearson(r4, finalRank);
  if (!Number.isNaN(rho2)) {
    mt.rho2Sum += rho2;
    mt.rho2N++;
  }
  if (!Number.isNaN(rho4)) {
    mt.rho4Sum += rho4;
    mt.rho4N++;
  }
  const worst4 = Math.max(...r4);
  for (let s = 0; s < SEATS; s++) {
    const r = r4[s] ?? 0;
    const f = finalRank[s] ?? 0;
    if (r > 4.5) {
      mt.bottomHalf4++;
      if (f <= 4.5) mt.bottomHalf4Up++;
    }
    if (r === worst4) {
      mt.last4++;
      if ((rank.find((x) => x.seat === s)?.place ?? 9) <= 4) mt.last4Top4++;
    }
  }
  if (special !== null) {
    const row = rank.find((r) => r.seat === special);
    if (row?.place === 1) mt.specialWins += 1 / winners.length;
    mt.specialPlace += row?.place ?? 0;
    mt.specialGlow += row?.glow ?? 0;
  }
}

function runScenario(params: RuleParams, scenario: Scenario, matches: number, seed: number): Metrics {
  const mt = newMetrics();
  for (let m = 0; m < matches; m++) playOne(mt, params, scenario, seed, m);
  return mt;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const pct = (x: number, n: number): string => (n === 0 ? '  n/a' : `${((100 * x) / n).toFixed(1).padStart(5)}%`);
const f2 = (x: number): string => x.toFixed(2);

function summary(mt: Metrics): Record<string, number> {
  const n = mt.matches;
  const seatRates = mt.wins.map((w) => (100 * w) / n);
  return {
    seatMin: Math.min(...seatRates),
    seatMax: Math.max(...seatRates),
    captures: mt.captures / (n * mt.tidesPerMatch),
    ratio: (mt.glowByPosition[0] ?? 0) / Math.max(1, mt.glowByPosition[SEATS - 1] ?? 0),
    rho2: mt.rho2Sum / Math.max(1, mt.rho2N),
    rho4: mt.rho4Sum / Math.max(1, mt.rho4N),
    zero4: (100 * (mt.zeroAt[3] ?? 0)) / Math.max(1, mt.ownedAt[3] ?? 0),
    full4: (100 * (mt.fullAt[3] ?? 0)) / Math.max(1, mt.ownedAt[3] ?? 0),
    zero8: (100 * (mt.zeroAt[7] ?? 0)) / Math.max(1, mt.ownedAt[7] ?? 0),
    full8: (100 * (mt.fullAt[7] ?? 0)) / Math.max(1, mt.ownedAt[7] ?? 0),
    zeroMax: Math.max(...mt.zeroAt.map((z, i) => (100 * z) / Math.max(1, mt.ownedAt[i] ?? 0))),
    avg4: (mt.sparksAt[3] ?? 0) / Math.max(1, mt.ownedAt[3] ?? 0),
    avg8: (mt.sparksAt[7] ?? 0) / Math.max(1, mt.ownedAt[7] ?? 0),
    stuck: (100 * mt.stuck) / Math.max(1, mt.guildTides),
    lost: mt.lostIncome / Math.max(1, mt.lostIncomeSamples),
    comeback: (100 * mt.bottomHalf4Up) / Math.max(1, mt.bottomHalf4),
    lastTop4: (100 * mt.last4Top4) / Math.max(1, mt.last4),
    leaderChanges: mt.leaderChanges / n,
    first: (mt.glowByPosition[0] ?? 0) / n,
    last: (mt.glowByPosition[SEATS - 1] ?? 0) / n,
  };
}

function printFull(label: string, mt: Metrics): string[] {
  const n = mt.matches;
  const s = summary(mt);
  return [
    `[${label}] ${n} matches`,
    `  Win rate per seat      ${mt.wins.map((w, i) => `S${i} ${pct(w, n)}`).join(' ')}`,
    `  Win rate per bot       ${Object.keys(mt.persSeats).sort().map((p) => `${p} ${pct(mt.persWins[p] ?? 0, mt.persSeats[p] ?? 0)}`).join('  ')} (per seat played)`,
    `  Avg final Glow by place ${mt.glowByPosition.map((g, i) => `${i + 1}:${(g / n).toFixed(1)}`).join(' ')}   1st:8th ${f2(s['ratio'] ?? 0)}`,
    `  Adrift: matches ${pct(mt.matchesWithAdrift, n)}, re-entered ${pct(mt.guildsReentered, mt.guildsAdrift)} of ${mt.guildsAdrift} guilds`,
    `  Rule 8 per match ${f2(mt.rule8 / n)}; saved <=2-spark shard from 2+ attackers ${(mt.rule8Saves / n).toFixed(3)} per match`,
    `  Lead change in Tide 16 ${pct(mt.leadChanges16, n)}; leader changes across Bells ${f2(s['leaderChanges'] ?? 0)} per match`,
    `  Shards changing owner ${f2(s['captures'] ?? 0)} per Tide`,
    `  Owned shards at 0 / at 8 when the Bell scores: Bell 4 ${f2(s['zero4'] ?? 0)}% / ${f2(s['full4'] ?? 0)}%   Bell 8 ${f2(s['zero8'] ?? 0)}% / ${f2(s['full8'] ?? 0)}%   (max at 0 over Bells ${f2(s['zeroMax'] ?? 0)}%)`,
    `  Avg sparks per owned shard at Bells 1-8: ${mt.sparksAt.map((x, i) => (x / Math.max(1, mt.ownedAt[i] ?? 0)).toFixed(2)).join(' ')}`,
    `  Guild-Tides with no useful move (no drift and income left unspent): ${f2(s['stuck'] ?? 0)}%`,
    `  Spark flow per match: income ${(mt.flowIncome / n).toFixed(0)}, kindled ${(mt.flowKindled / n).toFixed(0)}, lost in combat ${(mt.flowCombat / n).toFixed(0)}, Scatter ${(mt.flowScatter / n).toFixed(0)}, toll ${(mt.flowToll / n).toFixed(0)}, on map at end ${(mt.flowEndOnMap / n).toFixed(0)}`,
    `  Income unspent (cap) per guild per Tide, Tides 13-16: ${f2(s['lost'] ?? 0)}`,
    `  Comeback: bottom half at Bell 4 -> top half ${f2(s['comeback'] ?? 0)}%; last at Bell 4 -> top four ${f2(s['lastTop4'] ?? 0)}%`,
    `  Spearman vs final: Bell 2 ${f2(s['rho2'] ?? 0)}  Bell 4 ${f2(s['rho4'] ?? 0)}`,
  ];
}

function paramsFromArgs(base: RuleParams): RuleParams {
  const unlit = argStr('unlit');
  return {
    ...base,
    ...(unlit === 'off' || unlit === 'glow' || unlit === 'glow-and-income' ? { unlit: unlit as UnlitRule } : {}),
    incomeDivisor: argNum('div', base.incomeDivisor),
    reachIncomeBonus: argNum('reach-income', base.reachIncomeBonus),
    baseIncome: argNum('base', base.baseIncome),
    catchUpIncome: argNum('catch-up', base.catchUpIncome),
    bellTollFrom: argNum('toll-from', base.bellTollFrom),
    bellTollAmount: argNum('toll-amount', base.bellTollAmount),
    finalBellMultiplier: argNum('final', base.finalBellMultiplier),
    ...(argStr('tides-per-bell') !== undefined ? { tidesPerBell: argNum('tides-per-bell', 2) } : {}),
  };
}

const seed = Math.floor(argNum('seed', 1));
const t0 = performance.now();

if (has('ladder')) {
  const matches = Math.max(2, Math.floor(argNum('matches', 200)));
  const params = paramsFromArgs(DEFAULT_PARAMS);
  const fmt = (mt: Metrics): string =>
    Object.keys(mt.kindSeats)
      .sort()
      .map((k) => `${k} avg place ${((mt.kindPlace[k] ?? 0) / (mt.kindSeats[k] ?? 1)).toFixed(2)}`)
      .join(', ');
  const ls = runScenario(params, 'ladderStrong', matches, seed);
  console.log(`[4 strong vs 4 standard, alternating seats] ${matches} matches: ${fmt(ls)}`);
  const lw = runScenario(params, 'ladderWeak', matches, seed);
  console.log(`[4 standard vs 4 weak, alternating seats] ${matches} matches: ${fmt(lw)}`);
  for (const sc of ['strong1', 'weak1'] as const) {
    const mt = runScenario(params, sc, matches, seed);
    console.log(
      `[one ${sc === 'strong1' ? 'strong' : 'weak'} among 7 standard] ${matches} matches: win ${pct(mt.specialWins, matches)}, avg place ${(mt.specialPlace / matches).toFixed(2)}`,
    );
  }
  console.log(`(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
} else if (has('sweep')) {
  // Grid over any numeric or string RuleParams keys, e.g.
  //   --grid "bellTollFrom=0,1,2,6;baseIncome=4,3;catchUpIncome=2,1,0"
  const matches = Math.max(1, Math.floor(argNum('matches', 500)));
  const side = Math.max(1, Math.floor(matches / 2));
  const grid = (argStr('grid') ?? 'unlit=off,glow;incomeDivisor=2,3;reachIncomeBonus=2,1,0;baseIncome=4,5')
    .split(';')
    .filter((x) => x.includes('='))
    .map((x) => {
      const [key, vals] = x.split('=') as [string, string];
      return { key, values: vals.split(',').map((v) => (Number.isFinite(Number(v)) ? Number(v) : v)) };
    });
  const combos: Array<Record<string, number | string>> = [{}];
  for (const g of grid) {
    const next: Array<Record<string, number | string>> = [];
    for (const c of combos) for (const v of g.values) next.push({ ...c, [g.key]: v });
    combos.splice(0, combos.length, ...next);
  }
  const strongN = Math.max(0, Math.floor(argNum('strong-matches', 0)));
  const cols =
    'seatMin seatMax turtle% handiPl capt/T 1st:8th rho2 rho4 lead16% comeback full8 stuck%' + (strongN > 0 ? ' strongWin% strongPl weakPl' : '');
  console.log(`sweep: ${matches} mixed + ${side} turtle + ${side} handicap${strongN > 0 ? ` + ${strongN} strong-1 + ${strongN} weak-1` : ''} matches per config, seed ${seed}`);
  console.log(`${grid.map((g) => g.key).join(' ')} | ${cols}`);
  for (const c of combos) {
    const params = { ...paramsFromArgs(DEFAULT_PARAMS), ...c } as RuleParams;
    const mixedM = runScenario(params, 'mixed', matches, seed);
    const mixed = summary(mixedM);
    const turtle = runScenario(params, 'turtle', side, seed);
    const handi = runScenario(params, 'handicap', side, seed);
    const v = (k: string, d = 2): string => (mixed[k] ?? 0).toFixed(d);
    const cells = [
      v('seatMin', 1), v('seatMax', 1), ((100 * turtle.specialWins) / side).toFixed(1), (handi.specialPlace / side).toFixed(2),
      v('captures'), v('ratio'), v('rho2'), v('rho4'), ((100 * mixedM.leadChanges16) / matches).toFixed(1), v('comeback', 1), v('full8', 1), v('stuck', 1),
    ];
    if (strongN > 0) {
      const st = runScenario(params, 'strong1', strongN, seed);
      const wk = runScenario(params, 'weak1', strongN, seed);
      cells.push(((100 * st.specialWins) / strongN).toFixed(1), (st.specialPlace / strongN).toFixed(2), (wk.specialPlace / strongN).toFixed(2));
    }
    console.log(`${grid.map((g) => String(c[g.key])).join(' ')} | ${cells.join(' ')}`);
  }
  console.log(`(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
} else {
  const matches = Math.max(1, Math.floor(argNum('matches', 1000)));
  const turtleMatches = Math.max(0, Math.floor(argNum('turtle-matches', matches)));
  const handicapMatches = Math.max(0, Math.floor(argNum('handicap-matches', Math.floor(matches / 2))));
  const balancedMatches = Math.max(0, Math.floor(argNum('balanced-matches', Math.floor(matches / 2))));
  const params = paramsFromArgs(DEFAULT_PARAMS);
  const lines: string[] = [];
  lines.push(
    `Lanternreach sim, seed ${seed}, params: unlit=${params.unlit} income=${params.baseIncome}+floor(shards/${params.incomeDivisor})+${params.reachIncomeBonus}/Reach+${params.heartringIncomeBonus}/Heartring tailwind=${params.catchUpIncome} toll>=${params.bellTollFrom} final=x${params.finalBellMultiplier} tidesPerBell=${params.tidesPerBell ?? 2}`,
  );
  lines.push(...printFull('mixed bots', runScenario(params, 'mixed', matches, seed)));
  if (balancedMatches > 0) lines.push(...printFull('eight balanced bots', runScenario(params, 'balanced', balancedMatches, seed)));
  if (turtleMatches > 0) {
    const t = runScenario(params, 'turtle', turtleMatches, seed);
    lines.push(
      `[turtle among 7 mixed] ${turtleMatches} matches: win ${pct(t.specialWins, turtleMatches)} (fair share 12.5%), avg place ${(t.specialPlace / turtleMatches).toFixed(2)}, avg Glow ${(t.specialGlow / turtleMatches).toFixed(1)}`,
    );
  }
  if (handicapMatches > 0) {
    const h = runScenario(params, 'handicap', handicapMatches, seed);
    lines.push(
      `[handicap: balanced bot passing Tides 1-2, among 7 mixed] ${handicapMatches} matches: avg place ${(h.specialPlace / handicapMatches).toFixed(2)}, win ${pct(h.specialWins, handicapMatches)}, avg Glow ${(h.specialGlow / handicapMatches).toFixed(1)}`,
    );
  }
  const strongMatches = Math.max(0, Math.floor(argNum('strong-matches', 0)));
  if (strongMatches > 0) {
    for (const sc of ['strong1', 'weak1'] as const) {
      const mt = runScenario(params, sc, strongMatches, seed);
      lines.push(`[one ${sc === 'strong1' ? 'strong' : 'weak'} bot among 7 standard] ${strongMatches} matches: win ${pct(mt.specialWins, strongMatches)}, avg place ${(mt.specialPlace / strongMatches).toFixed(2)}`);
    }
  }
  lines.push(`(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  console.log(lines.join('\n'));
}
