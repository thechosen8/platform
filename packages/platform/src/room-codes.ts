// Room codes (spec 004, FR-002; research R12): 6 characters from an alphabet of 31 without the
// look-alikes 0, O, 1, I and L, which is about 887 million codes. Whether a code is free among the
// open rooms is the caller's question (the partial unique index on `matches.room_code`); it draws
// again on a collision.

/** The digits 2 to 9 and the upper-case letters without I, L and O. */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const ROOM_CODE_LENGTH = 6;

/** Gives `count` random bytes. The server hands in the runtime's cryptographic source. */
export type RandomBytes = (count: number) => Uint8Array;

/**
 * A room code from random bytes. Five bits of a byte choose a character; the one value of the 32
 * that has no character is thrown away and another byte is drawn, so that uniform bytes give every
 * character equally often (a byte modulo 31 would not). Bytes are asked for only as they are
 * needed, so none is dropped unread.
 */
export function makeRoomCode(randomBytes: RandomBytes): string {
  let code = '';
  while (code.length < ROOM_CODE_LENGTH) {
    const wanted = ROOM_CODE_LENGTH - code.length;
    const bytes = randomBytes(wanted);
    if (bytes.length !== wanted) throw new RangeError('The random source gave another number of bytes than asked for.');
    for (const byte of bytes) {
      const index = byte & 31;
      if (index < ROOM_CODE_ALPHABET.length) code += ROOM_CODE_ALPHABET.charAt(index);
    }
  }
  return code;
}

/**
 * What a person typed or pasted as a room code, in the form codes are stored in: upper case, with
 * spaces and hyphens dropped. Look-alikes are not mapped (an O is not read as a 0, which is not in
 * the alphabet either): text with any character outside the alphabet, or of another length, is no
 * code, and the answer is null. Only the letters a to z are upper-cased, so no other character
 * turns into a letter of the alphabet.
 */
export function normaliseRoomCode(text: string): string | null {
  if (typeof text !== 'string') return null;
  const code = text.replace(/[\s-]/g, '').replace(/[a-z]/g, (letter) => letter.toUpperCase());
  if (code.length !== ROOM_CODE_LENGTH) return null;
  for (const character of code) {
    if (!ROOM_CODE_ALPHABET.includes(character)) return null;
  }
  return code;
}
