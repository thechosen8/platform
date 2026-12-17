// The display name a player may set beside the handle (spec FR-022; data-model.md
// `profiles.display_name`): 1 to 32 characters after trimming, no control characters.
//
// A name is shown beside the handle on every page, so it must look like what it is: some text a
// reader can see. After trimming it is put in Unicode's composed form (NFC), so two names that
// look the same are stored the same way, and then refused when it holds:
//
// - control characters, and the characters that change how text around them is shown without
//   being seen: format characters (bidi overrides and isolates, zero-width joiners and spaces,
//   the soft hyphen), line and paragraph separators, and lone surrogate halves. A name with any of
//   them could pass for another player's on a page. The zero-width joiner is one of them, so emoji
//   joined with it are refused (ruled in the review of PR #47);
// - private-use and unassigned code points, which no reader's font shows as the writer meant;
// - the characters that are drawn as blank space although they are not spaces (the Hangul and
//   braille fillers, the combining grapheme joiner) and every space other than the plain one;
// - a combining mark with no letter, digit or symbol before it, or more than
//   `DISPLAY_NAME_MAX_MARKS` marks on one character, which stack above and below the line and run
//   into the text around the name;
// - nothing visible at all: a name needs at least one letter, digit, punctuation mark or symbol.
//   The rules above already make sure of it, so it has no check of its own: after trimming, a
//   name starts with a character that is not a space; a mark cannot stand first; and every class
//   left after the refusals is a letter, digit, punctuation mark or symbol.

/** Characters, as code points after trimming (the database counts the same way, `char_length`). */
export const DISPLAY_NAME_MIN_LENGTH = 1;
export const DISPLAY_NAME_MAX_LENGTH = 32;
/** Combining marks one character may carry; enough for any written language's accents. */
export const DISPLAY_NAME_MAX_MARKS = 3;

const REFUSED_CLASSES = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u;
/** Drawn as blank space, or as nothing, while counted as letters, symbols or marks. */
const FILLERS: ReadonlySet<number> = new Set([
  0x034f, // combining grapheme joiner
  0x115f, // Hangul choseong filler
  0x1160, // Hangul jungseong filler
  0x2800, // braille pattern blank
  0x3164, // Hangul filler
  0xffa0, // halfwidth Hangul filler
]);
const SPACE = /\p{Zs}/u;
const MARK = /\p{M}/u;

export type DisplayNameCheck = { readonly ok: true; readonly displayName: string } | { readonly ok: false };

/** Whether every character of `name` may stand where it stands; see the top of this file. */
function readable(name: string): boolean {
  if (REFUSED_CLASSES.test(name)) return false;
  // Marks on the character before; -1 while there is no character a mark could sit on.
  let marks = -1;
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    if (FILLERS.has(code)) return false;
    if (MARK.test(character)) {
      if (marks < 0) return false;
      marks += 1;
      if (marks > DISPLAY_NAME_MAX_MARKS) return false;
      continue;
    }
    if (SPACE.test(character)) {
      if (character !== ' ') return false;
      marks = -1;
      continue;
    }
    marks = 0;
  }
  return true;
}

/** The display name to store for `value`, trimmed and composed (NFC), or a refusal. */
export function checkDisplayName(value: unknown): DisplayNameCheck {
  if (typeof value !== 'string') return { ok: false };
  const name = value.trim().normalize('NFC');
  const length = [...name].length;
  if (length < DISPLAY_NAME_MIN_LENGTH || length > DISPLAY_NAME_MAX_LENGTH) return { ok: false };
  if (!readable(name)) return { ok: false };
  return { ok: true, displayName: name };
}
