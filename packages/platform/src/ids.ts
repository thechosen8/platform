// Match ids (spec 004, research R16): a ULID, which is 26 characters of Crockford's base 32 holding
// 48 bits of milliseconds and then 80 random bits. Ids made later sort later as text, and an id is
// safe in a URL. The id is public (it is in the match link) and gives access to nothing by itself.

/** Crockford's base 32: the digits and the upper-case letters without I, L, O and U. */
export const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const TIME_CHARACTERS = 10;
const RANDOM_BYTES = 10;
const MAX_TIME = 2 ** 48 - 1;

/**
 * The ULID for a time in epoch milliseconds and 10 random bytes. Pure: the same input gives the
 * same id. The random bytes are written first bit first, so every bit of them is in the id.
 */
export function makeUlid(timeMs: number, randomBytes: Uint8Array): string {
  if (!Number.isSafeInteger(timeMs) || timeMs < 0 || timeMs > MAX_TIME) {
    throw new RangeError('A ULID needs a whole number of milliseconds from 0 to 2^48 - 1.');
  }
  if (randomBytes.length !== RANDOM_BYTES) throw new RangeError('A ULID needs exactly 10 random bytes.');

  // 48 bits are more than a bitwise operator holds, so the time is divided down.
  let time = '';
  let rest = timeMs;
  for (let index = 0; index < TIME_CHARACTERS; index++) {
    time = ULID_ALPHABET.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }

  let random = '';
  let held = 0;
  let bits = 0;
  for (const byte of randomBytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      random += ULID_ALPHABET.charAt((held >> bits) & 31);
    }
    held &= (1 << bits) - 1;
  }
  return time + random;
}

/**
 * A new match id. The random part comes from the runtime's cryptographic source (Web Crypto, which
 * Bun and Node both have as a global), never from `Math.random`: 80 fresh bits each time, so ids
 * made in the same millisecond differ.
 */
export function newMatchId(nowMs: number = Date.now()): string {
  return makeUlid(nowMs, globalThis.crypto.getRandomValues(new Uint8Array(RANDOM_BYTES)));
}
