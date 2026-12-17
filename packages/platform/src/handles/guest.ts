import { GUEST_HANDLE_PREFIX } from './reserved.ts';

/**
 * The 32 characters of a guest handle's random part: digits and lower-case letters without
 * `i`, `l`, `o` and `u`, so no two characters look alike when a guest reads a handle aloud or
 * types it, and fewer words appear by accident.
 */
export const GUEST_HANDLE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

const RANDOM_LENGTH = 6;
const GUEST_HANDLE_PATTERN = new RegExp(`^${GUEST_HANDLE_PREFIX}[${GUEST_HANDLE_ALPHABET}]{${RANDOM_LENGTH}}$`);

/** Returns `length` random bytes. */
export type RandomBytes = (length: number) => Uint8Array;

/** Web Crypto, which Node and Bun both provide as a global. */
const systemRandomBytes: RandomBytes = (length) => globalThis.crypto.getRandomValues(new Uint8Array(length));

/**
 * A handle for a new guest: `guest-` and 6 random characters (research R2), about a thousand
 * million possibilities. Two guests can still draw the same one; the caller tries again when the
 * database's unique index refuses it.
 */
export function generateGuestHandle(randomBytes: RandomBytes = systemRandomBytes): string {
  const bytes = randomBytes(RANDOM_LENGTH);
  if (bytes.length < RANDOM_LENGTH) {
    throw new RangeError('generateGuestHandle: the random source returned too few bytes');
  }
  let random = '';
  for (let index = 0; index < RANDOM_LENGTH; index += 1) {
    // 256 is a multiple of 32, so the low five bits of a random byte pick each character equally often.
    random += GUEST_HANDLE_ALPHABET.charAt((bytes[index] ?? 0) & 31);
  }
  return `${GUEST_HANDLE_PREFIX}${random}`;
}

/** True for a handle of the generated form. */
export function isGuestHandle(handle: string): boolean {
  return GUEST_HANDLE_PATTERN.test(handle);
}
