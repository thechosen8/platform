/**
 * A 32-bit hash of a string: FNV-1a over its UTF-16 code units, then a final mix so that every
 * bit of the result depends on every character. Written out here, with integer arithmetic only,
 * so the server, the browser and every runtime get the same number for the same string.
 *
 * It is for choosing a picture, not for security.
 */
export function hash32(text: string, salt: number): number {
  let hash = (0x811c9dc5 ^ salt) >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}
