import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeUlid, newMatchId, ULID_ALPHABET } from '../src/ids.ts';

const T0 = 1_800_000_000_000;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('makeUlid', () => {
  it('uses the 32 characters of the Crockford alphabet: no I, L, O or U', () => {
    expect(ULID_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    expect(new Set(ULID_ALPHABET).size).toBe(32);
  });

  it('writes 48 bits of time in 10 characters and 80 random bits in 16', () => {
    expect(makeUlid(0, new Uint8Array(10))).toBe('0'.repeat(26));
    expect(makeUlid(2 ** 48 - 1, new Uint8Array(10).fill(255))).toBe(`7${'Z'.repeat(9)}${'Z'.repeat(16)}`);
    expect(makeUlid(1, new Uint8Array(10))).toBe(`${'0'.repeat(9)}1${'0'.repeat(16)}`);
    expect(makeUlid(32, new Uint8Array(10))).toBe(`${'0'.repeat(8)}10${'0'.repeat(16)}`);
    // The first random byte 0b10000_100 gives the character 16 (G) and the first 3 bits of the next.
    expect(makeUlid(0, Uint8Array.of(0b1000_0100, 0, 0, 0, 0, 0, 0, 0, 0, 1))).toBe(`${'0'.repeat(10)}GG${'0'.repeat(13)}1`);
  });

  it('keeps every random bit: two byte strings that differ in one bit give different ids', () => {
    const seen = new Set<string>();
    for (let bit = 0; bit < 80; bit++) {
      const bytes = new Uint8Array(10);
      bytes[bit >> 3] = 1 << (bit & 7);
      seen.add(makeUlid(T0, bytes));
    }
    expect(seen.size).toBe(80);
  });

  it('sorts by time as text', () => {
    const high = new Uint8Array(10).fill(255);
    const low = new Uint8Array(10);
    const times = [0, 1, 31, 32, 1023, 1024, 2 ** 40, T0 - 1, T0, T0 + 1, 2 ** 48 - 1];
    for (let index = 1; index < times.length; index++) {
      // The earlier id has the highest random part and still sorts first.
      expect(makeUlid(times[index - 1]!, high) < makeUlid(times[index]!, low)).toBe(true);
    }
  });

  it('refuses a time that is not a whole number of milliseconds within 48 bits, and anything but 10 random bytes', () => {
    for (const time of [-1, 0.5, 2 ** 48, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => makeUlid(time, new Uint8Array(10))).toThrow(RangeError);
    }
    expect(() => makeUlid(T0, new Uint8Array(9))).toThrow(RangeError);
    expect(() => makeUlid(T0, new Uint8Array(11))).toThrow(RangeError);
  });
});

describe('newMatchId', () => {
  it('is 26 characters of the Crockford alphabet', () => {
    expect(newMatchId(T0)).toMatch(ULID);
    expect(newMatchId()).toMatch(ULID);
  });

  it('carries the time it was made at, so later ids sort after earlier ones', () => {
    expect(newMatchId(T0).slice(0, 10)).toBe(makeUlid(T0, new Uint8Array(10)).slice(0, 10));
    expect(newMatchId(T0) < newMatchId(T0 + 1)).toBe(true);
    const before = newMatchId(Date.now() - 1);
    expect(before < newMatchId()).toBe(true);
  });

  it('makes 1,000 different ids in one millisecond', () => {
    const made = new Set<string>();
    for (let count = 0; count < 1000; count++) made.add(newMatchId(T0));
    expect(made.size).toBe(1000);
  });

  it("takes its randomness from the runtime's cryptographic source and never from Math.random", () => {
    const weak = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random was called');
    });
    const strong = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const id = newMatchId(T0);
    expect(weak).not.toHaveBeenCalled();
    expect(strong).toHaveBeenCalledTimes(1);
    const filled = strong.mock.calls[0]![0] as Uint8Array;
    expect(filled).toBeInstanceOf(Uint8Array);
    expect(filled.length).toBe(10);
    // The id is exactly those bytes: nothing else was mixed in.
    expect(id).toBe(makeUlid(T0, filled));
  });
});
