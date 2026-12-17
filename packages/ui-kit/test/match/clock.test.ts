// T030: the clock offset estimate (spec FR-015, SC-006; contracts/realtime-protocol.md section 7).
import { describe, expect, it } from 'vitest';
import { OFFSET_SAMPLES, createClockEstimate, formatRemaining, offsetOf, spokenRemaining } from '../../src/match/clock.ts';

const TEN_MINUTES = 10 * 60 * 1000;
const SERVER_START = 1_800_000_000_000;

/** A small seeded generator, so a failing run can be repeated. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/**
 * One `ping` and its `pong` between a device whose clock reads `server time + skew` and the server:
 * the frame takes `up` ms to the server and the answer `down` ms back.
 */
function roundTrip(serverSendTime: number, skew: number, up: number, down: number) {
  return { t0: serverSendTime + skew, t1: serverSendTime + up + down + skew, serverNow: serverSendTime + up };
}

describe('the offset from one pong', () => {
  it('is now + rtt / 2 − local time: exact when both legs take the same time', () => {
    for (const skew of [-TEN_MINUTES, 0, TEN_MINUTES]) {
      for (const leg of [10, 60, 200]) {
        expect(offsetOf(roundTrip(SERVER_START, skew, leg, leg)) + skew).toBe(0);
      }
    }
  });

  it('is wrong by half the difference of the two legs, and never by more than half the round trip', () => {
    expect(offsetOf(roundTrip(SERVER_START, 0, 300, 100))).toBe(100);
    expect(offsetOf(roundTrip(SERVER_START, 0, 0, 400))).toBe(-200);
  });
});

describe('the estimate (T030)', () => {
  it('shows the remaining time within 0.5 s of the server\'s with a device clock wrong by 10 minutes either way and round trips of 20 to 400 ms', () => {
    const random = seeded(20261217);
    for (const skew of [-TEN_MINUTES, TEN_MINUTES, -TEN_MINUTES + 137, TEN_MINUTES - 4211]) {
      for (let run = 0; run < 200; run++) {
        const clock = createClockEstimate();
        let server = SERVER_START + Math.floor(random() * 1_000_000);
        const pongs = 1 + Math.floor(random() * 8);
        for (let n = 0; n < pongs; n++) {
          const rtt = 20 + Math.floor(random() * 381);
          const up = Math.floor(random() * (rtt + 1));   // any split of the round trip, also all one way
          clock.addSample(roundTrip(server, skew, up, rtt - up));
          server += 20_000;
          const dueAt = server + 45_000;
          const shown = clock.remaining(dueAt, server + skew);
          expect(Math.abs(shown - 45_000)).toBeLessThanOrEqual(500);
        }
      }
    }
  });

  it('is exact with equal legs, whatever the device clock says', () => {
    for (const skew of [-TEN_MINUTES, TEN_MINUTES]) {
      const clock = createClockEstimate();
      for (const rtt of [20, 100, 400]) clock.addSample(roundTrip(SERVER_START, skew, rtt / 2, rtt / 2));
      expect(clock.offset()).toBe(-skew);
      expect(clock.serverTime(SERVER_START + 5_000 + skew)).toBe(SERVER_START + 5_000);
      expect(clock.remaining(SERVER_START + 30_000, SERVER_START + skew)).toBe(30_000);
    }
  });

  it('is the mean of the samples, not the latest one', () => {
    const clock = createClockEstimate();
    clock.addSample(roundTrip(SERVER_START, 0, 0, 400));     // −200
    clock.addSample(roundTrip(SERVER_START, 0, 400, 0));     // +200
    clock.addSample(roundTrip(SERVER_START, 0, 300, 100));   // +100
    expect(clock.sampleCount()).toBe(3);
    expect(clock.offset()).toBeCloseTo(100 / 3, 6);
  });

  it(`uses the last ${OFFSET_SAMPLES} samples and forgets older ones`, () => {
    const clock = createClockEstimate();
    clock.addSample({ t0: 0, t1: 0, serverNow: 1_000_000 });   // a sample far off, then five good ones
    for (let n = 0; n < OFFSET_SAMPLES; n++) clock.addSample(roundTrip(SERVER_START, 250, 50, 50));
    expect(clock.sampleCount()).toBe(OFFSET_SAMPLES);
    expect(clock.offset()).toBe(-250);

    // The sixth good sample changes nothing; one bad sample among five moves the mean by a fifth of its error.
    clock.addSample(roundTrip(SERVER_START, 250, 0, 400));
    expect(clock.offset()).toBe(-250 - 200 / OFFSET_SAMPLES);
  });

  it('takes a first guess from any server message until the first pong, then drops it', () => {
    const clock = createClockEstimate();
    expect(clock.offset()).toBe(0);
    clock.hint(SERVER_START, SERVER_START + TEN_MINUTES + 80);
    expect(clock.offset()).toBe(-TEN_MINUTES - 80);
    clock.addSample(roundTrip(SERVER_START, TEN_MINUTES, 40, 40));
    expect(clock.offset()).toBe(-TEN_MINUTES);
    clock.hint(SERVER_START, SERVER_START);   // a later hint does not replace a sample
    expect(clock.offset()).toBe(-TEN_MINUTES);
    clock.reset();
    expect(clock.offset()).toBe(0);
    expect(clock.sampleCount()).toBe(0);
  });

  it('ignores a sample that is not a number', () => {
    const clock = createClockEstimate();
    clock.addSample({ t0: Number.NaN, t1: 1, serverNow: 2 });
    expect(clock.sampleCount()).toBe(0);
  });
});

describe('a remaining time as text', () => {
  it('rounds up to whole seconds and never goes below zero', () => {
    expect(formatRemaining(90_000)).toBe('1:30');
    expect(formatRemaining(59_001)).toBe('1:00');
    expect(formatRemaining(1)).toBe('0:01');
    expect(formatRemaining(0)).toBe('0:00');
    expect(formatRemaining(-5_000)).toBe('0:00');
    expect(formatRemaining(605_000)).toBe('10:05');
  });

  it('says the same in words', () => {
    expect(spokenRemaining(65_000)).toBe('1 minute 5 seconds');
    expect(spokenRemaining(120_000)).toBe('2 minutes');
    expect(spokenRemaining(1_000)).toBe('1 second');
    expect(spokenRemaining(0)).toBe('0 seconds');
  });
});
