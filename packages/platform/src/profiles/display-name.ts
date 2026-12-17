// The display name a player may set beside the handle (spec FR-022; data-model.md
// `profiles.display_name`): 1 to 32 characters after trimming, no control characters.
//
// Besides the control characters themselves, a name may not hold the characters that change how
// text around them is shown without being seen: format characters (bidi overrides and isolates,
// zero-width joiners and spaces, the soft hyphen), line and paragraph separators, and lone
// surrogate halves. A name with any of them could pass for another player's on a page.

/** Characters, as code points after trimming (the database counts the same way, `char_length`). */
export const DISPLAY_NAME_MIN_LENGTH = 1;
export const DISPLAY_NAME_MAX_LENGTH = 32;

const REFUSED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

export type DisplayNameCheck = { readonly ok: true; readonly displayName: string } | { readonly ok: false };

/** The display name to store for `value`, trimmed, or a refusal. */
export function checkDisplayName(value: unknown): DisplayNameCheck {
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  const length = [...trimmed].length;
  if (length < DISPLAY_NAME_MIN_LENGTH || length > DISPLAY_NAME_MAX_LENGTH) return { ok: false };
  if (REFUSED.test(trimmed)) return { ok: false };
  return { ok: true, displayName: trimmed };
}
