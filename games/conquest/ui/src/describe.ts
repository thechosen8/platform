// Human words for shards, guilds and events. Pure; used by the board labels, the tray,
// the playback captions and the "what happened to you" list.
import type { BattleEvent, BellEvent, BellScore, MapDef, RuleParams, ShardState, TideEvent } from '@chosen8/conquest-rules';
import { guild } from './guilds.ts';

export function roleName(map: MapDef, id: number): string {
  const def = map.shards[id];
  if (!def) return 'shard';
  switch (def.kind) {
    case 'haven':
      return 'Haven';
    case 'wing':
      return def.side === 'left' ? 'Left wing' : 'Right wing';
    case 'hearth':
      return 'Hearth';
    case 'gate':
      return 'Gate';
    case 'heart':
      return 'Heartring';
  }
}

/** Short place name, e.g. "your Gate", "Emberwick Haven", "the Heartring by Mossglow". */
export function placeName(map: MapDef, id: number, me: number | null): string {
  const def = map.shards[id];
  if (!def) return 'a shard';
  if (def.kind === 'heart') {
    return def.sector === me ? 'your Heartring shard' : `the Heartring by ${guild(def.sector).name}`;
  }
  const role = roleName(map, id);
  if (def.reach === me) return `your ${role}`;
  return `${guild(def.reach ?? 0).name} ${role}`;
}

/** "a", "a and b", "a, b and c". */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function sparksWord(n: number): string {
  return `${n} spark${n === 1 ? '' : 's'}`;
}

export function guildName(seat: number | null, me: number | null): string {
  if (seat === null) return 'the neutral shard';
  return seat === me ? 'you' : guild(seat).name;
}

export interface ShardPendingOrders {
  /** Sparks of a planned Kindle on this shard. */
  kindle?: number;
  /**
   * True when the sparks passed to the label already contain the planned Kindle, as the board's
   * preview numeral does during planning. The label then says the sparks on the shard now.
   */
  kindleIncluded?: boolean;
  braced?: boolean;
  driftsOut?: number;
  /** A Rekindle is planned on this shard. */
  rekindle?: boolean;
}

/**
 * Accessible label: owner, the sparks on the shard now, Dim, role, Reach, link count and any pending
 * orders. A planned Kindle is said once, with the total it makes: "5 sparks, ..., kindling +2 to make 7".
 */
export function shardLabel(
  map: MapDef,
  id: number,
  s: ShardState,
  me: number | null,
  pending?: ShardPendingOrders,
): string {
  const def = map.shards[id];
  const who = s.owner === null ? 'Neutral shard' : s.owner === me ? 'Your shard' : `${guild(s.owner).name} shard`;
  const role = roleName(map, id);
  let where = '';
  if (def?.kind === 'heart') where = def.sector === me ? ', beside your Reach' : `, beside the ${guild(def.sector).name} Reach`;
  else if (def && def.reach !== me) where = ` of the ${guild(def.reach ?? 0).name} Reach`;
  const kindle = Math.max(0, pending?.kindle ?? 0);
  const now = pending?.kindleIncluded ? Math.max(0, s.sparks - kindle) : s.sparks;
  const dim = s.owner !== null && now === 0 ? ', Dim' : '';
  const linkCount = def?.links.length ?? 0;
  const links = linkCount > 0 ? `, ${linkCount} link${linkCount === 1 ? '' : 's'}` : '';
  const orders: string[] = [];
  if (kindle) orders.push(`kindling +${kindle} to make ${now + kindle}`);
  if (pending?.braced) orders.push('braced');
  if (pending?.driftsOut) orders.push(`${pending.driftsOut} drift${pending.driftsOut === 1 ? '' : 's'} planned`);
  if (pending?.rekindle) orders.push('rekindling here');
  const pendingText = orders.length ? `, ${orders.join(', ')}` : '';
  return `${who}, ${sparksWord(now)}${dim}, ${role}${where}${links}${pendingText}`;
}

export type RecapTone = 'gain' | 'loss' | 'hold' | 'tie' | 'info';
export interface RecapShardLink {
  id: number;
  label: string;
}
export interface RecapLine {
  tone: RecapTone;
  text: string;
  /** Primary shard on the map that this line refers to (for click/keyboard spotlight). */
  shard?: number;
  /** All shards referenced by this line, each linkable on the map. */
  shards?: RecapShardLink[];
}

function linkOf(map: MapDef, id: number, me: number | null): RecapShardLink {
  return { id, label: placeName(map, id, me) };
}

/** What happened to `me` during one Tide, from the event stream. */
export function recapFor(
  map: MapDef,
  events: readonly TideEvent[],
  me: number,
  shardsAfter?: readonly ShardState[],
): RecapLine[] {
  const out: RecapLine[] = [];
  const place = (id: number): string => placeName(map, id, me);
  for (const e of events) {
    if (e.type === 'clash' && (e.a.seat === me || e.b.seat === me)) {
      const mine = e.a.seat === me ? e.a : e.b;
      const theirs = e.a.seat === me ? e.b : e.a;
      out.push({
        tone: mine.survivors > 0 ? 'info' : 'loss',
        shard: mine.to,
        shards: [linkOf(map, mine.from, me), linkOf(map, mine.to, me)],
        text: `Your ${mine.sent} met ${guild(theirs.seat).name}'s ${theirs.sent} between ${place(mine.from)} and ${place(mine.to)}: ${
          mine.survivors > 0 ? `${mine.survivors} travelled on` : 'none of yours got through'
        }.`,
      });
    }
    if (e.type === 'battle') out.push(...battleLines(map, e, me));
    if (e.type === 'scatter' && shardsAfter?.[e.shard]?.owner === me) {
      out.push({
        tone: 'loss',
        shard: e.shard,
        shards: [linkOf(map, e.shard, me)],
        text: `Scatter on ${place(e.shard)}: ${sparksWord(e.lost)} lost above the cap (${e.sparksAfter} kept).`,
      });
    }
    if (e.type === 'adrift' && e.seat === me) {
      const lostBattles = events.filter((ev): ev is BattleEvent => ev.type === 'battle' && ev.ownerBefore === me && ev.captured);
      const lastLost = lostBattles[lostBattles.length - 1];
      out.push({
        tone: 'loss',
        ...(lastLost ? { shard: lastLost.shard, shards: [linkOf(map, lastLost.shard, me)] } : {}),
        text: 'You lost your last shard and are Adrift.',
      });
    }
    if (e.type === 'reenter' && e.seat === me) {
      const rekindled = events.find((ev) => ev.type === 'rekindle' && ev.seat === me);
      out.push({
        tone: 'gain',
        ...(rekindled && rekindled.type === 'rekindle' ? { shard: rekindled.shard, shards: [linkOf(map, rekindled.shard, me)] } : {}),
        text: 'Your Rekindle took hold: you are back on the map.',
      });
    }
  }
  return out;
}

function battleLines(map: MapDef, b: BattleEvent, me: number): RecapLine[] {
  const place = placeName(map, b.shard, me);
  const meIdx = b.forces.findIndex((f) => f.seat === me);
  if (meIdx < 0) return [];
  const mine = b.forces[meIdx];
  if (!mine) return [];
  const others = b.forces.filter((_, i) => i !== meIdx);
  const otherNames = others
    .map((f) => (f.seat === null ? 'the neutral garrison' : guild(f.seat).name))
    .join(' and ');
  const link = [linkOf(map, b.shard, me)];
  if (mine.role === 'defender') {
    if (b.tie) {
      return [{ tone: 'tie', shard: b.shard, shards: link, text: b.ownerTied ? `Tie at ${place}: you held it, but it went Dim.` : `Tie at ${place} between attackers: your garrison held untouched.` }];
    }
    if (b.captured) {
      const winner = b.ownerAfter === null ? 'Someone' : guild(b.ownerAfter).name;
      return [{ tone: 'loss', shard: b.shard, shards: link, text: `${winner} took ${place} from you.` }];
    }
    return [{ tone: 'hold', shard: b.shard, shards: link, text: `You held ${place} against ${otherNames}, keeping ${b.sparksAfter}.` }];
  }
  if (b.tie) {
    if (mine.result === 'tied') {
      const tiedOthers = b.forces
        .filter((f, i) => i !== meIdx && f.result === 'tied')
        .map((f) => (f.seat === null ? 'the neutral garrison' : guild(f.seat).name))
        .join(' and ');
      return [{ tone: 'tie', shard: b.shard, shards: link, text: `Your attack on ${place} tied with ${tiedOthers}; every attacker was lost.` }];
    }
    return [{ tone: 'loss', shard: b.shard, shards: link, text: `Your ${mine.sparks} at ${place} were lost in a tie between others.` }];
  }
  if (b.ownerAfter === me) {
    const from = b.ownerBefore === null ? '' : ` from ${guild(b.ownerBefore).name}`;
    return [{ tone: 'gain', shard: b.shard, shards: link, text: `You took ${place}${from}, keeping ${b.sparksAfter}.` }];
  }
  return [{ tone: 'loss', shard: b.shard, shards: link, text: `Your ${mine.sparks} failed against ${place} (strength ${maxOther(b, meIdx)}).` }];
}

function maxOther(b: BattleEvent, skip: number): number {
  let m = 0;
  b.forces.forEach((f, i) => {
    if (i !== skip) m = Math.max(m, f.strength);
  });
  return m;
}

function forceName(seat: number | null, me: number | null): string {
  if (seat === null) return 'the neutral garrison';
  return seat === me ? 'you' : guild(seat).name;
}

function strengthWords(f: BattleEvent['forces'][number]): string {
  if (f.role === 'attacker') return `${f.strength}`;
  const parts = [`${sparksWord(f.sparks)}`, `+${f.footing} Footing`];
  if (f.braceBonus) parts.push(`+${f.braceBonus} Brace`);
  return `${f.strength} (${parts.join(' ')})`;
}

/** One full sentence describing a battle, for the chip popover and the battle list. */
export function battleSentence(map: MapDef, b: BattleEvent, me: number | null): string {
  const place = placeName(map, b.shard, me);
  const told = (list: typeof b.forces) => list.map((f) => `${forceName(f.seat, me)} ${strengthWords(f)}`).join(' against ');
  if (b.tie) {
    const forces = capitalise(told(b.forces));
    const tail = b.ownerTied ? 'the owner keeps it but goes Dim' : 'the garrison is untouched';
    return `Tie at ${place}: ${forces}. The top forces cancel out, every attacker is lost and ${tail}.`;
  }
  const winner = b.winner === null ? null : b.forces[b.winner];
  // The winner's force first, so the numbers read in the order of the sentence.
  const forces = told(winner ? [winner, ...b.forces.filter((f) => f !== winner)] : b.forces);
  const who = capitalise(forceName(winner?.seat ?? null, me));
  const verb = b.captured ? 'took' : 'held';
  const from = b.captured && b.ownerBefore !== null ? ` from ${forceName(b.ownerBefore, me)}` : b.captured ? ' from the neutral garrison' : '';
  const capped = b.defenderCapped ? ' (a defender never gains sparks)' : '';
  return `${who} ${verb} ${place}${from}: ${forces}. ${sparksWord(b.sparksAfter)} remain${b.sparksAfter === 1 ? 's' : ''}${capped}.`;
}

/** Short words for a chip: verb and sparks left. */
export function battleVerb(b: BattleEvent): string {
  if (b.tie) return b.ownerTied ? 'tie, dims' : 'tie';
  return b.captured ? 'took' : 'held';
}

/** Name of a Reach by its home guild. */
export function reachName(reach: number, me: number | null): string {
  return reach === me ? 'your Reach' : `the ${guild(reach).name} Reach`;
}

/** Bell breakdown for the scoreboard: lit shards, bonuses, Dim shards and any unlit Reach. */
export function bellBreakdown(sc: BellScore, me: number | null): string {
  const parts = [`${sc.scoringShards} lit`];
  if (sc.heartringGlow) parts.push(`+${sc.heartringGlow} Heartring`);
  if (sc.reachGlow) parts.push(`+${sc.reachGlow} Reach`);
  let out = parts.join(' ');
  if (sc.dimShards) out += ` · ${sc.dimShards} Dim`;
  if (sc.unlitReaches.length) out += ` · ${capitalise(sc.unlitReaches.map((r) => reachName(r, me)).join(', '))} unlit, no bonus`;
  return out;
}

/** What the Bell meant for `me`: score, Dim shards, an unlit Reach and the Toll (each linked to its shard(s)). */
export function bellRecap(
  map: MapDef,
  ev: BellEvent,
  me: number,
  p: RuleParams,
  shardsAfter?: readonly ShardState[],
): RecapLine[] {
  const sc = ev.scores[me];
  const out: RecapLine[] = [];
  if (!sc) return out;
  const mult = sc.multiplier !== 1 ? `, counted ×${sc.multiplier}: ${sc.glow}` : '';
  out.push({ tone: 'gain', text: `Bell ${ev.bell}: you scored ${sc.subtotal} Glow from ${sc.scoringShards} lit shard${sc.scoringShards === 1 ? '' : 's'}${mult}.` });

  // Shards that were already Dim before the Toll (owned by `me`, sparks === 0, not dimmed by this Toll).
  const tolledIds = new Set(ev.toll.filter((t) => t.owner === me).map((t) => t.shard));
  const preDimIds = shardsAfter
    ? shardsAfter
        .map((s, id) => ({ s, id }))
        .filter(({ s, id }) => s.owner === me && s.sparks === 0 && !tolledIds.has(id))
        .map(({ id }) => id)
    : [];

  if (sc.dimShards) {
    const links = preDimIds.map((id) => linkOf(map, id, me));
    out.push({
      tone: 'loss',
      ...(links[0] ? { shard: links[0].id, shards: links } : {}),
      text: `${sc.dimShards} of your shards ${sc.dimShards === 1 ? 'was' : 'were'} Dim and scored nothing.`,
    });
  }
  for (const r of sc.unlitReaches) {
    const reachDimIds = preDimIds.filter((id) => map.shards[id]?.reach === r);
    const links = reachDimIds.map((id) => linkOf(map, id, me));
    out.push({
      tone: 'loss',
      ...(links[0] ? { shard: links[0].id, shards: links } : {}),
      text: `You hold all of ${reachName(r, me)}, but a Dim shard cost its +${p.reachGlowBonus} bonus.`,
    });
  }
  const mine = ev.toll.filter((t) => t.owner === me);
  const dimmed = mine.filter((t) => t.dimmed);
  if (mine.length) {
    const chosen = dimmed.length ? dimmed : mine;
    const linkedEntries = chosen.length <= 4 ? chosen : [];
    const links = linkedEntries.map((t) => linkOf(map, t.shard, me));
    out.push({
      tone: dimmed.length ? 'loss' : 'info',
      ...(links[0] ? { shard: links[0].id, shards: links } : {}),
      text: `The Toll took ${sparksWord(mine.reduce((n, t) => n + t.lost, 0))} from your ${mine.length} lit shard${mine.length === 1 ? '' : 's'}${dimmed.length ? `; ${joinList(dimmed.map((t) => placeName(map, t.shard, me)))} went Dim` : ''}.`,
    });
  }
  return out;
}
