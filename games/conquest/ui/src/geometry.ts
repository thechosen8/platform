// Screen geometry for the board: rotation (own Reach at the bottom), seeded cut-paper shard
// shapes (identical per role so the 8-fold symmetry reads), links, stars and hit radii.
// Positions come from the rules map; nothing here changes the rules.
import { createRng, hashSeed } from '@chosen8/conquest-rules';
import type { MapDef, ShardDef, ShardKind } from '@chosen8/conquest-rules';

/** Half-size of the square viewBox (-VIEW..VIEW). */
export const VIEW = 100;
/** Map radius in viewBox units (rules positions are in -1..1). */
export const MAP_R = 90;

export interface Pt {
  x: number;
  y: number;
}

/** Drawn radius of a shard by kind. */
export function shardRadius(kind: ShardKind): number {
  switch (kind) {
    case 'haven':
      return 8.4;
    case 'wing':
      return 6.6;
    case 'hearth':
      return 7.2;
    case 'gate':
      return 5.9;
    case 'heart':
      return 6.4;
  }
}

/**
 * Display-only radial spacing. The rules place the rings at 0.24 / 0.42 / 0.58 / 0.76 / 0.92 of the
 * map radius, which crowds the inner rings (Gate and Hearth are only 0.16 apart). The board draws
 * each ring at a radius fitted to this map so the closest pair of shards is as far apart as possible
 * for the size of the map; the seeded jitter is kept (softened) and angles and links are unchanged.
 */
const BASE_R: Record<ShardKind, number> = { heart: 0.24, gate: 0.42, hearth: 0.58, wing: 0.76, haven: 0.92 };
const KINDS: ShardKind[] = ['heart', 'gate', 'hearth', 'wing', 'haven'];
const JITTER_KEEP = 0.7;
const ringCache = new Map<number, Record<ShardKind, number>>();

function placeAll(map: MapDef, rings: Record<ShardKind, number>): Array<{ x: number; y: number }> {
  return map.shards.map((d) => {
    const r = Math.hypot(d.x, d.y) || 1;
    const R = rings[d.kind] + (r - BASE_R[d.kind]) * JITTER_KEEP;
    return { x: (d.x / r) * R, y: (d.y / r) * R };
  });
}

function spacingScore(map: MapDef, rings: Record<ShardKind, number>): number {
  const pts = placeAll(map, rings);
  let mn = Infinity;
  let ext = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] as Pt;
    ext = Math.max(ext, Math.hypot(a.x, a.y));
    for (let j = i + 1; j < pts.length; j++) {
      const b = pts[j] as Pt;
      mn = Math.min(mn, Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  return mn / (ext + mn / 2);
}

function fittedRings(map: MapDef, seed: number): Record<ShardKind, number> {
  const hit = ringCache.get(seed);
  if (hit) return hit;
  let cur: Record<ShardKind, number> = { heart: 0.268, gate: 0.472, hearth: 0.672, wing: 0.806, haven: 0.92 };
  let best = spacingScore(map, cur);
  const rng = createRng(hashSeed(seed, 0x51ace));
  for (let it = 0; it < 400; it++) {
    const cand = { ...cur };
    for (const k of KINDS) cand[k] += (rng.next() - 0.5) * 0.02;
    const sc = spacingScore(map, cand);
    if (sc > best) {
      best = sc;
      cur = cand;
    }
  }
  // Keep the outermost ring at 0.92 so the board's size matches the engraved chart.
  const k = 0.92 / cur.haven;
  for (const kind of KINDS) cur[kind] *= k;
  ringCache.set(seed, cur);
  return cur;
}

/** Math-angle rotation (degrees) that puts sector `viewSeat` at the bottom of the screen. */
function rotationDeg(viewSeat: number): number {
  return -90 - 45 * viewSeat;
}

export interface ShardGeom {
  id: number;
  def: ShardDef;
  /** Centre on screen. */
  c: Pt;
  r: number;
  /** Clockwise screen rotation (deg) that points the shape's local "up" outward. */
  rot: number;
  /** Unit vector pointing away from the map centre (screen). */
  out: Pt;
  /** Shape path in local coordinates (centred, unrotated). */
  path: string;
  /** Inner ornament path for havens (inset outline), local. */
  inset: string | null;
  /** Fold line across the paper, local. */
  crease: string;
  /** Radius of the invisible hit circle: half the distance to the nearest shard, so hit areas never overlap. */
  hit: number;
  /** Distance to the nearest other shard centre. */
  nearest: number;
  /** Distance from the centre as a share of MAP_R before stretching (for the Bell sweep timing and ring arcs). */
  dist: number;
}

export interface LinkGeom {
  a: number;
  b: number;
  /** Heartring-to-Heartring links are drawn along the engraved ring. */
  ring: boolean;
}

export interface BoardGeom {
  shards: ShardGeom[];
  links: LinkGeom[];
  stars: Array<{ x: number; y: number; r: number; o: number; tw: boolean }>;
  /** Screen angle (deg, clockwise from +x) of each sector's outward direction. */
  sectorAngle: number[];
  /** Smallest distance between two shard centres (viewBox units). */
  minDist: number;
  /** Half-size of the tightest square that holds every shard's hit area. */
  fitHalf: number;
  /** Radius of the free circle at the centre of the map, inside the Heartring: it touches no shard's hit area. */
  centreR: number;
  /** Horizontal and vertical stretch of the layout (1 = circle). */
  kx: number;
  ky: number;
}

type Role = 'haven' | 'wingL' | 'wingR' | 'hearth' | 'gate' | 'heart';

function roleOf(def: ShardDef): Role {
  if (def.kind === 'wing') return def.side === 'left' ? 'wingL' : 'wingR';
  return def.kind;
}

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

/** A seeded irregular cut-paper polygon (local coords, radius ~r, "up" = outward). */
function cutPaper(seed: number, role: Role, r: number): { pts: Pt[]; crease: string } {
  const roleIdx = ['haven', 'wingL', 'hearth', 'gate', 'heart'].indexOf(role === 'wingR' ? 'wingL' : role);
  const rng = createRng(hashSeed(seed, 0x5a4d, roleIdx));
  let n: number;
  let lo: number;
  let hi: number;
  let jit = 0.75;
  let sx = 1;
  let sy = 1;
  switch (role) {
    case 'haven':
      n = 9;
      lo = 0.78;
      hi = 1.1;
      sx = 1.08;
      sy = 0.94;
      break;
    case 'gate':
      // A cut gem, longer along the radial axis.
      n = 6;
      lo = 0.96;
      hi = 1.02;
      jit = 0;
      sx = 0.84;
      sy = 1.08;
      break;
    case 'heart':
      n = 10;
      lo = 0.9;
      hi = 1.04;
      jit = 0.4;
      break;
    case 'hearth':
      n = 8;
      lo = 0.76;
      hi = 1.1;
      sx = 1.1;
      sy = 0.92;
      break;
    default:
      n = 7 + rng.int(2);
      lo = 0.72;
      hi = 1.12;
      sx = 1.12;
      sy = 0.9;
  }
  const pts: Pt[] = [];
  const offset = rng.next() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const base = (i / n) * Math.PI * 2;
    const a = role === 'gate' ? base - Math.PI / 2 : base + offset + (rng.next() - 0.5) * ((Math.PI * 2) / n) * jit;
    const rr = r * (lo + rng.next() * (hi - lo));
    pts.push({ x: Math.cos(a) * rr * sx, y: Math.sin(a) * rr * sy });
  }
  // Mirror the right wing so the two wings of a Reach read as a pair.
  if (role === 'wingR') for (const p of pts) p.x = -p.x;
  // A faint fold line across the paper, between two roughly opposite corners.
  const i0 = rng.int(n);
  const i1 = (i0 + Math.floor(n / 2) + (rng.next() < 0.5 ? 0 : 1)) % n;
  const p0 = pts[i0] ?? { x: 0, y: 0 };
  const p1 = pts[i1] ?? { x: 0, y: 0 };
  const crease = `M${fmt(p0.x * 0.9)} ${fmt(p0.y * 0.9)}L${fmt(p1.x * 0.9)} ${fmt(p1.y * 0.9)}`;
  return { pts, crease };
}

function toPath(pts: readonly Pt[], scale = 1): string {
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${fmt(p.x * scale)} ${fmt(p.y * scale)}`).join('') + 'Z';
}

/**
 * Build all screen geometry for a map seen from `viewSeat`. `kx` / `ky` stretch the layout into an
 * ellipse that follows the board's aspect ratio (larger screens): shard positions spread out, shard
 * sizes stay the same, so the gain is distance between shards.
 */
export function buildGeometry(map: MapDef, seed: number, viewSeat: number, kx = 1, ky = 1): BoardGeom {
  const theta = (rotationDeg(viewSeat) * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const shapeCache = new Map<Role, { path: string; inset: string | null; crease: string }>();
  const sectorAngle: number[] = [];
  for (let k = 0; k < 8; k++) {
    // Math angle k*45 + theta; screen angle flips the sign (y down).
    sectorAngle.push(-(k * 45 + rotationDeg(viewSeat)));
  }

  const placed = placeAll(map, fittedRings(map, seed));
  const shards: ShardGeom[] = map.shards.map((def) => {
    const pos = placed[def.id] ?? { x: def.x, y: def.y };
    const dx = pos.x;
    const dy = pos.y;
    const ux = MAP_R * (dx * cos - dy * sin);
    const uy = -MAP_R * (dx * sin + dy * cos);
    const x = ux * kx;
    const y = uy * ky;
    const r = shardRadius(def.kind);
    const role = roleOf(def);
    let shape = shapeCache.get(role);
    if (!shape) {
      const { pts, crease } = cutPaper(seed, role, r);
      shape = { path: toPath(pts), inset: role === 'haven' ? toPath(pts, 0.8) : null, crease };
      shapeCache.set(role, shape);
    }
    const len = Math.hypot(x, y) || 1;
    const ulen = Math.hypot(ux, uy) || 1;
    const phi = sectorAngle[def.sector] ?? 0;
    return {
      id: def.id,
      def,
      c: { x, y },
      r,
      rot: phi + 90,
      out: { x: x / len, y: y / len },
      path: shape.path,
      inset: shape.inset,
      crease: shape.crease,
      hit: r + 2,
      nearest: 0,
      dist: ulen / MAP_R,
    };
  });

  // Hit circles: exactly half-way to the nearest neighbour, so two hit areas can touch but never overlap.
  let minDist = Infinity;
  for (const s of shards) {
    let nearest = Infinity;
    for (const o of shards) {
      if (o === s) continue;
      nearest = Math.min(nearest, Math.hypot(o.c.x - s.c.x, o.c.y - s.c.y));
    }
    s.nearest = nearest;
    s.hit = nearest / 2;
    minDist = Math.min(minDist, nearest);
  }

  const links: LinkGeom[] = [];
  for (const def of map.shards) {
    for (const b of def.links) {
      if (b > def.id) links.push({ a: def.id, b, ring: def.kind === 'heart' && map.shards[b]?.kind === 'heart' });
    }
  }

  const rng = createRng(hashSeed(seed, 0x57a75));
  const stars: BoardGeom['stars'] = [];
  const starCount = Math.round(140 * Math.max(1, kx, ky));
  for (let i = 0; i < starCount; i++) {
    const x = (rng.next() * 2 - 1) * VIEW * Math.max(1.6, kx * 1.05);
    const y = (rng.next() * 2 - 1) * VIEW * Math.max(1.05, ky * 1.05);
    const big = rng.next() < 0.08;
    stars.push({ x, y, r: big ? 0.55 + rng.next() * 0.3 : 0.18 + rng.next() * 0.25, o: 0.25 + rng.next() * 0.55, tw: big });
  }
  let fitHalf = 0;
  for (const s of shards) fitHalf = Math.max(fitHalf, Math.abs(s.c.x) + s.hit, Math.abs(s.c.y) + s.hit);
  let centreR = Infinity;
  for (const s of shards) centreR = Math.min(centreR, Math.hypot(s.c.x, s.c.y) - s.hit);
  centreR = Number.isFinite(centreR) ? Math.max(0, centreR - 0.5) : 0;
  return { shards, links, stars, sectorAngle, minDist, fitHalf: fitHalf + 1, centreR, kx, ky };
}

export type Direction = 'up' | 'down' | 'left' | 'right';
/** Unit vector of each arrow direction on screen (y grows downward). */
export const DIRECTIONS: Readonly<Record<Direction, Pt>> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

/** The shard to move to from `from` when an arrow key is pressed: nearest in that direction, within 70 degrees. */
export function neighbourInDirection(geom: BoardGeom, from: number, dir: Direction): number | null {
  const a = geom.shards[from];
  if (!a) return null;
  const d = DIRECTIONS[dir];
  let best: number | null = null;
  let bestScore = Infinity;
  for (const b of geom.shards) {
    if (b.id === from) continue;
    const vx = b.c.x - a.c.x;
    const vy = b.c.y - a.c.y;
    const len = Math.hypot(vx, vy);
    const cosA = (vx * d.x + vy * d.y) / len;
    if (cosA < Math.cos((70 * Math.PI) / 180)) continue;
    const score = len * (1 + 2.5 * (1 - cosA));
    if (score < bestScore) {
      bestScore = score;
      best = b.id;
    }
  }
  return best;
}

/** Point a fraction `t` along the link a->b, stopping at the shard rims. */
export function alongLink(a: ShardGeom, b: ShardGeom, t: number): Pt {
  const dx = b.c.x - a.c.x;
  const dy = b.c.y - a.c.y;
  const len = Math.hypot(dx, dy) || 1;
  const startD = a.r * 0.55;
  const endD = len - b.r * 0.55;
  const d = startD + (endD - startD) * t;
  return { x: a.c.x + (dx / len) * d, y: a.c.y + (dy / len) * d };
}

/** Curved arrow path (quadratic) from a's rim toward b's rim, bowed to one side so opposite drifts don't overlap. */
export function arrowPath(a: ShardGeom, b: ShardGeom): { d: string; mid: Pt; end: Pt; angle: number } {
  const dx = b.c.x - a.c.x;
  const dy = b.c.y - a.c.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const s = { x: a.c.x + ux * (a.r * 0.75), y: a.c.y + uy * (a.r * 0.75) };
  const e = { x: b.c.x - ux * (b.r + 1.4), y: b.c.y - uy * (b.r + 1.4) };
  const bow = Math.min(4, len * 0.14);
  const ctrl = { x: (s.x + e.x) / 2 - uy * bow, y: (s.y + e.y) / 2 + ux * bow };
  const mid = { x: 0.25 * s.x + 0.5 * ctrl.x + 0.25 * e.x, y: 0.25 * s.y + 0.5 * ctrl.y + 0.25 * e.y };
  const angle = (Math.atan2(e.y - ctrl.y, e.x - ctrl.x) * 180) / Math.PI;
  return { d: `M${fmt(s.x)} ${fmt(s.y)}Q${fmt(ctrl.x)} ${fmt(ctrl.y)} ${fmt(e.x)} ${fmt(e.y)}`, mid, end: e, angle };
}

export { fmt };
