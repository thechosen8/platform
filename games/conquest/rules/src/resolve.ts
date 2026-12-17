// Simultaneous resolution of one Tide (RULES.md "Resolution" rules 1-9, then the Bell).
import { incomeOf, isAdrift, paramsOf, shardCount } from './income.ts';
import { bellAfterTide, bellScore, matchTides, ranking } from './score.ts';
import { emptyOrders, normaliseOrders, validateOrders } from './validate.ts';
import { SEATS, SHARD_COUNT, SPARK_CAP } from './types.ts';
import type {
  ArrivalSource,
  BattleForce,
  BellScore,
  BellTollEntry,
  BellRecord,
  MatchState,
  Orders,
  OrdersBySeat,
  Seat,
  ShardId,
  ShardState,
  Tally,
  TideEvent,
  TideResult,
  ValidationResult,
} from './types.ts';

/** A tally with every counter at zero, as a new match starts. */
export function emptyTally(): Tally {
  const perSeat = (): number[] => new Array<number>(SEATS).fill(0);
  return {
    maxHeartring: perSeat(),
    wentAdrift: new Array<boolean>(SEATS).fill(false),
    reentered: new Array<boolean>(SEATS).fill(false),
    captures: perSeat(),
    aggression: Array.from({ length: SEATS }, perSeat),
    battlesWon: Array.from({ length: SEATS }, perSeat),
  };
}

function cloneTally(t: Tally): Tally {
  return {
    maxHeartring: [...t.maxHeartring],
    wentAdrift: [...t.wentAdrift],
    reentered: [...t.reentered],
    captures: [...t.captures],
    aggression: t.aggression.map((r) => [...r]),
    battlesWon: t.battlesWon.map((r) => [...r]),
  };
}

/** Add `n` to cell [a][b] of a per-pair matrix; skips neutral sides and a seat against itself. */
function addPair(m: number[][], a: Seat | null, b: Seat | null, n: number): void {
  if (a === null || b === null || a === b || n <= 0) return;
  const r = m[a];
  if (r) r[b] = (r[b] ?? 0) + n;
}

/** Thrown by resolveTide when a seat's orders are invalid. Validate with validateOrders first. */
export class InvalidOrdersError extends Error {
  /** Seat whose orders failed. */
  seat: Seat;
  /** The failing validation result. */
  result: ValidationResult;
  constructor(seat: Seat, result: ValidationResult) {
    super(
      result.ok
        ? `Invalid orders for seat ${seat}`
        : `Invalid orders for seat ${seat}: ${result.code} at ${result.order.kind}[${result.order.index}] (${result.message})`,
    );
    this.name = 'InvalidOrdersError';
    this.seat = seat;
    this.result = result;
  }
}

/** Thrown by resolveTide when the match is already over. */
export class MatchOverError extends Error {
  constructor() {
    super('The match is over (Tide 16 has been resolved).');
    this.name = 'MatchOverError';
  }
}

/** Ceil(sparks / 2) + 1: the extra strength a Brace gives. */
export function braceBonus(sparks: number): number {
  return 1 + Math.ceil(sparks / 2);
}

/** Defender strength per rule 6: sparks + 1 (Footing), braced: + 1 + ceil(sparks / 2). */
export function defenderStrength(sparks: number, braced: boolean): number {
  return sparks + 1 + (braced ? braceBonus(sparks) : 0);
}

interface Movement {
  seat: Seat;
  from: ShardId;
  to: ShardId;
  count: number;
}

/**
 * Resolve one Tide. Pure: returns a new state and the ordered event stream.
 * A missing / null entry in ordersBySeat means that seat does nothing.
 * Throws InvalidOrdersError on invalid orders and MatchOverError after Tide 16.
 */
export function resolveTide(state: MatchState, ordersBySeat: OrdersBySeat): TideResult {
  if (state.tide >= matchTides(paramsOf(state))) throw new MatchOverError();
  const orders: Orders[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    const raw = ordersBySeat[seat];
    if (raw === null || raw === undefined) {
      orders.push(emptyOrders());
      continue;
    }
    const result = validateOrders(state, seat, raw);
    if (!result.ok) throw new InvalidOrdersError(seat, result);
    orders.push(normaliseOrders(raw) ?? emptyOrders());
  }

  const tide = state.tide + 1;
  const params = paramsOf(state);
  const events: TideEvent[] = [];
  // Facts only: written below, never read by a rule. A state from before the tally starts at zero.
  const tally = cloneTally(state.tally ?? emptyTally());
  const shards: ShardState[] = state.shards.map((s) => ({ owner: s.owner, sparks: s.sparks }));
  const income: number[] = [];
  const adriftBefore: boolean[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    income.push(incomeOf(state, seat));
    adriftBefore.push(isAdrift(state, seat));
  }
  events.push({ type: 'tideStart', step: 'start', tide, income, adrift: [...adriftBefore] });

  const at = (id: ShardId): ShardState => {
    const s = shards[id];
    if (!s) throw new Error(`Unknown shard ${id}`);
    return s;
  };

  // 1. Kindles are placed.
  for (let seat = 0; seat < SEATS; seat++) {
    for (const k of orders[seat]?.kindles ?? []) {
      const s = at(k.shard);
      s.sparks += k.count;
      events.push({ type: 'kindle', step: 'kindle', seat, shard: k.shard, count: k.count, sparksAfter: s.sparks });
    }
  }

  // 2. Braces are marked.
  const braced: boolean[] = new Array<boolean>(SHARD_COUNT).fill(false);
  for (let seat = 0; seat < SEATS; seat++) {
    for (const b of orders[seat]?.braces ?? []) {
      braced[b.shard] = true;
      events.push({ type: 'brace', step: 'brace', seat, shard: b.shard });
    }
  }

  // 3. All Drifts leave their origins at the same time.
  const moving: Movement[] = [];
  for (let seat = 0; seat < SEATS; seat++) {
    for (const d of orders[seat]?.drifts ?? []) {
      const s = at(d.from);
      s.sparks -= d.count;
      moving.push({ seat, from: d.from, to: d.to, count: d.count });
      addPair(tally.aggression, seat, at(d.to).owner, d.count);
      events.push({
        type: 'depart',
        step: 'depart',
        seat,
        from: d.from,
        to: d.to,
        count: d.count,
        originSparksAfter: s.sparks,
      });
    }
  }

  // 4. Border clash: opposite drifts on one link by different guilds.
  const byPair = new Map<number, number>();
  moving.forEach((m, i) => byPair.set(m.from * SHARD_COUNT + m.to, i));
  for (let i = 0; i < moving.length; i++) {
    const a = moving[i];
    if (!a) continue;
    const j = byPair.get(a.to * SHARD_COUNT + a.from);
    if (j === undefined || j <= i) continue;
    const b = moving[j];
    if (!b || b.seat === a.seat) continue;
    const sentA = a.count;
    const sentB = b.count;
    const survA = Math.max(0, sentA - sentB);
    const survB = Math.max(0, sentB - sentA);
    a.count = survA;
    b.count = survB;
    addPair(tally.aggression, a.seat, b.seat, sentB - survB);
    addPair(tally.aggression, b.seat, a.seat, sentA - survA);
    events.push({
      type: 'clash',
      step: 'clash',
      a: { seat: a.seat, from: a.from, to: a.to, sent: sentA, survivors: survA },
      b: { seat: b.seat, from: b.from, to: b.to, sent: sentB, survivors: survB },
    });
  }

  // 5. Arrival: merge each guild's arriving sparks per shard (plus Rekindles).
  const arrivals: Array<Map<Seat, { count: number; sources: ArrivalSource[] }>> = [];
  for (let i = 0; i < SHARD_COUNT; i++) arrivals.push(new Map());
  const addArrival = (shard: ShardId, seat: Seat, from: ShardId | null, count: number): void => {
    const per = arrivals[shard];
    if (!per) return;
    const f = per.get(seat) ?? { count: 0, sources: [] };
    f.count += count;
    f.sources.push({ from, count });
    per.set(seat, f);
  };
  for (const m of moving) if (m.count > 0) addArrival(m.to, m.seat, m.from, m.count);
  for (let seat = 0; seat < SEATS; seat++) {
    const r = orders[seat]?.rekindle;
    if (r && adriftBefore[seat]) {
      const count = income[seat] ?? 0;
      events.push({ type: 'rekindle', step: 'arrive', seat, shard: r.shard, count });
      addArrival(r.shard, seat, null, count);
    }
  }
  const attackers: Array<Array<{ seat: Seat; count: number }>> = [];
  for (let shard = 0; shard < SHARD_COUNT; shard++) {
    const s = at(shard);
    const list: Array<{ seat: Seat; count: number }> = [];
    const per = arrivals[shard];
    const seats = per ? [...per.keys()].sort((x, y) => x - y) : [];
    for (const seat of seats) {
      const f = per?.get(seat);
      if (!f) continue;
      const joins = s.owner === seat;
      if (joins) s.sparks += f.count;
      else list.push({ seat, count: f.count });
      events.push({
        type: 'arrive',
        step: 'arrive',
        shard,
        seat,
        count: f.count,
        sources: f.sources,
        joinsGarrison: joins,
        garrisonAfter: joins ? s.sparks : null,
      });
    }
    attackers.push(list);
  }

  // 6-8. Strength, outcome, tie at the top.
  for (let shard = 0; shard < SHARD_COUNT; shard++) {
    const list = attackers[shard] ?? [];
    if (list.length === 0) continue;
    const s = at(shard);
    const ownerBefore = s.owner;
    const garrison = s.sparks;
    const isBraced = braced[shard] === true;
    const forces: BattleForce[] = [
      {
        seat: ownerBefore,
        role: 'defender',
        sparks: garrison,
        footing: 1,
        braceBonus: isBraced ? braceBonus(garrison) : 0,
        strength: defenderStrength(garrison, isBraced),
        result: 'lost',
      },
    ];
    for (const a of list) {
      forces.push({ seat: a.seat, role: 'attacker', sparks: a.count, footing: 0, braceBonus: 0, strength: a.count, result: 'lost' });
    }
    let top = -1;
    for (const f of forces) top = Math.max(top, f.strength);
    const topIdx: number[] = [];
    forces.forEach((f, i) => {
      if (f.strength === top) topIdx.push(i);
    });

    let winner: number | null = null;
    let runnerUp: number | null = null;
    let ownerTied = false;
    let capped = false;
    if (topIdx.length >= 2) {
      // Rule 8: every arriving force is destroyed; owner unchanged; owner among tied -> Dim.
      for (const i of topIdx) {
        const f = forces[i];
        if (f) f.result = 'tied';
      }
      ownerTied = topIdx.includes(0);
      if (ownerTied) s.sparks = 0;
    } else {
      const w = topIdx[0] ?? 0;
      winner = w;
      let second = 0;
      forces.forEach((f, i) => {
        if (i !== w) second = Math.max(second, f.strength);
      });
      runnerUp = second;
      const wf = forces[w];
      if (wf) {
        wf.result = 'won';
        let kept = wf.strength - second;
        if (wf.role === 'defender') {
          if (kept > garrison) capped = true;
          kept = Math.min(kept, garrison);
        } else {
          s.owner = wf.seat;
        }
        s.sparks = kept;
      }
    }
    // Tally: the sparks each force lost count for every strongest opposing force (seat order plays no part).
    forces.forEach((f, i) => {
      const lost =
        f.role === 'defender' ? (s.owner === ownerBefore ? garrison - s.sparks : garrison) : i === winner ? f.sparks - s.sparks : f.sparks;
      let strongest = -1;
      forces.forEach((g, j) => {
        if (j !== i) strongest = Math.max(strongest, g.strength);
      });
      forces.forEach((g, j) => {
        if (j !== i && g.strength === strongest) addPair(tally.aggression, g.seat, f.seat, lost);
      });
      if (winner !== null && i !== winner) addPair(tally.battlesWon, forces[winner]?.seat ?? null, f.seat, 1);
    });
    if (s.owner !== ownerBefore && s.owner !== null) tally.captures[s.owner] = (tally.captures[s.owner] ?? 0) + 1;
    events.push({
      type: 'battle',
      step: 'battle',
      shard,
      ownerBefore,
      ownerAfter: s.owner,
      braced: isBraced,
      forces,
      winner,
      runnerUpStrength: runnerUp,
      tie: winner === null,
      ownerTied,
      defenderCapped: capped,
      sparksBefore: garrison,
      sparksAfter: s.sparks,
      captured: s.owner !== ownerBefore,
    });
  }

  // 9. Scatter.
  for (let shard = 0; shard < SHARD_COUNT; shard++) {
    const s = at(shard);
    if (s.sparks > SPARK_CAP) {
      const lost = s.sparks - SPARK_CAP;
      s.sparks = SPARK_CAP;
      events.push({ type: 'scatter', step: 'scatter', shard, lost, sparksAfter: s.sparks });
    }
  }

  // Status changes.
  for (let seat = 0; seat < SEATS; seat++) {
    const nowAdrift = shardCount(shards, seat) === 0;
    if (nowAdrift || adriftBefore[seat]) tally.wentAdrift[seat] = true;
    if (!nowAdrift && adriftBefore[seat]) tally.reentered[seat] = true;
    if (nowAdrift && !adriftBefore[seat]) events.push({ type: 'adrift', step: 'status', seat });
    if (!nowAdrift && adriftBefore[seat]) events.push({ type: 'reenter', step: 'status', seat });
  }

  // Bell after even Tides.
  const glow = [...state.glow];
  const bells: BellRecord[] = state.bells.map((b) => structuredCloneBell(b));
  const bell = bellAfterTide(params, tide);
  if (bell !== null) {
    const scores = [];
    for (let seat = 0; seat < SEATS; seat++) {
      const sc = bellScore(shards, seat, bell, glow[seat] ?? 0, params);
      glow[seat] = sc.total;
      scores.push(sc);
      tally.maxHeartring[seat] = Math.max(tally.maxHeartring[seat] ?? 0, sc.scoringHeartring);
    }
    const record: BellRecord = { bell, tide, scores };
    bells.push(record);
    const toll: BellTollEntry[] = [];
    if (params.bellTollFrom > 0 && params.bellTollAmount > 0) {
      for (let shard = 0; shard < SHARD_COUNT; shard++) {
        const s = at(shard);
        if (s.owner === null || s.sparks < Math.max(1, params.bellTollFrom)) continue;
        const sparksBefore = s.sparks;
        const lost = Math.min(params.bellTollAmount, s.sparks);
        s.sparks -= lost;
        toll.push({ shard, owner: s.owner, sparksBefore, lost, sparksAfter: s.sparks, dimmed: s.sparks === 0 });
      }
    }
    events.push({ type: 'bell', step: 'bell', bell, tide, scores: record.scores.map(cloneScore), toll });
  }

  const next: MatchState = { seed: state.seed, tide, map: state.map, shards, glow, bells, params: { ...params }, tally };
  if (tide >= matchTides(params)) events.push({ type: 'matchEnd', step: 'end', ranking: ranking(next) });
  return { state: next, events };
}

function cloneScore(s: BellScore): BellScore {
  return { ...s, completeReaches: [...s.completeReaches], unlitReaches: [...s.unlitReaches] };
}

function structuredCloneBell(b: BellRecord): BellRecord {
  return { bell: b.bell, tide: b.tide, scores: b.scores.map(cloneScore) };
}
