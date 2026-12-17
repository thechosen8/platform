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

  it('refuses anything that is not text', () => {
    for (const value of [null, undefined, 42, true, ['name'], { name: 'x' }]) expect(checkDisplayName(value)).toEqual({ ok: false });
  });
});
