// Turns one Tide's event stream into animation steps. It only reads results carried by the
// events (sparksAfter, originSparksAfter, garrisonAfter, ownerAfter, ...); it never re-applies
// a rule.
import type {
  BattleEvent,
  BellEvent,
  ClashEvent,
  MapDef,
  MatchState,
  RekindleEvent,
  ScatterEvent,
  ShardState,
  TideEvent,
} from '@chosen8/conquest-rules';
import { guild } from './guilds.ts';
import { joinList, placeName, sparksWord } from './describe.ts';
import { SPARK_CAP } from './rulesText.ts';

export type StepKind = 'kindle' | 'depart' | 'clash' | 'arrive' | 'scatter';

export interface Traveller {
  seat: number;
  from: number;
  to: number;
  /** Count shown during this step. */
  count: number;
  /** Position along the link at the start / end of the step (0 origin, 1 destination). */
  p0: number;
  p1: number;
  /** Fades out during the step (destroyed in a clash). */
  fade: boolean;
}

export interface PlaybackStep {
  kind: StepKind;
  title: string;
  caption: string;
  /** Relative duration (1 = one beat). */
  beats: number;
  /** Display state at the end of the step. */
  shards: ShardState[];
  braced: boolean[];
  bursts: Array<{ shard: number; seat: number; count: number }>;
  travellers: Traveller[];
  clashes: ClashEvent[];
  rekindles: RekindleEvent[];
  battles: BattleEvent[];
  scatters: ScatterEvent[];
}

const cloneShards = (s: readonly ShardState[]): ShardState[] => s.map((x) => ({ owner: x.owner, sparks: x.sparks }));

function blank(kind: StepKind, title: string, shards: ShardState[], braced: boolean[]): PlaybackStep {
  return {
    kind,
    title,
    caption: '',
    beats: 1,
    shards: cloneShards(shards),
    braced: [...braced],
    bursts: [],
    travellers: [],
    clashes: [],
    rekindles: [],
    battles: [],
    scatters: [],
  };
}

function nameOf(seat: number, me: number | null): string {
  return seat === me ? 'You' : guild(seat).name;
}

function list(items: string[], max = 2): string {
  if (items.length <= max) return items.join('; ');
  return `${items.slice(0, max).join('; ')}; and ${items.length - max} more`;
}

/**
 * The Bell's toll, staggered: entry i of n gives its spark at `start` (its count drops then) and the
 * mote reaches the Bell at `end`. Both are fractions of the toll's duration.
 */
export function tollWindow(i: number, n: number): { start: number; end: number } {
  const start = n <= 1 ? 0 : (0.55 * i) / (n - 1);
  return { start, end: start + 0.45 };
}

export interface TollSummary {
  /** Total sparks the viewer gave to the Toll (or across all guilds when `me === null`). */
  paid: number;
  /** Shards left Dim (0 sparks) by the Toll. */
  dimmedShards: number[];
  /** Player-readable summary naming any shards that went Dim. */
  caption: string;
}

/** Pure summary of the Toll step from `BellEvent.toll` (T072). */
export function buildTollSummary(map: MapDef, bell: BellEvent, me: number | null): TollSummary {
  const entries = me === null ? bell.toll : bell.toll.filter((e) => e.owner === me);
  const paid = entries.reduce((n, e) => n + e.lost, 0);
  const dimmed = entries.filter((e) => e.dimmed);
  const dimmedShards = dimmed.map((e) => e.shard);
  if (entries.length === 0) {
    return { paid: 0, dimmedShards: [], caption: me === null ? 'No lit shards paid the Toll.' : 'None of your shards paid the Toll.' };
  }
  const dimmedText = dimmed.length
    ? `; ${joinList(dimmed.map((e) => placeName(map, e.shard, me)))} ${dimmed.length === 1 ? 'goes' : 'go'} Dim`
    : '';
  const subject = me === null ? 'The guilds give' : 'You give';
  return {
    paid,
    dimmedShards,
    caption: `${subject} ${sparksWord(paid)} to the Toll${dimmedText}.`,
  };
}

export function buildSteps(before: MatchState, events: readonly TideEvent[], me: number | null): PlaybackStep[] {
  const map: MapDef = before.map;
  const steps: PlaybackStep[] = [];
  const shards = cloneShards(before.shards);
  const braced = new Array<boolean>(shards.length).fill(false);
  const place = (id: number): string => placeName(map, id, me);

  // 1-2. Kindle and Brace.
  const kindles = events.filter((e) => e.type === 'kindle');
  const braces = events.filter((e) => e.type === 'brace');
  if (kindles.length || braces.length) {
    for (const k of kindles) {
      const s = shards[k.shard];
      if (s) s.sparks = k.sparksAfter;
    }
    for (const b of braces) braced[b.shard] = true;
    const st = blank('kindle', 'Kindle', shards, braced);
    st.bursts = kindles.map((k) => ({ shard: k.shard, seat: k.seat, count: k.count }));
    const total = kindles.reduce((n, k) => n + k.count, 0);
    const mine = kindles.filter((k) => k.seat === me).reduce((n, k) => n + k.count, 0);
    st.caption =
      `The guilds kindle ${sparksWord(total)} of income into their lanterns` +
      (me !== null && mine > 0 ? `; ${mine} of them are yours` : '') +
      (braces.length ? `. ${braces.length} shard${braces.length === 1 ? ' is' : 's are'} braced behind paper screens.` : '.');
    steps.push(st);
  }

  // 3. Depart.
  const departs = events.filter((e) => e.type === 'depart');
  const clashes = events.filter((e) => e.type === 'clash');
  const clashKey = (from: number, to: number, seat: number): ClashEvent | undefined =>
    clashes.find((c) => (c.a.from === from && c.a.to === to && c.a.seat === seat) || (c.b.from === from && c.b.to === to && c.b.seat === seat));
  if (departs.length) {
    for (const d of departs) {
      const s = shards[d.from];
      if (s) s.sparks = d.originSparksAfter;
    }
    const st = blank('depart', 'Depart', shards, braced);
    st.travellers = departs.map((d) => ({ seat: d.seat, from: d.from, to: d.to, count: d.count, p0: 0, p1: 0.5, fade: false }));
    const moving = departs.reduce((n, d) => n + d.count, 0);
    const mine = departs.filter((d) => d.seat === me);
    st.caption =
      `${departs.length} drift${departs.length === 1 ? '' : 's'} set out at once, carrying ${sparksWord(moving)} along the links` +
      (mine.length ? `. Yours: ${mine.map((d) => `${d.count} toward ${place(d.to)}`).join(', ')}.` : '.');
    steps.push(st);
  }

  // 4. Clash.
  if (clashes.length) {
    const st = blank('clash', 'Clash', shards, braced);
    st.clashes = clashes;
    st.travellers = departs.map((d) => {
      const c = clashKey(d.from, d.to, d.seat);
      const side = c ? (c.a.seat === d.seat && c.a.from === d.from ? c.a : c.b) : null;
      return {
        seat: d.seat,
        from: d.from,
        to: d.to,
        count: side ? side.survivors : d.count,
        p0: 0.5,
        p1: 0.5,
        fade: side !== null && side.survivors === 0,
      };
    });
    st.caption =
      'Border clash: ' +
      list(
        clashes.map((c) => {
          const big = c.a.sent >= c.b.sent ? c.a : c.b;
          const small = big === c.a ? c.b : c.a;
          if (big.sent === small.sent) return `${nameOf(c.a.seat, me)} and ${nameOf(c.b.seat, me)} meet ${big.sent} to ${small.sent} and both are lost`;
          return `${nameOf(big.seat, me)} ${big.sent} meets ${nameOf(small.seat, me)} ${small.sent}; ${big.survivors} travel on`;
        }),
      ) +
      '.';
    st.beats = 1.1;
    steps.push(st);
  }

  // 5-8. Arrive and battle.
  const arrives = events.filter((e) => e.type === 'arrive');
  const rekindles = events.filter((e) => e.type === 'rekindle');
  const battles = events.filter((e) => e.type === 'battle');
  const statuses = events.filter((e) => e.type === 'adrift' || e.type === 'reenter');
  if (arrives.length || battles.length || rekindles.length) {
    for (const a of arrives) {
      if (a.joinsGarrison && a.garrisonAfter !== null) {
        const s = shards[a.shard];
        if (s) s.sparks = a.garrisonAfter;
      }
    }
    for (const b of battles) {
      const s = shards[b.shard];
      if (s) {
        s.owner = b.ownerAfter;
        s.sparks = b.sparksAfter;
      }
    }
    const st = blank('arrive', 'Arrive and battle', shards, braced);
    st.travellers = departs
      .map((d) => {
        const c = clashKey(d.from, d.to, d.seat);
        const side = c ? (c.a.seat === d.seat && c.a.from === d.from ? c.a : c.b) : null;
        return { seat: d.seat, from: d.from, to: d.to, count: side ? side.survivors : d.count, p0: 0.5, p1: 1, fade: false };
      })
      .filter((t) => t.count > 0);
    st.rekindles = rekindles;
    st.battles = battles;
    st.beats = 2.2;
    const taken = battles.filter((b) => b.captured);
    const held = battles.filter((b) => !b.captured && !b.tie);
    const ties = battles.filter((b) => b.tie);
    const parts: string[] = [];
    if (battles.length === 0) parts.push('Every drift joins a friendly garrison. No battles this Tide.');
    else {
      parts.push(
        `${battles.length} battle${battles.length === 1 ? '' : 's'}: ${taken.length} shard${taken.length === 1 ? '' : 's'} change hands, ${held.length} held` +
          (ties.length ? `, ${ties.length} tie${ties.length === 1 ? '' : 's'}` : '') +
          '.',
      );
      const mineTaken = me === null ? [] : taken.filter((b) => b.ownerAfter === me);
      const mineLost = me === null ? [] : taken.filter((b) => b.ownerBefore === me);
      if (mineTaken.length) parts.push(`You took ${mineTaken.map((b) => place(b.shard)).join(', ')}.`);
      if (mineLost.length) parts.push(`You lost ${mineLost.map((b) => place(b.shard)).join(', ')}.`);
    }
    for (const r of rekindles) parts.push(`${nameOf(r.seat, me)} rekindle${r.seat === me ? '' : 's'} ${sparksWord(r.count)} on ${place(r.shard)}.`);
    for (const s of statuses) {
      if (s.type === 'adrift') parts.push(`${s.seat === me ? 'You have' : `${guild(s.seat).name} has`} gone Adrift.`);
      else parts.push(`${s.seat === me ? 'You are' : `${guild(s.seat).name} is`} back on the map.`);
    }
    st.caption = parts.join(' ');
    steps.push(st);
  }

  // 9. Scatter.
  const scatters = events.filter((e) => e.type === 'scatter');
  if (scatters.length) {
    for (const sc of scatters) {
      const s = shards[sc.shard];
      if (s) s.sparks = sc.sparksAfter;
    }
    const st = blank('scatter', 'Scatter', shards, braced);
    st.scatters = scatters;
    const lost = scatters.reduce((n, s) => n + s.lost, 0);
    st.caption = `${sparksWord(lost)} above the cap of ${SPARK_CAP} scatter into the dark.`;
    st.beats = 0.9;
    steps.push(st);
  }

  if (steps.length === 0) {
    const st = blank('kindle', 'A still Tide', shards, braced);
    st.caption = 'Nobody gave orders. The lanterns hold.';
    steps.push(st);
  }
  return steps;
}
