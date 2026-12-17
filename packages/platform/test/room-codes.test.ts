import { describe, expect, it } from 'vitest';
import { makeRoomCode, normaliseRoomCode, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../src/room-codes.ts';

/** A byte source that hands out `bytes` in order, again from the start when they run out. */
function cycle(bytes: readonly number[]): (count: number) => Uint8Array {
  let at = 0;
  return (count) => {
    const out = new Uint8Array(count);
    for (let index = 0; index < count; index++) {
      out[index] = bytes[at % bytes.length]!;
      at++;
    }
    return out;
  };
}

describe('the room code alphabet', () => {
  it('has 31 different characters, digits and upper-case letters only', () => {
    expect(ROOM_CODE_ALPHABET.length).toBe(31);
    expect(new Set(ROOM_CODE_ALPHABET).size).toBe(31);
    expect(ROOM_CODE_ALPHABET).toMatch(/^[0-9A-Z]+$/);
  });

  it('has none of the look-alikes 0, O, 1, I and L', () => {
    for (const lookAlike of ['0', 'O', '1', 'I', 'L']) {
      expect(ROOM_CODE_ALPHABET.includes(lookAlike)).toBe(false);
    }
  });

  it('gives 6-character codes: about 887 million of them', () => {
    expect(ROOM_CODE_LENGTH).toBe(6);
    expect(ROOM_CODE_ALPHABET.length ** ROOM_CODE_LENGTH).toBe(887_503_681);
  });
});

describe('makeRoomCode', () => {
  it('makes 6 characters of the alphabet', () => {
    const code = makeRoomCode(cycle([0, 1, 2, 3, 4, 5]));
    expect(code).toBe(ROOM_CODE_ALPHABET.slice(0, 6));
    for (const character of makeRoomCode((count) => globalThis.crypto.getRandomValues(new Uint8Array(count)))) {
      expect(ROOM_CODE_ALPHABET.includes(character)).toBe(true);
    }
  });

  it('is uniform over the alphabet when the bytes are uniform: no modulo bias', () => {
    // Every byte value exactly once per round, in an order that mixes them; 256 is no multiple of 31,
    // so taking a byte modulo 31 would favour the first 8 characters.
    const everyByte = Array.from({ length: 256 }, (_, index) => (index * 77 + 5) % 256);
    expect(new Set(everyByte).size).toBe(256);
    const source = cycle(everyByte);
    const counts = new Map<string, number>();
    let drawn = 0;
    // 31 × 6 × 8 characters is a whole number of codes and uses a whole number of rounds of 256 bytes.
    while (drawn < 31 * 6 * 8) {
      for (const character of makeRoomCode(source)) {
        counts.set(character, (counts.get(character) ?? 0) + 1);
        drawn++;
      }
    }
    expect(counts.size).toBe(31);
    for (const character of ROOM_CODE_ALPHABET) expect(counts.get(character)).toBe(6 * 8);
  });

  it('draws again for a byte that maps to no character, and asks for more bytes when it has to', () => {
    // 31 and 255 are refused (5 bits all set); 32 counts as 0 because only 5 bits of a byte are read.
    const code = makeRoomCode(cycle([31, 255, 31, 0, 32, 30, 31, 1, 2, 3]));
    expect(code).toBe(`${ROOM_CODE_ALPHABET[0]}${ROOM_CODE_ALPHABET[0]}${ROOM_CODE_ALPHABET[30]}${ROOM_CODE_ALPHABET[1]}${ROOM_CODE_ALPHABET[2]}${ROOM_CODE_ALPHABET[3]}`);
  });

  it('refuses a source that gives fewer bytes than asked for', () => {
    expect(() => makeRoomCode(() => new Uint8Array(0))).toThrow(RangeError);
  });
});

describe('normaliseRoomCode', () => {
  it('returns a code as it is', () => {
    expect(normaliseRoomCode('ABC234')).toBe('ABC234');
    expect(normaliseRoomCode('ZZZZZZ')).toBe('ZZZZZZ');
  });

  it('writes lower case as upper case and drops spaces and hyphens', () => {
    expect(normaliseRoomCode('abc234')).toBe('ABC234');
    expect(normaliseRoomCode(' abc-234 ')).toBe('ABC234');
    expect(normaliseRoomCode('A B C - 2 3 4')).toBe('ABC234');
    expect(normaliseRoomCode('ab\tc2\n34')).toBe('ABC234');
  });

  it('does not map look-alikes: a code with 0, O, 1, I or L is no code', () => {
    for (const lookAlike of ['0', 'O', 'o', '1', 'I', 'i', 'L', 'l']) {
      expect(normaliseRoomCode(`ABC23${lookAlike}`)).toBeNull();
    }
  });

  it('is no code with an unknown character, also one that upper-cases to a letter of the alphabet', () => {
    // U+017F (long s) upper-cases to S, U+212A (kelvin sign) lower-cases to k: neither is typed as a code.
    for (const text of ['ABC23!', 'ABC23_', 'ABC23\u00E9', 'ABC23\u017F', 'ABC23\u212A', 'ABC23\uFF21', 'ABC23/', 'ABC23.']) {
      expect(normaliseRoomCode(text)).toBeNull();
    }
  });

  it('is no code when it is not 6 characters long', () => {
    for (const text of ['', ' ', '-', 'ABC23', 'ABC2345', 'ABC234ABC234']) {
      expect(normaliseRoomCode(text)).toBeNull();
    }
  });

  it('is no code for anything but text', () => {
    for (const value of [undefined, null, 234567, ['ABC234'], { code: 'ABC234' }]) {
      expect(normaliseRoomCode(value as unknown as string)).toBeNull();
    }
  });

  it('accepts every code makeRoomCode makes', () => {
    const source = cycle(Array.from({ length: 256 }, (_, index) => (index * 131 + 17) % 256));
    for (let count = 0; count < 200; count++) {
      const code = makeRoomCode(source);
      expect(normaliseRoomCode(code)).toBe(code);
      expect(normaliseRoomCode(code.toLowerCase())).toBe(code);
    }
  });
});
