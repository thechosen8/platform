// Small seeded RNG (mulberry32) and a seed hash. No globals.

/** A seeded pseudo-random generator. */
export interface Rng {
  /** Next float in [0, 1). */
  next(): number;
  /** Next integer in [0, n). */
  int(n: number): number;
}

/** Normalise any number to a uint32 seed. */
export function normaliseSeed(seed: number): number {
  if (!Number.isFinite(seed)) return 0;
  return Math.trunc(seed) >>> 0;
}

/** Mix several integers into one uint32 seed (e.g. hashSeed(matchSeed, tide, seat)). */
export function hashSeed(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ (normaliseSeed(p) & 0xffff), 0x01000193);
    h = Math.imul(h ^ (normaliseSeed(p) >>> 16), 0x01000193);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

/** Create a mulberry32 generator from a seed. */
export function createRng(seed: number): Rng {
  let a = normaliseSeed(seed);
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number): number => Math.floor(next() * n),
  };
}
