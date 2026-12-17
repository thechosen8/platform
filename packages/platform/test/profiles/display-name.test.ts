import { describe, expect, it } from 'vitest';
import { checkDisplayName, DISPLAY_NAME_MAX_LENGTH } from '../../src/profiles/index.ts';

// The display name's rules (spec FR-022; data-model.md `profiles.display_name`): trimmed,
// 1 to 32 characters, no control characters, and none of the invisible ones that change how the
// text around them is shown.

describe('checkDisplayName', () => {
  it('trims, and keeps what is inside as typed', () => {
    expect(checkDisplayName('  Lumen  Fox \t')).toEqual({ ok: true, displayName: 'Lumen  Fox' });
    expect(checkDisplayName('Zoë Ånström')).toEqual({ ok: true, displayName: 'Zoë Ånström' });
  });

  it('takes 1 to 32 characters, counted as the database counts them (code points)', () => {
    expect(checkDisplayName('a')).toEqual({ ok: true, displayName: 'a' });
    expect(checkDisplayName('x'.repeat(DISPLAY_NAME_MAX_LENGTH)).ok).toBe(true);
    expect(checkDisplayName('x'.repeat(DISPLAY_NAME_MAX_LENGTH + 1)).ok).toBe(false);
    // 32 characters outside the basic plane are 64 UTF-16 units and still 32 characters.
    expect(checkDisplayName('\u{1F98A}'.repeat(32)).ok).toBe(true);
    expect(checkDisplayName('\u{1F98A}'.repeat(33)).ok).toBe(false);
    for (const empty of ['', '   ', '\t\n', '\u3000']) expect(checkDisplayName(empty), JSON.stringify(empty)).toEqual({ ok: false });
  });

  it('refuses control characters, and the invisible ones that reorder or hide text', () => {
    for (const bad of [
      'a\u0000b',
      'a\u0007b',
      'line\nbreak',
      'a\u007fb',
      'a\u0085b',
      // Right-to-left override and isolate, zero-width space and joiner, soft hyphen, byte order mark.
      'abc\u202Edef',
      'abc\u2067def',
      'a\u200Bb',
      'a\u200Db',
      'a\u00ADb',
      'na\uFEFFme',
      // Line and paragraph separators, and a lone surrogate half.
      'a\u2028b',
      'a\u2029b',
      'a\uD800b',
    ]) {
      expect(checkDisplayName(bad), JSON.stringify(bad)).toEqual({ ok: false });
    }
  });

  it('stores the composed form (NFC), so names that look the same are stored the same', () => {
    // "e" followed by a combining acute accent becomes the one character "é".
    expect(checkDisplayName('Rene\u0301')).toEqual({ ok: true, displayName: 'Ren\u00e9' });
    expect(checkDisplayName('Ren\u00e9')).toEqual({ ok: true, displayName: 'Ren\u00e9' });
    // Hangul written as its parts becomes the syllables: 2 characters, not 6.
    expect(checkDisplayName('\u1112\u1161\u11ab\u1100\u1173\u11af')).toEqual({ ok: true, displayName: '\ud55c\uae00' });
  });

  it('refuses private-use code points', () => {
    for (const bad of ['a\ue000b', '\uf8ffname', '\u{F0000}x', 'x\u{10FFFD}']) expect(checkDisplayName(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });

  it('refuses unassigned code points', () => {
    for (const bad of ['a\u0378b', 'a\ufffeb', 'x\u{E0080}', 'x\u{2FFFF}']) expect(checkDisplayName(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });

  it('refuses the characters drawn as blank space: the Hangul fillers and the braille blank', () => {
    for (const filler of ['\u3164', '\u115f', '\u1160', '\uffa0', '\u2800']) {
      expect(checkDisplayName(filler), JSON.stringify(filler)).toEqual({ ok: false });
      expect(checkDisplayName(`a${filler}b`), JSON.stringify(filler)).toEqual({ ok: false });
      expect(checkDisplayName(`${filler}${filler}${filler}`), JSON.stringify(filler)).toEqual({ ok: false });
    }
  });

  it('refuses the combining grapheme joiner', () => {
    expect(checkDisplayName('a\u034fb')).toEqual({ ok: false });
    expect(checkDisplayName('ab\u034f')).toEqual({ ok: false });
  });

  it('refuses every space but the plain one inside a name', () => {
    // No-break, en, em, thin, hair, narrow no-break and ideographic spaces.
    for (const space of ['\u00a0', '\u2002', '\u2003', '\u2009', '\u200a', '\u202f', '\u3000']) {
      expect(checkDisplayName(`Lumen${space}Fox`), JSON.stringify(space)).toEqual({ ok: false });
    }
    expect(checkDisplayName('Lumen Fox')).toEqual({ ok: true, displayName: 'Lumen Fox' });
  });

  it('needs something visible: a letter, digit, punctuation mark or symbol', () => {
    // A lone accent, two accents, an enclosing circle, a Cyrillic millions sign (all marks).
    for (const blank of ['\u0301', '\u0301\u0302', '\u20dd', '\u0489']) expect(checkDisplayName(blank), JSON.stringify(blank)).toEqual({ ok: false });
    for (const fine of ['7', '!', '\u2605', '\u{1F98A}', '\u2764\ufe0f']) expect(checkDisplayName(fine).ok, JSON.stringify(fine)).toBe(true);
  });

  it('refuses a combining mark with nothing before it to sit on', () => {
    expect(checkDisplayName('\u0301abc')).toEqual({ ok: false });
    expect(checkDisplayName('ab \u0301cd')).toEqual({ ok: false });
  });

  it('allows at most 3 combining marks on one character', () => {
    // "x" composes with no mark, so every mark stays one after NFC.
    expect(checkDisplayName('x\u0301\u0302\u0323').ok).toBe(true);
    expect(checkDisplayName('x\u0301\u0302\u0323\u0300')).toEqual({ ok: false });
    expect(checkDisplayName(`Z${'\u0336'.repeat(31)}`)).toEqual({ ok: false });
    // The count starts again at the next character.
    expect(checkDisplayName('x\u0301\u0302\u0323y\u0301\u0302\u0323').ok).toBe(true);
  });

  it('refuses anything that is not text', () => {
    for (const value of [null, undefined, 42, true, ['name'], { name: 'x' }]) expect(checkDisplayName(value)).toEqual({ ok: false });
  });
});
