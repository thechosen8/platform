// The two things a rules function must never read, pinned: the clock and the runtime's own random
// numbers. The kit plays every match with both replaced by stated values, so a game that reads them
// behaves the same in every run but the one the determinism property makes with other values.
// Nothing here reads the real clock.

export interface Ambient {
  now: number;            // what `Date.now()` and `new Date()` give
  random: () => number;   // what `Math.random()` gives
}

const RealDate = Date;

/** A stand-in for `Date` whose present moment is `now`. Dates built from arguments are the real ones. */
function pinnedDate(now: number): DateConstructor {
  function Pinned(this: unknown, ...args: unknown[]): unknown {
    if (new.target === undefined) return new RealDate(now).toString();
    return args.length === 0 ? new RealDate(now) : new RealDate(...(args as [number]));
  }
  Pinned.prototype = RealDate.prototype;
  Pinned.now = (): number => now;
  Pinned.parse = RealDate.parse;
  Pinned.UTC = RealDate.UTC;
  return Pinned as unknown as DateConstructor;
}

/**
 * Runs `run` with the clock and `Math.random` pinned, and puts both back afterwards, also when
 * `run` throws. `run` must be synchronous: nothing else may run while the globals are replaced.
 */
export function withAmbient<T>(ambient: Ambient, run: () => T): T {
  const scope = globalThis as { Date: DateConstructor };
  const date = scope.Date;
  const random = Math.random;
  scope.Date = pinnedDate(ambient.now);
  Math.random = ambient.random;
  try {
    return run();
  } finally {
    scope.Date = date;
    Math.random = random;
  }
}
