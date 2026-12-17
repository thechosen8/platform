// Map generation and map structure helpers.
import { createRng, normaliseSeed } from './rng.ts';
import {
  HEARTRING_BASE,
  HEARTRING_SIZE,
  REACHES,
  REACH_SIZE,
  SHARD_COUNT,
} from './types.ts';
import type { ExtraLink, MapDef, Seat, ShardDef, ShardId, ShardKind } from './types.ts';

/** Offset of each role inside a Reach: id = reach * 5 + offset. */
export const HAVEN = 0;
export const LEFT_WING = 1;
export const RIGHT_WING = 2;
export const HEARTH = 3;
export const GATE = 4;

/** Baseline layout of one sector: radius share and angle offset in degrees (RULES.md, Map). */
const TEMPLATE: ReadonlyArray<{
  kind: ShardKind;
  side: 'left' | 'right' | null;
  radius: number;
  angle: number;
}> = [
  { kind: 'haven', side: null, radius: 0.92, angle: 0 },
  { kind: 'wing', side: 'left', radius: 0.76, angle: -12 },
  { kind: 'wing', side: 'right', radius: 0.76, angle: 12 },
  { kind: 'hearth', side: null, radius: 0.58, angle: 0 },
  { kind: 'gate', side: null, radius: 0.42, angle: 0 },
  { kind: 'heart', side: null, radius: 0.24, angle: 0 },
];

/** Maximum seeded jitter: radius share and degrees. */
const JITTER_RADIUS = 0.02;
const JITTER_ANGLE = 2;

/** Id of the shard with the given role offset in Reach `reach`. */
export function reachShardId(reach: number, offset: number): ShardId {
  return reach * REACH_SIZE + offset;
}

/** Ids of the 5 shards of Reach `reach`: haven, left wing, right wing, hearth, gate. */
export function reachShardIds(reach: number): ShardId[] {
  const base = reach * REACH_SIZE;
  return [base, base + 1, base + 2, base + 3, base + 4];
}

/** Ids of the 8 Heartring shards (40..47). */
export function heartringIds(): ShardId[] {
  const out: ShardId[] = [];
  for (let k = 0; k < HEARTRING_SIZE; k++) out.push(HEARTRING_BASE + k);
  return out;
}

/** Id of Heartring shard k. */
export function heartringId(k: number): ShardId {
  return HEARTRING_BASE + (((k % HEARTRING_SIZE) + HEARTRING_SIZE) % HEARTRING_SIZE);
}

/** True when the shard is on the Heartring. */
export function isHeartring(id: ShardId): boolean {
  return id >= HEARTRING_BASE && id < SHARD_COUNT;
}

/** Reach of a shard, or null for Heartring shards. */
export function reachOf(id: ShardId): number | null {
  return id < HEARTRING_BASE ? Math.floor(id / REACH_SIZE) : null;
}

/** The Haven (starting shard) of a seat. Seat k's home Reach is Reach k. */
export function havenOf(seat: Seat): ShardId {
  return reachShardId(seat, HAVEN);
}

/** The home Reach of a seat (identical to the seat index). */
export function homeReachOf(seat: Seat): number {
  return seat;
}

/** Rotate a shard id by `steps` Reaches (positive = to the next Reach). */
export function rotateShard(id: ShardId, steps: number): ShardId {
  const s = ((steps % REACHES) + REACHES) % REACHES;
  if (id >= HEARTRING_BASE) return HEARTRING_BASE + ((id - HEARTRING_BASE + s) % HEARTRING_SIZE);
  const reach = Math.floor(id / REACH_SIZE);
  return ((reach + s) % REACHES) * REACH_SIZE + (id % REACH_SIZE);
}

/** Rotate a seat by `steps`. */
export function rotateSeat(seat: Seat, steps: number): Seat {
  return (((seat + steps) % REACHES) + REACHES) % REACHES;
}

/** True when shards a and b are linked. */
export function areLinked(map: MapDef, a: ShardId, b: ShardId): boolean {
  const def = map.shards[a];
  return def !== undefined && def.links.includes(b);
}

/**
 * Round a position to 4 decimals. Math.cos and Math.sin may differ in the last digit between
 * runtimes, and a match state must be identical on all of them. Adding 0 turns -0 into 0.
 */
function onGrid(v: number): number {
  return (Math.round(v * 1e4) + 0) / 1e4;
}

/** Build the 48-shard map from a seed: baseline layout, identical seeded jitter in every Reach, optional extra link. */
export function createMap(seed: number): MapDef {
  const rng = createRng(normaliseSeed(seed) ^ 0x5eed0a11);
  const jitter = TEMPLATE.map(() => ({
    dr: (rng.next() * 2 - 1) * JITTER_RADIUS,
    da: (rng.next() * 2 - 1) * JITTER_ANGLE,
  }));
  const roll = rng.int(3);
  const extraLink: ExtraLink = roll === 0 ? 'none' : roll === 1 ? 'wings' : 'haven-hearth';

  const shards: ShardDef[] = [];
  const linkSets: ShardId[][] = [];
  for (let i = 0; i < SHARD_COUNT; i++) linkSets.push([]);
  const link = (a: ShardId, b: ShardId): void => {
    const la = linkSets[a];
    const lb = linkSets[b];
    if (!la || !lb || a === b) return;
    if (!la.includes(b)) la.push(b);
    if (!lb.includes(a)) lb.push(a);
  };

  const place = (id: ShardId, sector: number, role: number, reach: number | null): void => {
    const t = TEMPLATE[role];
    const j = jitter[role];
    if (!t || !j) return;
    const r = t.radius + j.dr;
    const a = ((sector * 45 + t.angle + j.da) * Math.PI) / 180;
    shards[id] = {
      id,
      kind: t.kind,
      side: t.side,
      reach,
      sector,
      x: onGrid(r * Math.cos(a)),
      y: onGrid(r * Math.sin(a)),
      links: [],
    };
  };

  for (let k = 0; k < REACHES; k++) {
    for (let role = 0; role < REACH_SIZE; role++) place(reachShardId(k, role), k, role, k);
    place(heartringId(k), k, 5, null);
  }

  for (let k = 0; k < REACHES; k++) {
    const id = (o: number): ShardId => reachShardId(k, o);
    const next = (k + 1) % REACHES;
    link(id(HAVEN), id(LEFT_WING));
    link(id(HAVEN), id(RIGHT_WING));
    link(id(LEFT_WING), id(HEARTH));
    link(id(RIGHT_WING), id(HEARTH));
    link(id(HEARTH), id(GATE));
    link(id(GATE), heartringId(k));
    link(heartringId(k), heartringId(next));
    link(id(RIGHT_WING), reachShardId(next, LEFT_WING));
    link(id(HEARTH), reachShardId(next, HEARTH));
    if (extraLink === 'wings') link(id(LEFT_WING), id(RIGHT_WING));
    if (extraLink === 'haven-hearth') link(id(HAVEN), id(HEARTH));
  }

  for (let i = 0; i < SHARD_COUNT; i++) {
    const def = shards[i];
    const ls = linkSets[i];
    if (def && ls) def.links = [...ls].sort((a, b) => a - b);
  }
  return { shards, extraLink };
}
