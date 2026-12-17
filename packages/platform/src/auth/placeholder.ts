// "No email" is a placeholder address, never null (research.md D5). `user.email` is required and
// unique in the authentication library, so a user without an address (a guest, a provider account
// without one, a deleted user) holds a unique address at this domain, which can never receive
// mail (RFC 6761). This file is the only place that knows the form.

/** The domain every placeholder address ends with, directly or as a subdomain. */
export const PLACEHOLDER_EMAIL_DOMAIN = 'placeholder.invalid';

/**
 * What a placeholder written by the platform stands for; it starts the address. A guest's
 * placeholder is the anonymous plugin's own (`<id>@anonymous.placeholder.invalid`).
 */
export type PlaceholderKind = 'provider' | 'deleted';

/**
 * True when `email` is a placeholder and therefore means "this user has no email": nothing is
 * ever sent to it, it is never shown, and an export gives null instead (research.md D5).
 */
export function isPlaceholderEmail(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return domain === PLACEHOLDER_EMAIL_DOMAIN || domain.endsWith(`.${PLACEHOLDER_EMAIL_DOMAIN}`);
}

/** The address to show, mail or export for a user: null when the stored one is a placeholder. */
export function realEmailOrNull(email: string): string | null {
  return isPlaceholderEmail(email) ? null : email;
}

/**
 * A placeholder for `identifier`, unique as long as the identifier is unique within its kind once
 * lower-cased. Always lower case, as the database requires of `user.email`; `deleted` with a user
 * id gives the tombstone's address, `deleted-<user id in lower case>@placeholder.invalid`.
 */
export function placeholderEmail(kind: PlaceholderKind, identifier: string): string {
  const local = identifier.toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(local)) {
    throw new RangeError('placeholder: the identifier must be 1 to 64 letters, digits, dots, hyphens or underscores');
  }
  return `${kind}-${local}@${PLACEHOLDER_EMAIL_DOMAIN}`;
}

/**
 * True when `email` is the address the deletion gave the identity `userId`: the identity is a
 * tombstone (data-model.md "State transitions"). The library hands the address back with every
 * session it finds, so a session of a deleted identity is known without another query.
 */
export function isTombstoneEmail(email: string, userId: string): boolean {
  return isPlaceholderEmail(email) && email === `deleted-${userId.toLowerCase()}@${PLACEHOLDER_EMAIL_DOMAIN}`;
}
