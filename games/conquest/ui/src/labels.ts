// Battle result labels: short worded labels placed by a deterministic non-overlap pass
// with a numbered-marker fallback (T037, spec US3). Pure layout in board (viewBox) units.
// Every full label carries its 1-based battle number and reads
// "<#N> <winner sigil> took|held <loser sigils> · M left", covering neither a shard,
// another label, nor any marker; crowded or non-player (phone) battles fall back to a
// marker showing the winner's sigil (or '=' for a tie) plus its battle number (1..N).
import type { BattleEvent } from '@chosen8/conquest-rules';
import type { BoardGeom, ShardGeom } from './geometry.ts';

export type ChipPart =
  | { kind: 'num'; text: string; x: number }
  | { kind: 'sigil'; seat: number | null; x: number }
  | { kind: 'text'; text: string; x: number; tone: 'verb' | 'left' | 'more' };

export type ChipResult = 'took' | 'held' | 'tie';

export interface ChipLayout {
  /** 1-based battle index matching the ordered battle list (shown on both full labels and markers). */
  index: number;
  battle: BattleEvent;
  /** Full worded label (true) or numbered marker fallback (false). */
  full: boolean;
  /** The battle involves the viewing player. */
  mine: boolean;
  result: ChipResult;
  /** Seat of the winner (null for a neutral winner or a tie). */
  winner: number | null;
  /** Centre, in board units. */
  x: number;
  y: number;
  /** Unscaled size of the full label (board units). */
  w: number;
  h: number;
  scale: number;
  parts: ChipPart[];
  /** Thin line back to the shard when the label had to move away from it. */
  leader: { x1: number; y1: number; x2: number; y2: number } | null;
}

export type BattleLabelLayout = ChipLayout;

export const CHIP_H = 6.6;
export const CHIP_FONT = 3.5;
const PAD = 2.1;
const SIG = 5.0;
const GAP = 0.9;
const CHAR = CHIP_FONT * 0.42;
/** Marker radius (unscaled); diamond (took) reaches MARKER_DIAMOND_R, and badge sits at top-right rim inside MARKER_COLLISION_R. */
export const MARKER_R = 3.0;
export const MARKER_DIAMOND_R = MARKER_R + 0.55;
export const MARKER_BADGE_R = 2.1;
export const MARKER_BADGE_OFFSET = MARKER_R * 0.72;
export const MARKER_COLLISION_R = MARKER_R + 2.3;

const textW = (t: string): number => t.length * CHAR;

export function chipResult(b: BattleEvent): ChipResult {
  if (b.tie) return 'tie';
  return b.captured ? 'took' : 'held';
}

/** Deterministic priority order for battles (player's battles first, then captures, then force count, then shard id). */
export function orderBattles(battles: readonly BattleEvent[], me: number | null): BattleEvent[] {
  const involves = (b: BattleEvent): boolean => me !== null && b.forces.some((f) => f.seat === me);
  return [...battles].sort((a, b) => {
    const m = Number(involves(b)) - Number(involves(a));
    if (m) return m;
    const c = Number(b.captured) - Number(a.captured);
    if (c) return c;
    const f = b.forces.length - a.forces.length;
    if (f) return f;
    return a.shard - b.shard;
  });
}

/** The pieces of a full label, laid out left to right from x = 0. */
export function chipParts(b: BattleEvent, index: number): { parts: ChipPart[]; w: number } {
  const parts: ChipPart[] = [];
  let x = PAD;
  const numText = String(index);
  parts.push({ kind: 'num', text: numText, x });
  x += textW(numText) + GAP + 0.4;

  const sig = (seat: number | null): void => {
    parts.push({ kind: 'sigil', seat, x: x + SIG / 2 });
    x += SIG;
  };
  const txt = (text: string, tone: 'verb' | 'left' | 'more'): void => {
    x += GAP;
    parts.push({ kind: 'text', text, x, tone });
    x += textW(text);
  };
  if (b.tie) {
    const tied = b.forces.filter((f) => f.result === 'tied');
    for (const f of tied.slice(0, 3)) sig(f.seat);
    if (tied.length > 3) txt(`+${tied.length - 3}`, 'more');
    txt('tie', 'verb');
    txt(b.ownerTied ? '· goes Dim' : `· ${b.sparksAfter} left`, 'left');
  } else {
    const w = b.winner === null ? null : (b.forces[b.winner] ?? null);
    sig(w?.seat ?? null);
    txt(b.captured ? 'took' : 'held', 'verb');
    x += GAP;
    const losers = b.forces.filter((_, i) => i !== b.winner);
    for (const f of losers.slice(0, 3)) sig(f.seat);
    if (losers.length > 3) txt(`+${losers.length - 3}`, 'more');
    txt(`· ${b.sparksAfter} left`, 'left');
  }
  x += PAD;
  return { parts, w: x };
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Circle {
  x: number;
  y: number;
  r: number;
}

function rectHitsCircle(r: Rect, c: Circle): boolean {
  const nx = Math.max(r.x0, Math.min(c.x, r.x1));
  const ny = Math.max(r.y0, Math.min(c.y, r.y1));
  return (nx - c.x) ** 2 + (ny - c.y) ** 2 < c.r * c.r;
}
function rectsOverlap(a: Rect, b: Rect, m: number): boolean {
  return a.x0 < b.x1 + m && b.x0 < a.x1 + m && a.y0 < b.y1 + m && b.y0 < a.y1 + m;
}

/** Where a shard's numbered marker sits: on its upper-right rim. */
export function markerPos(s: ShardGeom): { x: number; y: number } {
  return { x: s.c.x + s.r * 0.78, y: s.c.y - s.r * 0.78 };
}

export interface ChipOptions {
  me: number | null;
  /** Show full labels only for the player's battles (phones). */
  compactOthers: boolean;
  /** Scale applied to labels and markers so their text stays readable on small boards. */
  scale: number;
  /** Half-width and half-height of the visible board (labels stay inside it). */
  halfX: number;
  halfY: number;
}

export function layoutBattleLabels(geom: BoardGeom, battles: readonly BattleEvent[], o: ChipOptions): ChipLayout[] {
  const involves = (b: BattleEvent): boolean => o.me !== null && b.forces.some((f) => f.seat === o.me);
  const order = orderBattles(battles, o.me);
  const indexByShard = new Map<number, number>(order.map((b, i) => [b.shard, i + 1]));
  const shardCircles: Circle[] = geom.shards.map((s) => ({ x: s.c.x, y: s.c.y, r: s.r * 0.92 }));
  const placedFull: Array<{ layout: ChipLayout; rect: Rect }> = [];
  const markers: Circle[] = [];
  const placedMarkers: Array<{ mx: number; my: number; mr: number; bx: number; by: number; br: number }> = [];
  const markerLayouts: ChipLayout[] = [];

  const base = (b: BattleEvent): Omit<ChipLayout, 'full' | 'x' | 'y' | 'leader'> => {
    const index = indexByShard.get(b.shard) ?? 1;
    const { parts, w } = chipParts(b, index);
    const winner = b.tie || b.winner === null ? null : (b.forces[b.winner]?.seat ?? null);
    return {
      index,
      battle: b,
      mine: involves(b),
      result: chipResult(b),
      winner,
      w,
      h: CHIP_H,
      scale: o.scale,
      parts,
    };
  };

  const markerCircleOf = (
    b: BattleEvent,
  ): {
    p: { x: number; y: number };
    circle: Circle;
    placed: { mx: number; my: number; mr: number; bx: number; by: number; br: number };
  } => {
    const s = geom.shards[b.shard] as ShardGeom;
    const badgeDx = MARKER_BADGE_OFFSET * o.scale;
    const badgeDy = -MARKER_BADGE_OFFSET * o.scale;
    const mr = (chipResult(b) === 'took' ? MARKER_DIAMOND_R : MARKER_R) * o.scale;
    const br = MARKER_BADGE_R * o.scale;
    let best = markerPos(s);
    let bestHard = -Infinity;
    let bestTotal = -Infinity;
    const angles = Array.from({ length: 24 }, (_, i) => -Math.PI / 4 + (i * Math.PI) / 12);
    searchMarker: for (const mult of [1.05, 1.25, 1.48, 1.75]) {
      const dist = s.r * mult;
      for (const a of angles) {
        const mx = s.c.x + Math.cos(a) * dist;
        const my = s.c.y + Math.sin(a) * dist;
        const bx = mx + badgeDx;
        const by = my + badgeDy;
        let hardClear = Math.min(
          o.halfX - 0.5 - (mx + mr),
          mx - mr + o.halfX - 0.5,
          o.halfY - 0.5 - (my + mr),
          my - mr + o.halfY - 0.5,
          o.halfX - 0.5 - (bx + br),
          bx - br + o.halfX - 0.5,
          o.halfY - 0.5 - (by + br),
          by - br + o.halfY - 0.5,
        );
        let ownClear = Infinity;
        for (const other of geom.shards) {
          if (other.id === s.id) {
            ownClear = Math.min(
              ownClear,
              Math.hypot(bx - s.c.x, by - s.c.y) - (br + s.r * 0.55),
              Math.hypot(mx - s.c.x, my - s.c.y) - (mr + s.r * 0.45),
            );
          } else {
            hardClear = Math.min(
              hardClear,
              Math.hypot(bx - other.c.x, by - other.c.y) - (br + other.r * 0.8),
              Math.hypot(mx - other.c.x, my - other.c.y) - (mr + other.r * 0.72),
            );
          }
        }
        for (const pm of placedMarkers) {
          hardClear = Math.min(
            hardClear,
            Math.hypot(mx - pm.mx, my - pm.my) - (mr + pm.mr),
            Math.hypot(mx - pm.bx, my - pm.by) - (mr + pm.br),
            Math.hypot(bx - pm.mx, by - pm.my) - (br + pm.mr),
            Math.hypot(bx - pm.bx, by - pm.by) - (br + pm.br),
          );
        }
        // Treat board bounds, other shards' spark numbers, and placed markers as hard limits;
        // give way on own-shard margin only when no spot clears everything.
        const hardScore = Math.min(hardClear, 0);
        const totalScore = Math.min(hardClear, ownClear);
        if (hardScore > bestHard + 1e-6 || (Math.abs(hardScore - bestHard) <= 1e-6 && totalScore > bestTotal)) {
          bestHard = hardScore;
          bestTotal = totalScore;
          best = { x: mx, y: my };
        }
        if (hardClear >= 0 && ownClear >= 0) break searchMarker;
      }
    }
    return {
      p: best,
      circle: { x: best.x, y: best.y, r: MARKER_COLLISION_R * o.scale },
      placed: { mx: best.x, my: best.y, mr, bx: best.x + badgeDx, by: best.y + badgeDy, br },
    };
  };

  const demoteToMarker = (initial: BattleEvent): void => {
    const queue: BattleEvent[] = [initial];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const { p, circle, placed } = markerCircleOf(cur);
      markers.push(circle);
      placedMarkers.push(placed);
      markerLayouts.push({ ...base(cur), full: false, x: p.x, y: p.y, leader: null });
      const keep: typeof placedFull = [];
      for (const item of placedFull) {
        if (rectHitsCircle(item.rect, circle)) queue.push(item.layout.battle);
        else keep.push(item);
      }
      placedFull.length = 0;
      placedFull.push(...keep);
    }
  };

  // Pre-assigned markers first (compactOthers on phone): full labels route around them.
  const wantFull = order.filter((b) => !o.compactOthers || involves(b));
  for (const b of order) if (!wantFull.includes(b)) demoteToMarker(b);

  for (const b of wantFull) {
    const s = geom.shards[b.shard] as ShardGeom;
    const info = base(b);
    const W = info.w * o.scale;
    const Hh = info.h * o.scale;
    const rr = s.r * 0.92 + 0.6;
    let spot: { x: number; y: number; k: number; rect: Rect } | null = null;
    search: for (const k of [0, 3.5, 7.5, 12]) {
      const d = rr + k;
      const dd = d * 0.71;
      const cands: Array<[number, number]> = [
        [0, d + Hh / 2],
        [0, -(d + Hh / 2)],
        [d + W / 2, 0],
        [-(d + W / 2), 0],
        [dd + W / 2 - 1, dd + Hh / 2],
        [-(dd + W / 2 - 1), dd + Hh / 2],
        [dd + W / 2 - 1, -(dd + Hh / 2)],
        [-(dd + W / 2 - 1), -(dd + Hh / 2)],
      ];
      for (const [dx, dy] of cands) {
        const x = s.c.x + dx;
        const y = s.c.y + dy;
        const r: Rect = { x0: x - W / 2, y0: y - Hh / 2, x1: x + W / 2, y1: y + Hh / 2 };
        if (r.x0 < -o.halfX + 0.5 || r.x1 > o.halfX - 0.5 || r.y0 < -o.halfY + 0.5 || r.y1 > o.halfY - 0.5) continue;
        if (shardCircles.some((c) => rectHitsCircle(r, c))) continue;
        if (markers.some((c) => rectHitsCircle(r, c))) continue;
        if (placedFull.some((p) => rectsOverlap(r, p.rect, 0.7))) continue;
        spot = { x, y, k, rect: r };
        break search;
      }
    }
    if (!spot) {
      demoteToMarker(b);
      continue;
    }
    let leader: ChipLayout['leader'] = null;
    if (spot.k > 0) {
      const vx = spot.x - s.c.x;
      const vy = spot.y - s.c.y;
      const len = Math.hypot(vx, vy) || 1;
      leader = {
        x1: s.c.x + (vx / len) * s.r,
        y1: s.c.y + (vy / len) * s.r,
        x2: spot.x - (vx / len) * Math.min(W, Hh) * 0.45,
        y2: spot.y - (vy / len) * Math.min(W, Hh) * 0.45,
      };
    }
    placedFull.push({ layout: { ...info, full: true, x: spot.x, y: spot.y, leader }, rect: spot.rect });
  }

  return [...markerLayouts, ...placedFull.map((p) => p.layout)].sort((a, b) => a.index - b.index);
}
