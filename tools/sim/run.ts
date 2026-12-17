// Headless bot-only simulator for Lanternreach.
//
// Usage:
//   node tools/sim/run.ts [--matches 1000] [--seed 1] [--turtle-matches N] [--handicap-matches N] [--balanced-matches N]
//                         [--unlit off|glow|glow-and-income] [--div 2] [--reach-income 2] [--base 4]
//   node tools/sim/run.ts --sweep [--matches 500] [--seed 1] [--grid "key=a,b;key2=c,d"]   (factorial sweep over RuleParams)
//   Extra lever flags: --catch-up N --toll-from N --toll-amount N --final N --tides-per-bell N
//   --strong-matches N adds one-strong-among-7 and one-weak-among-7 runs; --ladder runs the symmetric 4v4 ladder
//   --skill-matches N adds the mixed-skill field (2 strong, 4 standard, 2 weak) as its own report section
//   --hunt-matches N adds the forced-Adrift scenarios (one standard guild hunted by its 2, then 4, nearest guilds)
//
// Every run is also written as a report file, tools/sim/conquest/reports/<name>.md, with the seed,
// the match counts, the rule parameters and the rules draft. --report <name> names it (default: built
// from the draft, mode, seed, match count and changed parameters); --no-report skips the file.
// The file holds no clock time, so the same command writes the same bytes.
//
// Rule levers default to the rules package's DEFAULT_PARAMS.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MIXED_PERSONALITIES, PERSONALITIES, botOrders, hunterOf } from '@chosen8/conquest-bots';
import type { BotKind } from '@chosen8/conquest-bots';
import {
  BELLS,
  DEFAULT_PARAMS,
  MAX_DRIFT_AND_BRACE,
  SEATS,
  SPARK_CAP,
  TIDES,
  bellAfterTide,
  createMatch,
  createRng,
  emptyOrders,
  hashSeed,
  isAdrift,
  isBehind,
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

/**
 * mixed: random expander/balanced/cautious; balanced: all balanced; turtle / handicap / strong1 / weak1:
 * one special seat among 7 mixed; hunt2 / hunt4: one mixed guild (the special seat) with one / two hunters on each side;
 * skillMix: 2 strong, 4 standard and 2 weak bots.
 */
type Scenario = 'mixed' | 'balanced' | 'turtle' | 'handicap' | 'strong1' | 'weak1' | 'ladderStrong' | 'ladderWeak' | 'hunt2' | 'hunt4' | 'skillMix';

/** Quarters of a match used by the order-limit measure (Tides 1-4, 5-8, 9-12, 13-16 in the base game). */
const QUARTERS = 4;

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
  /** Sum of final places per bot name (with persSeats: average place). */
  persPlace: Record<string, number>;
  /** Matches in which at least two guilds share a place / share 1st place. */
  sharedAny: number;
  sharedFirst: number;
  /** Owned shards at 0 sparks right after each Bell's toll (the position the next Tide is planned from). */
  dimAfterToll: number[];
  /**
   * Raids on the toll's Dim shards. Index 0: the Tide after a Bell, 1: every other Tide. Owned shards
   * at 0 / at 1 or more sparks when the Tide is planned, and how many of each another guild took.
   */
  dimStart: number[];
  dimStartTaken: number[];
  litStart: number[];
  litStartTaken: number[];
  /** Order limit per quarter of the match: guild-Tides, those using every Drift/Brace order, orders used. */
  limitN: number[];
  limitHit: number[];
  limitUsed: number[];
  /** The same for the last quarter, per bot name. */
  limitBotN: Record<string, number>;
  limitBotHit: Record<string, number>;
  /** Guilds in the bottom three at Bell 4, and those of them that finish in the top four. */
  bottom3: number;
  bottom3Top4: number;
  /** The special seat when it was last / in the bottom three at Bell 4, and how often it then reached the top four. */
  specialLast4: number;
  specialLast4Top4: number;
  specialBottom3: number;
  specialBottom3Top4: number;
  /** Rule options: guild-Tides that drew Tailwind income; matches whose winner differs from the one with equal Bells. */
  tailwindTides: number;
  bellWeightDecided: number;
  /** Adrift detail (all seats): spells, re-entries, Rekindle orders, guild-Tides spent Adrift, guilds Adrift at the end. */
  adriftSpells: number;
  reentries: number;
  rekindleOrders: number;
  adriftTides: number;
  adriftAtEnd: number;
  /** The special seat: matches it went Adrift, sum of the Tide it first did, matches it re-entered, matches it ended Adrift. */
  specialAdrift: number;
  specialAdriftTide: number;
  specialReentered: number;
  specialAdriftAtEnd: number;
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
    persPlace: {},
    sharedAny: 0,
    sharedFirst: 0,
    dimAfterToll: new Array<number>(BELLS).fill(0),
    dimStart: [0, 0],
    dimStartTaken: [0, 0],
    litStart: [0, 0],
    litStartTaken: [0, 0],
    limitN: new Array<number>(QUARTERS).fill(0),
    limitHit: new Array<number>(QUARTERS).fill(0),
    limitUsed: new Array<number>(QUARTERS).fill(0),
    limitBotN: {},
    limitBotHit: {},
    bottom3: 0,
    bottom3Top4: 0,
    specialLast4: 0,
    specialLast4Top4: 0,
    specialBottom3: 0,
    specialBottom3Top4: 0,
    tailwindTides: 0,
    bellWeightDecided: 0,
    adriftSpells: 0,
    reentries: 0,
    rekindleOrders: 0,
    adriftTides: 0,
    adriftAtEnd: 0,
    specialAdrift: 0,
    specialAdriftTide: 0,
    specialReentered: 0,
    specialAdriftAtEnd: 0,
  };
}

/** Add `by` to a numeric array slot. */
function bump(a: number[], i: number, by = 1): void {
  a[i] = (a[i] ?? 0) + by;
}

/** Name of a bot kind for per-bot statistics. */
function botName(k: BotKind | undefined): string {
  if (k === undefined) return '?';
  return typeof k === 'string' ? k : k.name;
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
  if (scenario === 'skillMix') {
    // A field of mixed strength: strong, standard, weak, standard, twice around the table. The
    // pattern moves one seat every match, and the four standard seats take the three personalities
    // in turn, starting one further every 8 matches.
    const turn = Math.floor(m / SEATS);
    let standard = 0;
    for (let i = 0; i < SEATS; i++) {
      const seat = (i + m) % SEATS;
      if (i % 4 === 0) ps[seat] = 'strong';
      else if (i % 4 === 2) ps[seat] = 'weak';
      else ps[seat] = MIXED_PERSONALITIES[(standard++ + turn) % MIXED_PERSONALITIES.length] ?? 'balanced';
    }
    return { ps, special: null };
  }
  if (scenario === 'hunt2' || scenario === 'hunt4') {
    // The hunted guild keeps its random standard personality; the nearest guilds on both sides hunt it.
    const special = m % SEATS;
    for (let d = 1; d <= (scenario === 'hunt2' ? 1 : 2); d++) {
      ps[(special + d) % SEATS] = hunterOf(special);
      ps[(special + SEATS - d) % SEATS] = hunterOf(special);
    }
    return { ps, special };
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
  if (typeof k !== 'string') return k.name === 'hunter' ? 'hunter' : 'standard';
  return k === 'strong' || k === 'weak' || k === 'turtle' ? k : 'standard';
}

function playOne(mt: Metrics, params: RuleParams, scenario: Scenario, seed: number, m: number): void {
  const salt = { mixed: 0, balanced: 0xba1, turtle: 0x7a7, handicap: 0x4a4, strong1: 0x571, weak1: 0x3e1, ladderStrong: 0x1a5, ladderWeak: 0x1a3, hunt2: 0x4d2, hunt4: 0x4d4, skillMix: 0x5c1 }[scenario];
  const { ps, special } = lineup(scenario, seed + salt, m);
  let state: MatchState = createMatch(hashSeed(seed, m, salt), params);
  const wentAdrift = new Set<number>();
  const reentered = new Set<number>();
  const standings: number[][] = [];
  let bell7Leaders: number[] = [];
  let leader = -1;
  let specialFirstAdrift = 0;
  const equalBells = new Array<number>(SEATS).fill(0);
  const total = matchTides(params);

  while (state.tide < total) {
    const orders: Orders[] = botOrders(state, ps);
    if (scenario === 'handicap' && special !== null && state.tide < 2) orders[special] = emptyOrders();
    const { state: next, events } = resolveTide(state, orders);
    const tide = next.tide;
    // The position this Tide was planned from: which owned shards were Dim, and was it the Tide after a Bell.
    const before = state;
    const raid = before.tide >= 1 && bellAfterTide(params, before.tide) !== null ? 0 : 1;
    for (const sh of before.shards) {
      if (sh.owner === null) continue;
      bump(sh.sparks === 0 ? mt.dimStart : mt.litStart, raid);
    }
    const quarter = Math.min(QUARTERS - 1, Math.floor(((tide - 1) * QUARTERS) / total));
    for (let s = 0; s < SEATS; s++) {
      if (params.catchUpIncome > 0 && isBehind(before, s)) mt.tailwindTides++;
      const o = orders[s];
      if (isAdrift(before, s)) {
        mt.adriftTides++;
        if (o?.rekindle) mt.rekindleOrders++;
        continue;
      }
      const used = (o?.drifts.length ?? 0) + (o?.braces.length ?? 0);
      bump(mt.limitN, quarter);
      bump(mt.limitUsed, quarter, used);
      if (used >= MAX_DRIFT_AND_BRACE) bump(mt.limitHit, quarter);
      if (quarter === QUARTERS - 1) {
        const name = botName(ps[s]);
        mt.limitBotN[name] = (mt.limitBotN[name] ?? 0) + 1;
        if (used >= MAX_DRIFT_AND_BRACE) mt.limitBotHit[name] = (mt.limitBotHit[name] ?? 0) + 1;
      }
    }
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
        if (e.captured && e.ownerBefore !== null) {
          bump((before.shards[e.shard]?.sparks ?? 0) === 0 ? mt.dimStartTaken : mt.litStartTaken, raid);
        }
        if (e.tie) {
          mt.rule8++;
          const attackers = e.forces.filter((f) => f.role === 'attacker').length;
          if (!e.ownerTied && e.sparksBefore <= 2 && attackers >= 2) mt.rule8Saves++;
        }
      } else if (e.type === 'adrift') {
        wentAdrift.add(e.seat);
        mt.adriftSpells++;
        if (e.seat === special && specialFirstAdrift === 0) specialFirstAdrift = tide;
      } else if (e.type === 'reenter') {
        reentered.add(e.seat);
        mt.reentries++;
      } else if (e.type === 'bell') {
        e.scores.forEach((sc) => bump(equalBells, sc.seat, sc.subtotal));
        for (const sh of next.shards) if (sh.owner !== null && sh.sparks === 0) bump(mt.dimAfterToll, e.bell - 1);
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
    const p = botName(ps[w.seat]);
    mt.persWins[p] = (mt.persWins[p] ?? 0) + 1 / winners.length;
  }
  for (const p of ps) mt.persSeats[botName(p)] = (mt.persSeats[botName(p)] ?? 0) + 1;
  if (winners.length > 1) mt.sharedFirst++;
  if (new Set(rank.map((r) => r.place)).size < rank.length) mt.sharedAny++;
  // Would equal Bells have named other winners? (Only differs when a Bell weighs more than the others.)
  const topEqual = Math.max(...equalBells);
  const equalWinners = equalBells.map((g, s) => (g === topEqual ? s : -1)).filter((s) => s >= 0);
  if (equalWinners.length !== winners.length || !winners.every((w) => equalWinners.includes(w.seat))) mt.bellWeightDecided++;
  for (let s = 0; s < SEATS; s++) if (isAdrift(state, s)) mt.adriftAtEnd++;
  if (special !== null && wentAdrift.has(special)) {
    mt.specialAdrift++;
    mt.specialAdriftTide += specialFirstAdrift;
    if (reentered.has(special)) mt.specialReentered++;
    if (isAdrift(state, special)) mt.specialAdriftAtEnd++;
  }
  for (const r of rank) {
    const name = botName(ps[r.seat]);
    mt.persPlace[name] = (mt.persPlace[name] ?? 0) + r.place;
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
    const top4 = (rank.find((x) => x.seat === s)?.place ?? 9) <= 4;
    if (r > 5.5) {
      mt.bottom3++;
      if (top4) mt.bottom3Top4++;
      if (s === special) {
        mt.specialBottom3++;
        if (top4) mt.specialBottom3Top4++;
      }
    }
    if (r === worst4) {
      mt.last4++;
      if (top4) mt.last4Top4++;
      if (s === special) {
        mt.specialLast4++;
        if (top4) mt.specialLast4Top4++;
      }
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
const share = (x: number, n: number, digits = 1): string => (n === 0 ? 'n/a' : `${((100 * x) / n).toFixed(digits)}%`);

function summary(mt: Metrics): Record<string, number> {
  const n = mt.matches;
  const seatRates = mt.wins.map((w) => (100 * w) / n);
  const atBell = (a: readonly number[], i: number): number => (100 * (a[i] ?? 0)) / Math.max(1, mt.ownedAt[i] ?? 0);
  return {
    seatMin: Math.min(...seatRates),
    seatMax: Math.max(...seatRates),
    captures: mt.captures / (n * mt.tidesPerMatch),
    ratio: (mt.glowByPosition[0] ?? 0) / Math.max(1, mt.glowByPosition[SEATS - 1] ?? 0),
    rho2: mt.rho2Sum / Math.max(1, mt.rho2N),
    rho4: mt.rho4Sum / Math.max(1, mt.rho4N),
    zero4: atBell(mt.zeroAt, 3),
    full4: atBell(mt.fullAt, 3),
    zero8: atBell(mt.zeroAt, 7),
    full8: atBell(mt.fullAt, 7),
    zeroMax: Math.max(...mt.zeroAt.map((_, i) => atBell(mt.zeroAt, i))),
    fullMax: Math.max(...mt.fullAt.map((_, i) => atBell(mt.fullAt, i))),
    avg4: (mt.sparksAt[3] ?? 0) / Math.max(1, mt.ownedAt[3] ?? 0),
    avg8: (mt.sparksAt[7] ?? 0) / Math.max(1, mt.ownedAt[7] ?? 0),
    stuck: (100 * mt.stuck) / Math.max(1, mt.guildTides),
    lost: mt.lostIncome / Math.max(1, mt.lostIncomeSamples),
    comeback: (100 * mt.bottomHalf4Up) / Math.max(1, mt.bottomHalf4),
    lastTop4: (100 * mt.last4Top4) / Math.max(1, mt.last4),
    bottom3Top4: (100 * mt.bottom3Top4) / Math.max(1, mt.bottom3),
    lead16: (100 * mt.leadChanges16) / n,
    sharedAny: (100 * mt.sharedAny) / n,
    sharedFirst: (100 * mt.sharedFirst) / n,
    leaderChanges: mt.leaderChanges / n,
    first: (mt.glowByPosition[0] ?? 0) / n,
    last: (mt.glowByPosition[SEATS - 1] ?? 0) / n,
  };
}

function printFull(label: string, mt: Metrics, params: RuleParams): string[] {
  const n = mt.matches;
  const s = summary(mt);
  const bots = Object.keys(mt.persSeats).sort();
  const perBell = (a: readonly number[]): string => a.map((x, i) => ((100 * x) / Math.max(1, mt.ownedAt[i] ?? 0)).toFixed(1)).join(' ');
  const taken = (a: readonly number[], of: readonly number[], i: number): string => share(a[i] ?? 0, of[i] ?? 0);
  const lines = [
    `[${label}] ${n} matches`,
    `  Win rate per seat      ${mt.wins.map((w, i) => `S${i} ${pct(w, n)}`).join(' ')}`,
    `  Win rate per bot       ${bots.map((p) => `${p} ${pct(mt.persWins[p] ?? 0, mt.persSeats[p] ?? 0)}`).join('  ')} (per seat played)`,
    `  Avg place per bot      ${bots.map((p) => `${p} ${f2((mt.persPlace[p] ?? 0) / Math.max(1, mt.persSeats[p] ?? 0))}`).join('  ')}`,
    `  Avg final Glow by place ${mt.glowByPosition.map((g, i) => `${i + 1}:${(g / n).toFixed(1)}`).join(' ')}   1st:8th ${f2(s['ratio'] ?? 0)}`,
    `  Shared places: any place shared in ${share(mt.sharedAny, n)} of matches, 1st place shared in ${share(mt.sharedFirst, n, 2)}`,
    `  Adrift: matches ${pct(mt.matchesWithAdrift, n)}, re-entered ${pct(mt.guildsReentered, mt.guildsAdrift)} of ${mt.guildsAdrift} guilds`,
    `  Rule 8 per match ${f2(mt.rule8 / n)}; saved <=2-spark shard from 2+ attackers ${(mt.rule8Saves / n).toFixed(3)} per match`,
    `  Lead change in Tide 16 ${pct(mt.leadChanges16, n)}; leader changes across Bells ${f2(s['leaderChanges'] ?? 0)} per match`,
    `  Shards changing owner ${f2(s['captures'] ?? 0)} per Tide`,
    `  Owned shards at 0 / at 8 when the Bell scores: Bell 4 ${f2(s['zero4'] ?? 0)}% / ${f2(s['full4'] ?? 0)}%   Bell 8 ${f2(s['zero8'] ?? 0)}% / ${f2(s['full8'] ?? 0)}%   (max over Bells: at 0 ${f2(s['zeroMax'] ?? 0)}%, at 8 ${f2(s['fullMax'] ?? 0)}%)`,
    `  Owned shards at 8 when Bells 1-8 score, %: ${perBell(mt.fullAt)}`,
    `  Owned shards at 0 right after the toll of Bells 1-8, %: ${perBell(mt.dimAfterToll)}   (per guild: ${mt.dimAfterToll.map((x) => (x / (n * SEATS)).toFixed(2)).join(' ')})`,
    `  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, ${taken(mt.dimStartTaken, mt.dimStart, 0)} of those at 0 and ${taken(mt.litStartTaken, mt.litStart, 0)} of lit ones; in other Tides, ${taken(mt.dimStartTaken, mt.dimStart, 1)} of those at 0 and ${taken(mt.litStartTaken, mt.litStart, 1)} of lit ones`,
    `  Avg sparks per owned shard at Bells 1-8: ${mt.sparksAt.map((x, i) => (x / Math.max(1, mt.ownedAt[i] ?? 0)).toFixed(2)).join(' ')}`,
    `  Guild-Tides with no useful move (no drift and income left unspent): ${f2(s['stuck'] ?? 0)}%`,
    `  Guild-Tides using all ${MAX_DRIFT_AND_BRACE} Drift/Brace orders, by quarter of the match: ${mt.limitHit.map((h, q) => share(h, mt.limitN[q] ?? 0)).join(' ')}   (orders used on average: ${mt.limitUsed.map((u, q) => f2(u / Math.max(1, mt.limitN[q] ?? 0))).join(' ')})`,
    `  The same in the last quarter, per bot: ${Object.keys(mt.limitBotN).sort().map((p) => `${p} ${share(mt.limitBotHit[p] ?? 0, mt.limitBotN[p] ?? 0)}`).join('  ')}`,
    `  Spark flow per match: income ${(mt.flowIncome / n).toFixed(0)}, kindled ${(mt.flowKindled / n).toFixed(0)}, lost in combat ${(mt.flowCombat / n).toFixed(0)}, Scatter ${(mt.flowScatter / n).toFixed(0)}, toll ${(mt.flowToll / n).toFixed(0)}, on map at end ${(mt.flowEndOnMap / n).toFixed(0)}`,
    `  Income unspent (cap) per guild per Tide, Tides 13-16: ${f2(s['lost'] ?? 0)}`,
    `  Comeback: bottom half at Bell 4 -> top half ${f2(s['comeback'] ?? 0)}%; bottom three at Bell 4 -> top four ${f2(s['bottom3Top4'] ?? 0)}%; last at Bell 4 -> top four ${f2(s['lastTop4'] ?? 0)}%`,
    `  Spearman vs final: Bell 2 ${f2(s['rho2'] ?? 0)}  Bell 4 ${f2(s['rho4'] ?? 0)}`,
  ];
  if (params.catchUpIncome > 0) lines.push(`  Rule option, the Tailwind: drawn in ${share(mt.tailwindTides, n * SEATS * mt.tidesPerMatch)} of guild-Tides`);
  if (params.finalBellMultiplier !== 1 || params.bellWeights !== undefined) {
    lines.push(`  Rule option, unequal Bells: the winner differs from the one equal Bells would give in ${share(mt.bellWeightDecided, n)} of matches`);
  }
  return lines;
}

/** One line on the special seat's falling behind (T076): how often it was low at Bell 4 and still reached the top four. */
function specialBehind(mt: Metrics): string {
  return `when in the bottom three at Bell 4 (${mt.specialBottom3} times) it reached the top four ${share(mt.specialBottom3Top4, mt.specialBottom3)}; when last (${mt.specialLast4} times) ${share(mt.specialLast4Top4, mt.specialLast4)}`;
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

// ---------------------------------------------------------------------------
// FR-027 targets (specs/008-lanternreach/spec.md). The numbers mirror the spec; change them there first.
// ---------------------------------------------------------------------------

/** FR-027 asks for at least this many matches behind every target. */
const ACCEPTANCE_MATCHES = 10_000;

interface TargetRow {
  target: string;
  measured: string;
  /** null: the scenario was not run. */
  pass: boolean | null;
  matches: number;
}

function targetRows(mixed: Metrics, turtle: Metrics | null, strong: Metrics | null, weak: Metrics | null): TargetRow[] {
  const s = summary(mixed);
  const v = (k: string): number => s[k] ?? NaN;
  const n = mixed.matches;
  const rows: TargetRow[] = [];
  const row = (target: string, measured: string, pass: boolean | null, matches: number): void => {
    rows.push({ target, measured, pass, matches });
  };
  row('Win rate of every seat within 12.5% ± 1.5 points (all-standard)', `${v('seatMin').toFixed(2)}% to ${v('seatMax').toFixed(2)}%`, v('seatMin') >= 11 && v('seatMax') <= 14, n);
  if (turtle && turtle.matches > 0) {
    const w = (100 * turtle.specialWins) / turtle.matches;
    row('The defensive (brace-only) bot wins under 5%', `${w.toFixed(2)}%`, w < 5, turtle.matches);
  } else row('The defensive (brace-only) bot wins under 5%', 'not run', null, 0);
  if (strong && strong.matches > 0) {
    const w = (100 * strong.specialWins) / strong.matches;
    const p = strong.specialPlace / strong.matches;
    row('One strong bot among seven standard: wins at least 25%', `${w.toFixed(2)}%`, w >= 25, strong.matches);
    row('One strong bot among seven standard: average place 3.5 or better', p.toFixed(2), p <= 3.5, strong.matches);
  } else {
    row('One strong bot among seven standard: wins at least 25%', 'not run', null, 0);
    row('One strong bot among seven standard: average place 3.5 or better', 'not run', null, 0);
  }
  if (weak && weak.matches > 0) {
    const p = weak.specialPlace / weak.matches;
    row('One weak bot among seven standard: average place 6.5 or worse', p.toFixed(2), p >= 6.5, weak.matches);
  } else row('One weak bot among seven standard: average place 6.5 or worse', 'not run', null, 0);
  row('Rank correlation, Bell 2 standing to final: at least 0.2', v('rho2').toFixed(3), v('rho2') >= 0.2, n);
  row('Rank correlation, Bell 4 standing to final: 0.4 to 0.75', v('rho4').toFixed(3), v('rho4') >= 0.4 && v('rho4') <= 0.75, n);
  row('The leader changes in the last Tide in at most 25% of matches', `${v('lead16').toFixed(2)}%`, v('lead16') <= 25, n);
  row('At least 20% of the bottom half at Bell 4 finish in the top half', `${v('comeback').toFixed(2)}%`, v('comeback') >= 20, n);
  row('Average final Glow of 1st place at most 3.0 times that of 8th', v('ratio').toFixed(2), v('ratio') <= 3, n);
  row('At least 3 shards change owner per Tide', v('captures').toFixed(2), v('captures') >= 3, n);
  row('At most 5% of owned shards at 0 sparks when any Bell scores', `${v('zeroMax').toFixed(2)}% (highest Bell)`, v('zeroMax') <= 5, n);
  row('At most 30% of owned shards at the cap when any Bell scores', `${v('fullMax').toFixed(2)}% (highest Bell)`, v('fullMax') <= 30, n);
  return rows;
}

function targetTable(rows: readonly TargetRow[]): string[] {
  const verdict = (r: TargetRow): string => {
    if (r.pass === null) return 'not run';
    const small = r.matches < ACCEPTANCE_MATCHES ? ` (only ${r.matches} matches, FR-027 asks for ${ACCEPTANCE_MATCHES})` : '';
    return `${r.pass ? 'pass' : 'FAIL'}${small}`;
  };
  const failed = rows.filter((r) => r.pass === false).length;
  const open = rows.filter((r) => r.pass === null || (r.pass && r.matches < ACCEPTANCE_MATCHES)).length;
  return [
    '| FR-027 target | Measured | Matches | Result |',
    '|---|---|---|---|',
    ...rows.map((r) => `| ${r.target} | ${r.measured} | ${r.matches} | ${verdict(r)} |`),
    '',
    failed > 0
      ? `${failed} of ${rows.length} targets FAIL.`
      : open > 0
        ? `No target fails, but ${open} of ${rows.length} are not run or rest on fewer than ${ACCEPTANCE_MATCHES} matches.`
        : `All ${rows.length} targets pass, each on at least ${ACCEPTANCE_MATCHES} matches.`,
  ];
}

// ---------------------------------------------------------------------------
// Report file
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const REPORT_DIR = join(REPO_ROOT, 'tools', 'sim', 'conquest', 'reports');

/** The rules draft named in the heading of RULES.md, for example "draft 3". */
function rulesDraft(): string {
  const heading = readFileSync(join(REPO_ROOT, 'games', 'conquest', 'RULES.md'), 'utf8').split(/\r?\n/, 1)[0] ?? '';
  const m = /\((draft \d+|version \d+)\)/.exec(heading);
  return m?.[1] ?? 'unknown';
}

/** Parameters that differ from DEFAULT_PARAMS, as `key=value` (empty for the base game). */
function changedParams(params: RuleParams): string[] {
  const base = DEFAULT_PARAMS as unknown as Record<string, unknown>;
  return Object.entries(params as unknown as Record<string, unknown>)
    .filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(base[k]))
    .map(([k, val]) => `${k}=${JSON.stringify(val)}`);
}

interface ReportInfo {
  mode: string;
  seed: number;
  /** Match count per scenario, for example "mixed 10000". */
  counts: string[];
  /** The fixed parameters of the run; a sweep varies more on top, listed in its lines. */
  params: RuleParams;
  /** FR-027 table, when the mode compares against it. */
  targets?: string[];
  /** Further sections, each under its own heading. */
  sections?: Array<{ title: string; lines: string[] }>;
  lines: string[];
}

function writeReport(info: ReportInfo): string | null {
  if (has('no-report')) return null;
  const draft = rulesDraft();
  const changed = changedParams(info.params);
  const auto = [draft.replace(' ', ''), info.mode, `seed${info.seed}`, ...info.counts.slice(0, 1).map((c) => c.replace(/\D+/g, 'm')), ...changed.map((c) => c.replace(/[^A-Za-z0-9]+/g, ''))].join('-');
  const name = (argStr('report') ?? auto).replace(/[^A-Za-z0-9._-]+/g, '-');
  const standard = Object.fromEntries(MIXED_PERSONALITIES.map((p) => [p, PERSONALITIES[p]]));
  const text = [
    `# Lanternreach balance report: ${name}`,
    '',
    `- Rules: ${draft} of games/conquest/RULES.md, ${changed.length === 0 ? 'the base game (DEFAULT_PARAMS)' : `with these parameters changed from DEFAULT_PARAMS: ${changed.join(', ')}`}`,
    `- Seed: ${info.seed}`,
    `- Matches: ${info.counts.join(', ')}`,
    `- Command: \`node tools/sim/run.ts ${process.argv.slice(2).join(' ')}\``,
    `- Rule parameters: \`${JSON.stringify(info.params)}\``,
    `- Seat-filling personalities (bot-only numbers depend on them): \`${JSON.stringify(standard)}\``,
    '',
    ...(info.targets ? ['## FR-027 targets', '', ...info.targets, ''] : []),
    '## Measures',
    '',
    '```text',
    ...info.lines,
    '```',
    '',
    ...(info.sections ?? []).flatMap((sec) => [`## ${sec.title}`, '', '```text', ...sec.lines, '```', '']),
  ].join('\n');
  mkdirSync(REPORT_DIR, { recursive: true });
  const file = join(REPORT_DIR, `${name}.md`);
  writeFileSync(file, text);
  return `tools/sim/conquest/reports/${name}.md`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const seed = Math.floor(argNum('seed', 1));
const t0 = performance.now();
const lines: string[] = [];
const done = (info: Omit<ReportInfo, 'lines' | 'seed'>): void => {
  console.log(lines.join('\n'));
  if (info.targets) console.log(['', ...info.targets].join('\n'));
  for (const sec of info.sections ?? []) console.log(['', `## ${sec.title}`, ...sec.lines].join('\n'));
  const file = writeReport({ ...info, seed, lines });
  console.log(`(${((performance.now() - t0) / 1000).toFixed(1)} s)${file ? ` report: ${file}` : ''}`);
};

if (has('ladder')) {
  const matches = Math.max(2, Math.floor(argNum('matches', 200)));
  const params = paramsFromArgs(DEFAULT_PARAMS);
  const fmt = (mt: Metrics): string =>
    Object.keys(mt.kindSeats)
      .sort()
      .map((k) => `${k} avg place ${((mt.kindPlace[k] ?? 0) / (mt.kindSeats[k] ?? 1)).toFixed(2)}`)
      .join(', ');
  const ls = runScenario(params, 'ladderStrong', matches, seed);
  lines.push(`[4 strong vs 4 standard, alternating seats] ${matches} matches: ${fmt(ls)}`);
  const lw = runScenario(params, 'ladderWeak', matches, seed);
  lines.push(`[4 standard vs 4 weak, alternating seats] ${matches} matches: ${fmt(lw)}`);
  for (const sc of ['strong1', 'weak1'] as const) {
    const mt = runScenario(params, sc, matches, seed);
    lines.push(
      `[one ${sc === 'strong1' ? 'strong' : 'weak'} among 7 standard] ${matches} matches: win ${pct(mt.specialWins, matches)}, avg place ${(mt.specialPlace / matches).toFixed(2)}`,
    );
  }
  done({ mode: 'ladder', counts: [`each configuration ${matches}`], params });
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
    'seatMin seatMax turtle% handiPl capt/T 1st:8th rho2 rho4 lead16% comeback full8 fullMax stuck%' + (strongN > 0 ? ' strongWin% strongPl weakPl' : '');
  lines.push(`sweep: ${matches} mixed + ${side} turtle + ${side} handicap${strongN > 0 ? ` + ${strongN} strong-1 + ${strongN} weak-1` : ''} matches per config, seed ${seed}`);
  lines.push(`${grid.map((g) => g.key).join(' ')} | ${cols}`);
  for (const c of combos) {
    const params = { ...paramsFromArgs(DEFAULT_PARAMS), ...c } as RuleParams;
    const mixedM = runScenario(params, 'mixed', matches, seed);
    const mixed = summary(mixedM);
    const turtle = runScenario(params, 'turtle', side, seed);
    const handi = runScenario(params, 'handicap', side, seed);
    const v = (k: string, d = 2): string => (mixed[k] ?? 0).toFixed(d);
    const cells = [
      v('seatMin', 1), v('seatMax', 1), ((100 * turtle.specialWins) / side).toFixed(1), (handi.specialPlace / side).toFixed(2),
      v('captures'), v('ratio'), v('rho2'), v('rho4'), v('lead16', 1), v('comeback', 1), v('full8', 1), v('fullMax', 1), v('stuck', 1),
    ];
    if (strongN > 0) {
      const st = runScenario(params, 'strong1', strongN, seed);
      const wk = runScenario(params, 'weak1', strongN, seed);
      cells.push(((100 * st.specialWins) / strongN).toFixed(1), (st.specialPlace / strongN).toFixed(2), (wk.specialPlace / strongN).toFixed(2));
    }
    lines.push(`${grid.map((g) => String(c[g.key])).join(' ')} | ${cells.join(' ')}`);
  }
  done({ mode: 'sweep', counts: [`mixed ${matches} per configuration`, `turtle ${side}`, `handicap ${side}`, ...(strongN > 0 ? [`strong-1 ${strongN}`, `weak-1 ${strongN}`] : [])], params: paramsFromArgs(DEFAULT_PARAMS) });
} else {
  const matches = Math.max(1, Math.floor(argNum('matches', 1000)));
  const turtleMatches = Math.max(0, Math.floor(argNum('turtle-matches', matches)));
  const handicapMatches = Math.max(0, Math.floor(argNum('handicap-matches', Math.floor(matches / 2))));
  const balancedMatches = Math.max(0, Math.floor(argNum('balanced-matches', Math.floor(matches / 2))));
  const strongMatches = Math.max(0, Math.floor(argNum('strong-matches', 0)));
  const huntMatches = Math.max(0, Math.floor(argNum('hunt-matches', 0)));
  const skillMatches = Math.max(0, Math.floor(argNum('skill-matches', 0)));
  const params = paramsFromArgs(DEFAULT_PARAMS);
  const counts = [`mixed ${matches}`];
  lines.push(
    `Lanternreach sim, seed ${seed}, params: unlit=${params.unlit} income=${params.baseIncome}+floor(shards/${params.incomeDivisor})+${params.reachIncomeBonus}/Reach+${params.heartringIncomeBonus}/Heartring tailwind=${params.catchUpIncome} toll>=${params.bellTollFrom} final=x${params.finalBellMultiplier} tidesPerBell=${params.tidesPerBell ?? 2}`,
  );
  const mixed = runScenario(params, 'mixed', matches, seed);
  lines.push(...printFull('mixed bots', mixed, params));
  if (balancedMatches > 0) {
    lines.push(...printFull('eight balanced bots', runScenario(params, 'balanced', balancedMatches, seed), params));
    counts.push(`eight balanced ${balancedMatches}`);
  }
  let turtle: Metrics | null = null;
  if (turtleMatches > 0) {
    const t = (turtle = runScenario(params, 'turtle', turtleMatches, seed));
    counts.push(`turtle ${turtleMatches}`);
    lines.push(
      `[turtle among 7 mixed] ${turtleMatches} matches: win ${pct(t.specialWins, turtleMatches)} (fair share 12.5%), avg place ${(t.specialPlace / turtleMatches).toFixed(2)}, avg Glow ${(t.specialGlow / turtleMatches).toFixed(1)}`,
    );
  }
  if (handicapMatches > 0) {
    const h = runScenario(params, 'handicap', handicapMatches, seed);
    counts.push(`handicap ${handicapMatches}`);
    lines.push(
      `[handicap: balanced bot passing Tides 1-2, among 7 mixed] ${handicapMatches} matches: avg place ${(h.specialPlace / handicapMatches).toFixed(2)}, win ${pct(h.specialWins, handicapMatches)}, avg Glow ${(h.specialGlow / handicapMatches).toFixed(1)}`,
    );
  }
  let strong: Metrics | null = null;
  let weak: Metrics | null = null;
  if (strongMatches > 0) {
    for (const sc of ['strong1', 'weak1'] as const) {
      const mt = runScenario(params, sc, strongMatches, seed);
      const kind = sc === 'strong1' ? 'strong' : 'weak';
      if (sc === 'strong1') strong = mt;
      else weak = mt;
      counts.push(`one ${kind} among seven standard ${strongMatches}`);
      lines.push(`[one ${kind} bot among 7 standard] ${strongMatches} matches: win ${pct(mt.specialWins, strongMatches)}, avg place ${(mt.specialPlace / strongMatches).toFixed(2)}`);
      lines.push(`  The ${kind} bot ${specialBehind(mt)}`);
      lines.push(`  The ${kind} bot used all ${MAX_DRIFT_AND_BRACE} Drift/Brace orders in ${share(mt.limitBotHit[kind] ?? 0, mt.limitBotN[kind] ?? 0)} of its Tides in the last quarter`);
    }
  }
  if (huntMatches > 0) {
    for (const sc of ['hunt2', 'hunt4'] as const) {
      const h = runScenario(params, sc, huntMatches, seed);
      const hunters = sc === 'hunt2' ? 2 : 4;
      counts.push(`forced Adrift with ${hunters} hunters ${huntMatches}`);
      lines.push(
        `[forced Adrift: one standard guild hunted by the ${hunters} nearest guilds, ${SEATS - 1 - hunters} other standard bots] ${huntMatches} matches`,
        `  The hunted guild went Adrift in ${share(h.specialAdrift, huntMatches)} of matches (first at Tide ${f2(h.specialAdriftTide / Math.max(1, h.specialAdrift))} on average), re-entered in ${share(h.specialReentered, h.specialAdrift)} of those and ended the match Adrift in ${share(h.specialAdriftAtEnd, h.specialAdrift)}`,
        `  The hunted guild: avg place ${f2(h.specialPlace / huntMatches)}, avg Glow ${(h.specialGlow / huntMatches).toFixed(1)}, win ${pct(h.specialWins, huntMatches)}`,
        `  All guilds: ${h.guildsAdrift} went Adrift in ${h.adriftSpells} spells; ${h.rekindleOrders} Rekindle orders over ${h.adriftTides} guild-Tides Adrift, ${h.reentries} of them took a shard (${share(h.reentries, h.rekindleOrders)}); ${h.adriftAtEnd} guilds ended the match Adrift`,
      );
    }
  }
  const sections: Array<{ title: string; lines: string[] }> = [];
  if (skillMatches > 0) {
    // Not an FR-027 configuration: the same measures in a field where strength differs by seat.
    const k = runScenario(params, 'skillMix', skillMatches, seed);
    const ks = summary(k);
    counts.push(`mixed-skill field ${skillMatches}`);
    sections.push({
      title: 'Mixed-skill field (2 strong, 4 standard, 2 weak)',
      lines: [
        `Seats: strong, standard, weak, standard, twice around the table, moved one seat every match; the standard seats take expander, balanced and cautious in turn. ${skillMatches} matches, seed ${seed}. Not an FR-027 configuration.`,
        `Rank correlation with the final standing: Bell 2 ${(ks['rho2'] ?? 0).toFixed(3)}, Bell 4 ${(ks['rho4'] ?? 0).toFixed(3)}`,
        `Leader changes in the last Tide: ${(ks['lead16'] ?? 0).toFixed(2)}% of matches`,
        `Bottom half at Bell 4 that finishes in the top half: ${(ks['comeback'] ?? 0).toFixed(2)}%`,
        `Average place: ${Object.keys(k.kindSeats).sort().map((kind) => `${kind} ${f2((k.kindPlace[kind] ?? 0) / Math.max(1, k.kindSeats[kind] ?? 0))}`).join(', ')}`,
        ...printFull('mixed-skill field', k, params),
      ],
    });
  }
  done({ mode: 'run', counts, params, targets: targetTable(targetRows(mixed, turtle, strong, weak)), sections });
}
