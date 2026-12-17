export const HANDLE_MIN_LENGTH = 3;
export const HANDLE_MAX_LENGTH = 20;

/**
 * The shape of a handle (spec FR-020, research R3): 3 to 20 ASCII letters, digits, `_` and `-`,
 * starting with a letter. ASCII only, so no character can pass for another one.
 */
export const HANDLE_PATTERN = new RegExp(`^[A-Za-z][A-Za-z0-9_-]{${HANDLE_MIN_LENGTH - 1},${HANDLE_MAX_LENGTH - 1}}$`);

export function isHandleFormat(value: unknown): value is string {
  return typeof value === 'string' && HANDLE_PATTERN.test(value);
}

/**
 * The form under which a handle is unique: its ASCII letters in lower case. It is what the
 * database's unique index on `lower(handle)` and `handle_holds.handle_lower` hold.
 *
 * Only `A` to `Z` are changed, so the result never depends on a locale or on Unicode case rules.
 */
export function handleKey(handle: string): string {
  return handle.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
}
