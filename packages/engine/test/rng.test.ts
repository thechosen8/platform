// The random source of engine protocol version 1 (engine contract, section 5).
// The vectors in vectors/rng.json were produced without the engine: the RFC 8439 values are the
// published ones, the rest come from the contract's definitions applied to another ChaCha20.
// The file runs unchanged under Vitest on Node and under `bun test`. Bun's node:crypto has no plain
// ChaCha20 cipher, so the comparison with the platform's cipher runs on Node only; the fixed vectors,
// which came from that cipher, run on both.
import { createCipheriv, getCiphers } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { chacha20Block, createRng, deriveSeed, publicSeedOf } from '../src/rng.ts';
import vectors from './vectors/rng.json' with { type: 'json' };

const TWO_32 = 2 ** 32;
const SEED_A = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const SEED_B = 'c8a1f05b3e7d92460b1c5fa8e3d47960a2b6c9e1f8073d5a4c6e9b2018f7d3a5';

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Little-endian 32-bit words of a byte string whose length is a multiple of 4. */
function wordsOf(bytes: Uint8Array): number[] {
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i += 4) {
    words.push(((bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) >>> 0));
  }
  return words;
}

function wordsToHex(words: ArrayLike<number>): string {
  const bytes = new Uint8Array(words.length * 4);
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    bytes[4 * i] = word & 0xff;
    bytes[4 * i + 1] = (word >>> 8) & 0xff;
    bytes[4 * i + 2] = (word >>> 16) & 0xff;
    bytes[4 * i + 3] = word >>> 24;
  }
  return bytesToHex(bytes);
}

/** The engine's block for a key and nonce given as hex, as hex. */
function engineBlock(keyHex: string, counter: number, nonceHex: string): string {
  const key = Uint32Array.from(wordsOf(hexToBytes(keyHex)));
  const [n0, n1, n2] = wordsOf(hexToBytes(nonceHex)) as [number, number, number];
  return wordsToHex(chacha20Block(key, counter, n0, n1, n2));
}

/** The platform's ChaCha20 keystream: `length` bytes from block `counter` on. */
function platformKeystream(keyHex: string, counter: number, nonceHex: string, length: number): string {
  const iv = new Uint8Array(16);
  iv.set(hexToBytes(wordsToHex([counter])), 0);
  iv.set(hexToBytes(nonceHex), 4);
  return bytesToHex(createCipheriv('chacha20', hexToBytes(keyHex), iv).update(new Uint8Array(length)));
}

function take(seed: string, count: number, draw: (rng: ReturnType<typeof createRng>) => number): number[] {
  const rng = createRng(seed);
  return Array.from({ length: count }, () => draw(rng));
}

/** The first `count` words of a stream, read back from `next()`. */
function streamWords(seed: string, count: number): number[] {
  return take(seed, count, (rng) => rng.next() * TWO_32);
}

function chiSquare(counts: readonly number[], draws: number): number {
  const expected = draws / counts.length;
  return counts.reduce((sum, count) => sum + (count - expected) ** 2 / expected, 0);
}

describe('ChaCha20 block function (RFC 8439)', () => {
  for (const vector of vectors.rfc8439.blocks) {
    it(`gives the published block: ${vector.name}`, () => {
      expect(engineBlock(vector.key, vector.counter, vector.nonce)).toBe(vector.block);
    });
  }

  it('gives the published keystream of section 2.4.2 over consecutive blocks', () => {
    const { key, counter, nonce, keystream } = vectors.rfc8439.keystream;
    const two = engineBlock(key, counter, nonce) + engineBlock(key, counter + 1, nonce);
    expect(two.slice(0, keystream.length)).toBe(keystream);
  });

  it('does not change the key it is given', () => {
    const key = Uint32Array.from(wordsOf(hexToBytes(SEED_A)));
    const before = Array.from(key);
    chacha20Block(key, 1, 2, 3, 4);
    expect(Array.from(key)).toEqual(before);
  });
});

const onBun = 'Bun' in globalThis;
const platformHasChaCha20 = getCiphers().includes('chacha20');

it('the platform ChaCha20 is there to compare with, on Node', () => {
  if (!onBun) expect(platformHasChaCha20).toBe(true);
});

describe.skipIf(!platformHasChaCha20)('agreement with the platform ChaCha20 (node:crypto)', () => {
  const keys = [SEED_A, SEED_B, 'ff'.repeat(32), '00'.repeat(32), deriveSeed(SEED_B, 100, 7)];
  const counters = [0, 1, 2, 255, 65536, 2 ** 31 - 1, 2 ** 31, TWO_32 - 1];
  const nonces = ['000000000000000000000000', '010000000200000003000000', 'ffffffffffffffffffffffff', '0001020304050607080a0b0c'];

  it('block by block, for several keys, counters and nonces', () => {
    for (const key of keys) {
      for (const counter of counters) {
        for (const nonce of nonces) {
          expect(engineBlock(key, counter, nonce)).toBe(platformKeystream(key, counter, nonce, 64));
        }
      }
    }
  });

  it('createRng reads the keystream with a zero nonce from block 0, as little-endian words', () => {
    for (const key of keys) {
      const count = 16 * 70 + 5;
      const expected = wordsOf(hexToBytes(platformKeystream(key, 0, '00'.repeat(12), count * 4)));
      expect(streamWords(key, count)).toEqual(expected);
    }
  });

  it('deriveSeed is the first 32 bytes of block 0 with the nonce (domain, a, b)', () => {
    for (const key of keys) {
      for (const [domain, a, b] of [[1, 0, 0], [3, 12, 0], [4, 12, 5], [100, 123456789, 0], [99, TWO_32 - 1, 1]] as const) {
        const nonce = wordsToHex([domain, a, b]);
        expect(deriveSeed(key, domain, a, b)).toBe(platformKeystream(key, 0, nonce, 32));
      }
    }
  });
});

describe('deriveSeed', () => {
  it('gives the fixed vectors', () => {
    for (const c of vectors.deriveSeed.cases as { seed: string; domain: number; a?: number; b?: number; derived: string }[]) {
      expect(deriveSeed(c.seed, c.domain, c.a, c.b)).toBe(c.derived);
    }
  });

  it('treats a missing a or b as 0', () => {
    expect(deriveSeed(SEED_A, 2)).toBe(deriveSeed(SEED_A, 2, 0, 0));
    expect(deriveSeed(SEED_A, 3, 9)).toBe(deriveSeed(SEED_A, 3, 9, 0));
  });

  it('gives 64 lower-case hex characters that differ from the seed', () => {
    const derived = deriveSeed(SEED_B, 2);
    expect(derived).toMatch(/^[0-9a-f]{64}$/);
    expect(derived).not.toBe(SEED_B);
  });

  it('gives a different seed and stream for every domain, step and seat', () => {
    const derived = new Set<string>();
    const firstWords = new Set<string>();
    let count = 0;
    const add = (seed: string): void => {
      derived.add(seed);
      firstWords.add(streamWords(seed, 4).join(','));
      count++;
    };
    add(SEED_B);
    add(deriveSeed(SEED_B, 1));
    add(deriveSeed(SEED_B, 2));
    for (let step = 0; step <= 40; step++) {
      add(deriveSeed(SEED_B, 3, step));
      for (let seat = 0; seat < 8; seat++) add(deriveSeed(SEED_B, 4, step, seat));
    }
    for (let match = 0; match < 50; match++) add(deriveSeed(SEED_B, 100, match));
    expect(derived.size).toBe(count);
    expect(firstWords.size).toBe(count);
  });

  it('keeps a and b apart', () => {
    expect(deriveSeed(SEED_A, 4, 1, 0)).not.toBe(deriveSeed(SEED_A, 4, 0, 1));
  });

  it('depends on the seed', () => {
    expect(deriveSeed(SEED_A, 3, 1)).not.toBe(deriveSeed(SEED_B, 3, 1));
  });

  it('refuses a seed that is not 64 lower-case hex characters', () => {
    for (const bad of ['', 'abc', SEED_A.toUpperCase().replace(/[0-9]/g, 'A'), SEED_A.slice(2), SEED_A + '00', 'g' + SEED_A.slice(1)]) {
      expect(() => deriveSeed(bad, 1)).toThrow();
      expect(() => createRng(bad)).toThrow();
    }
  });

  it('refuses domain 0 and numbers that are not 32-bit unsigned integers', () => {
    expect(() => deriveSeed(SEED_A, 0)).toThrow();
    for (const bad of [-1, 1.5, TWO_32, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => deriveSeed(SEED_A, bad)).toThrow();
      expect(() => deriveSeed(SEED_A, 3, bad)).toThrow();
      expect(() => deriveSeed(SEED_A, 4, 1, bad)).toThrow();
    }
  });
});

describe('publicSeedOf', () => {
  it('is deriveSeed(seed, 1) and not the seed', () => {
    for (const seed of [SEED_A, SEED_B, '00'.repeat(32)]) {
      expect(publicSeedOf(seed)).toBe(deriveSeed(seed, 1));
      expect(publicSeedOf(seed)).not.toBe(seed);
    }
  });
});

describe('createRng', () => {
  it('gives the fixed words through next()', () => {
    for (const c of vectors.words.cases) {
      expect(streamWords(c.seed, c.words.length)).toEqual(c.words);
    }
  });

  it('gives the same sequence for the same seed, whatever is drawn', () => {
    const draw = (): (number | number[])[] => {
      const rng = createRng(SEED_B);
      const out: (number | number[])[] = [];
      for (let i = 0; i < 200; i++) out.push(rng.next(), rng.int(i + 1), rng.shuffle([1, 2, 3, 4, 5]));
      return out;
    };
    expect(draw()).toEqual(draw());
  });

  it('gives different sequences for different seeds', () => {
    expect(streamWords(SEED_A, 8)).not.toEqual(streamWords(SEED_B, 8));
  });

  it('next() stays in [0, 1) and is a multiple of 2^-32', () => {
    const rng = createRng(SEED_A);
    for (let i = 0; i < 10000; i++) {
      const value = rng.next();
      expect(value >= 0 && value < 1).toBe(true);
      expect(Number.isInteger(value * TWO_32)).toBe(true);
    }
  });

  it('two generators from one seed do not share their position', () => {
    const first = createRng(SEED_A);
    const second = createRng(SEED_A);
    const a = [first.next(), first.next(), first.next()];
    const b = [second.next(), second.next(), second.next()];
    expect(a).toEqual(b);
  });
});

describe('int', () => {
  it('gives the fixed vectors', () => {
    for (const c of vectors.int.cases) {
      expect(take(c.seed, c.values.length, (rng) => rng.int(c.n))).toEqual(c.values);
    }
  });

  it('stays in [0, n) and int(1) is always 0', () => {
    const rng = createRng(SEED_B);
    for (const n of [1, 2, 3, 7, 8, 100, 2 ** 31, 2 ** 31 + 1, TWO_32 - 1, TWO_32]) {
      for (let i = 0; i < 2000; i++) {
        const value = rng.int(n);
        expect(Number.isInteger(value) && value >= 0 && value < n).toBe(true);
      }
    }
    expect(take(SEED_A, 50, (r) => r.int(1))).toEqual(new Array(50).fill(0));
  });

  it('int(2^32) is the word itself', () => {
    expect(take(SEED_A, 40, (rng) => rng.int(TWO_32))).toEqual(streamWords(SEED_A, 40));
  });

  it('refuses n outside 1..2^32 and n that is not an integer', () => {
    const rng = createRng(SEED_A);
    for (const bad of [0, -1, 1.5, TWO_32 + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => rng.int(bad)).toThrow();
    }
  });

  it('is unbiased over 10^6 draws for a small n', () => {
    const draws = 1_000_000;
    for (const [n, limit] of [[6, 20.52], [10, 27.88]] as const) {   // chi-square, p = 0.001
      const rng = createRng(deriveSeed(SEED_B, 100, n));
      const counts = new Array<number>(n).fill(0);
      for (let i = 0; i < draws; i++) counts[rng.int(n)]!++;
      expect(chiSquare(counts, draws)).toBeLessThan(limit);
    }
  });

  it('is unbiased over 10^6 draws where a plain remainder would be badly off', () => {
    // n = 3 * 2^30: a word taken modulo n would land in the lowest third half of the time.
    const draws = 1_000_000;
    const n = 3 * 2 ** 30;
    const rng = createRng(deriveSeed(SEED_B, 100, 3));
    const counts = [0, 0, 0];
    for (let i = 0; i < draws; i++) counts[Math.floor(rng.int(n) / 2 ** 30)]!++;
    expect(chiSquare(counts, draws)).toBeLessThan(13.82);   // chi-square with 2 degrees of freedom, p = 0.001
  });
});

describe('shuffle', () => {
  it('gives the fixed vectors', () => {
    for (const c of vectors.shuffle.cases) {
      const items = Array.from({ length: c.length }, (_, i) => i);
      expect(createRng(c.seed).shuffle(items)).toEqual(c.shuffled);
    }
  });

  it('returns a new array and leaves the input as it was', () => {
    const items = Object.freeze(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const shuffled = createRng(SEED_A).shuffle(items);
    expect(shuffled).not.toBe(items);
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect([...shuffled].sort()).toEqual([...items]);
  });

  it('draws nothing for an empty or one-element array', () => {
    const rng = createRng(SEED_A);
    expect(rng.shuffle([])).toEqual([]);
    expect(rng.shuffle(['only'])).toEqual(['only']);
    expect(rng.next() * TWO_32).toBe(streamWords(SEED_A, 1)[0]);
  });

  it('puts every item of 4 in every position about equally often', () => {
    const rng = createRng(deriveSeed(SEED_B, 100, 4));
    const rounds = 240_000;
    const counts = new Array<number>(16).fill(0);
    for (let i = 0; i < rounds; i++) {
      const order = rng.shuffle([0, 1, 2, 3]);
      for (let position = 0; position < 4; position++) counts[order[position]! * 4 + position]!++;
    }
    for (const count of counts) expect(Math.abs(count - rounds / 4)).toBeLessThan(1500);   // about 7 standard deviations
  });
});
