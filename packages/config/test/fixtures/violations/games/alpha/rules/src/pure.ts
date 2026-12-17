// Allowed (T050): arithmetic that agrees on every runtime, and randomness from the source handed in.
export function roll(rng: { int(n: number): number }, now: number): number {
  return Math.floor(Math.sqrt(now)) + rng.int(6) + Math.max(1, 2);
}
