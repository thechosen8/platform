// The random source of engine protocol version 1 (engine contract, section 5).
//
// FROZEN: every stored match depends on these definitions. A different scheme is protocol version 2
// beside this one, never a change to it. The vectors in test/vectors/rng.json pin every function here.
//
// Integers only: 32-bit words in typed arrays, additions and rotations kept to 32 bits with `| 0`,
// and whole numbers below 2^53 elsewhere. No platform API, so Bun, Node and a browser agree.

import type { Rng } from './contract.ts';

const TWO_32 = 0x1_0000_0000;
const SEED_FORMAT = /^[0-9a-f]{64}$/;

function rotl(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

function quarterRound(x: Uint32Array, a: number, b: number, c: number, d: number): void {
  x[a] = (x[a]! + x[b]!) | 0; x[d] = rotl(x[d]! ^ x[a]!, 16);
  x[c] = (x[c]! + x[d]!) | 0; x[b] = rotl(x[b]! ^ x[c]!, 12);
  x[a] = (x[a]! + x[b]!) | 0; x[d] = rotl(x[d]! ^ x[a]!, 8);
  x[c] = (x[c]! + x[d]!) | 0; x[b] = rotl(x[b]! ^ x[c]!, 7);
}

/**
 * One ChaCha20 block (RFC 8439, section 2.3): 20 rounds, a 32-bit block counter and a 96-bit nonce.
 * `key` is the 32 key bytes as eight little-endian words, the nonce its three little-endian words.
 * Returns the block as sixteen words; written out little-endian they are the 64 keystream bytes.
 * Internal: exported for the test vectors, not part of the package's API.
 */
export function chacha20Block(key: Uint32Array, counter: number, n0: number, n1: number, n2: number): Uint32Array {
  const start = new Uint32Array(16);
  start[0] = 0x61707865;   // "expa"
  start[1] = 0x3320646e;   // "nd 3"
  start[2] = 0x79622d32;   // "2-by"
  start[3] = 0x6b206574;   // "te k"
  for (let i = 0; i < 8; i++) start[4 + i] = key[i]!;
  start[12] = counter;
  start[13] = n0;
  start[14] = n1;
  start[15] = n2;

  const x = start.slice();
  for (let round = 0; round < 10; round++) {
    quarterRound(x, 0, 4, 8, 12);
    quarterRound(x, 1, 5, 9, 13);
    quarterRound(x, 2, 6, 10, 14);
    quarterRound(x, 3, 7, 11, 15);
    quarterRound(x, 0, 5, 10, 15);
    quarterRound(x, 1, 6, 11, 12);
    quarterRound(x, 2, 7, 8, 13);
    quarterRound(x, 3, 4, 9, 14);
  }
  for (let i = 0; i < 16; i++) x[i] = x[i]! + start[i]!;
  return x;
}

/** The eight little-endian key words of a seed. Throws unless it is 64 lower-case hex characters. */
function keyOf(seed: string): Uint32Array {
  if (typeof seed !== 'string' || !SEED_FORMAT.test(seed)) {
    throw new TypeError('A seed is 32 bytes written as 64 lower-case hex characters.');
  }
  const key = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    const at = 8 * i;
    // Bytes in order b0 b1 b2 b3; the word is b0 + b1 * 2^8 + b2 * 2^16 + b3 * 2^24.
    key[i] =
      Number.parseInt(seed.slice(at, at + 2), 16) |
      (Number.parseInt(seed.slice(at + 2, at + 4), 16) << 8) |
      (Number.parseInt(seed.slice(at + 4, at + 6), 16) << 16) |
      (Number.parseInt(seed.slice(at + 6, at + 8), 16) << 24);
  }
  return key;
}

const HEX = '0123456789abcdef';

/** The first `count` words as bytes in little-endian order, in lower-case hex. */
function hexOf(words: Uint32Array, count: number): string {
  let hex = '';
  for (let i = 0; i < count; i++) {
    const word = words[i]!;
    for (let shift = 0; shift < 32; shift += 8) {
      const byte = (word >>> shift) & 0xff;
      hex += HEX[byte >>> 4]! + HEX[byte & 15]!;
    }
  }
  return hex;
}

function isWord(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < TWO_32;
}

/**
 * A seed for one use, derived one-way from `seed`: the first 32 bytes of the ChaCha20 block with the
 * seed as key, block counter 0 and the nonce (`domain`, `a`, `b`).
 *
 * Domains: 1 public seed, 2 setup, 3 step (`a` = step number), 4 bot (`a` = steps resolved,
 * `b` = seat); 5 to 99 are reserved for the engine, 100 and above are for tools. Domain 0 is refused:
 * with `a` and `b` at 0 it would give the first words of `createRng(seed)`.
 */
export function deriveSeed(seed: string, domain: number, a: number = 0, b: number = 0): string {
  const key = keyOf(seed);
  if (!isWord(domain) || domain === 0) throw new RangeError('A domain is an integer from 1 to 2^32 - 1.');
  if (!isWord(a) || !isWord(b)) throw new RangeError('a and b are integers from 0 to 2^32 - 1.');
  return hexOf(chacha20Block(key, 0, domain, a, b), 8);
}

/** The public seed of a match: safe to show, and says nothing about the match seed. */
export function publicSeedOf(matchSeed: string): string {
  return deriveSeed(matchSeed, 1);
}

/**
 * The random source for one seed: the ChaCha20 keystream with the seed as key and a zero nonce,
 * blocks 0, 1, 2 and so on, read as little-endian 32-bit words in order.
 */
export function createRng(seed: string): Rng {
  const key = keyOf(seed);
  let block: Uint32Array = new Uint32Array(0);
  let at = 0;
  let counter = 0;

  function word(): number {
    if (at === block.length) {
      // 2^32 blocks are 2^36 words; no match comes near. Stop there; never repeat the stream.
      if (counter === TWO_32) throw new RangeError('The random stream of this seed is used up.');
      block = chacha20Block(key, counter, 0, 0, 0);
      counter++;
      at = 0;
    }
    return block[at++]!;
  }

  function int(n: number): number {
    if (!Number.isInteger(n) || n < 1 || n > TWO_32) throw new RangeError('int(n) takes an integer n from 1 to 2^32.');
    // Words at or above the largest multiple of n are drawn again, so every result is equally likely.
    const limit = TWO_32 - (TWO_32 % n);
    for (;;) {
      const drawn = word();
      if (drawn < limit) return drawn % n;
    }
  }

  return {
    next: () => word() / TWO_32,
    int,
    shuffle<T>(items: readonly T[]): T[] {
      const out = items.slice();
      for (let i = out.length - 1; i >= 1; i--) {
        const j = int(i + 1);
        const held = out[i]!;
        out[i] = out[j]!;
        out[j] = held;
      }
      return out;
    },
  };
}
