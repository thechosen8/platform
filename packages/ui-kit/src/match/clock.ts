// The clock a match page shows (contracts/realtime-protocol.md section 7, "Clock display"; research R7).
//
// Every deadline in a payload is epoch milliseconds on the server's clock, and a device's clock can be
// wrong by minutes (spec FR-015). The client therefore never compares a deadline with its own time: it
// keeps an estimate of `server time − local time` and shows `dueAt − (local time + offset)`.
//
// One sample comes from each `pong`: the client sent `ping { t0 }` at local time `t0`, the answer came
// back at local time `t1` with the server's `now`, so the round trip took `rtt = t1 − t0` and, with the
// two legs taken as equal, the server's clock read `now + rtt / 2` at `t1`:
//
//     offset = now + rtt / 2 − t1
//
// The estimate is the mean of the last five samples. This file holds no timer and reads no clock of its
// own: the caller hands in every time, so the arithmetic is tested as written.

/** The client sends `ping` this often (section 7, liveness). */
export const PING_INTERVAL_MS = 20_000;
/** The estimate is smoothed over this many samples (section 7). */
export const OFFSET_SAMPLES = 5;

export interface PongSample {
  /** Local time when the `ping` was sent: the `t0` the `pong` echoed. */
  readonly t0: number;
  /** Local time when the `pong` arrived, on the same clock as `t0`. */
  readonly t1: number;
  /** The `now` of the `pong`'s envelope: the server's time when it answered. */
  readonly serverNow: number;
}

/** The offset one `pong` gives: server time minus local time, in milliseconds. */
export function offsetOf(sample: PongSample): number {
  const rtt = Math.max(0, sample.t1 - sample.t0);
  return sample.serverNow + rtt / 2 - sample.t1;
}

export interface ClockEstimate {
  /** Takes the sample of one `pong`. Only the last `OFFSET_SAMPLES` count. */
  addSample(sample: PongSample): void;
  /**
   * A first guess before any `pong`: a server message with this `now` arrived at this local time. It
   * ignores the time the message travelled, so it is used only until the first sample is in.
   */
  hint(serverNow: number, localNow: number): void;
  /** Server time minus local time, in milliseconds; 0 while nothing is known. */
  offset(): number;
  /** How many samples the estimate rests on (0 to `OFFSET_SAMPLES`). */
  sampleCount(): number;
  /** The server's time at this local time. */
  serverTime(localNow: number): number;
  /** Milliseconds until `dueAt` (a time on the server's clock) at this local time; negative once it has passed. */
  remaining(dueAt: number, localNow: number): number;
  /** Forgets everything: for a connection to another server. */
  reset(): void;
}

export function createClockEstimate(): ClockEstimate {
  let samples: number[] = [];
  let guess: number | null = null;

  function offset(): number {
    if (samples.length === 0) return guess ?? 0;
    return samples.reduce((sum, value) => sum + value, 0) / samples.length;
  }

  return {
    addSample(sample) {
      if (!Number.isFinite(sample.t0) || !Number.isFinite(sample.t1) || !Number.isFinite(sample.serverNow)) return;
      samples = [...samples, offsetOf(sample)].slice(-OFFSET_SAMPLES);
    },
    hint(serverNow, localNow) {
      if (Number.isFinite(serverNow) && Number.isFinite(localNow)) guess = serverNow - localNow;
    },
    offset,
    sampleCount: () => samples.length,
    serverTime: (localNow) => localNow + offset(),
    remaining: (dueAt, localNow) => dueAt - (localNow + offset()),
    reset() {
      samples = [];
      guess = null;
    },
  };
}

/**
 * A remaining time as a reader sees it: whole seconds, rounded up so that the clock shows 0:00 only
 * once the time is gone, as `m:ss`. Never negative.
 */
export function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The same time in words, for a screen reader: "1 minute 5 seconds", "12 seconds". */
export function spokenRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const parts: string[] = [];
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (rest > 0 || minutes === 0) parts.push(`${rest} ${rest === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}
