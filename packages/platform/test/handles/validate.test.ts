import { describe, expect, it } from 'vitest';
import {
  checkHandle,
  decideHandleClaim,
  HANDLE_MAX_LENGTH,
  HANDLE_MIN_LENGTH,
  HANDLE_PATTERN,
  handleKey,
} from '../../src/handles/validate.ts';
import { createHandleHold } from '../../src/handles/holds.ts';

const NOW = new Date('2027-01-15T12:00:00.000Z');
const free = { now: NOW, takenByAnother: false } as const;
const OWNER = 'user_fixture_owner';
const OTHER = 'user_fixture_other';
const changed = { reason: 'changed', releasedBy: OWNER } as const;

describe('handle format (spec FR-020, research R3)', () => {
  it('is the pattern of the data model', () => {
    expect(HANDLE_PATTERN.source).toBe('^[A-Za-z][A-Za-z0-9_-]{2,19}$');
    expect(HANDLE_PATTERN.flags).toBe('');
    expect(HANDLE_MIN_LENGTH).toBe(3);
    expect(HANDLE_MAX_LENGTH).toBe(20);
  });

  it('accepts exactly the lengths the two constants name', () => {
    for (let length = 1; length <= 24; length += 1) {
      const expected = length >= HANDLE_MIN_LENGTH && length <= HANDLE_MAX_LENGTH;
      expect(HANDLE_PATTERN.test('a'.repeat(length)), String(length)).toBe(expected);
    }
  });

  it.each(['abc', 'lumen_fox', 'Lumen_Fox', 'a-b', 'a_b', 'x99', 'Zed-9_x', 'a'.repeat(20), 'q--', 'q__'])(
    'accepts %s and keeps it as typed',
    (handle) => {
      expect(checkHandle(handle)).toEqual({ ok: true, handle, handleLower: handle.toLowerCase() });
    },
  );

  it.each([
    ['empty', ''],
    ['two characters', 'ab'],
    ['twenty-one characters', 'a'.repeat(21)],
    ['a leading digit', '9lives'],
    ['a leading underscore', '_abc'],
    ['a leading hyphen', '-abc'],
    ['a space inside', 'lumen fox'],
    ['a leading space', ' lumen'],
    ['a trailing space', 'lumen '],
    ['a trailing newline', 'lumen\n'],
    ['a trailing carriage return', 'lumen\r'],
    ['a tab', 'lu\tmen'],
    ['a NUL', 'lumen\u0000'],
    ['a dot', 'lumen.fox'],
    ['an at sign', 'lumen@fox'],
    ['a slash', 'lumen/fox'],
    ['a percent escape', 'lumen%20'],
    ['markup', '<b>abc</b>'],
    ['an emoji', 'lumen\uD83E\uDD8A'],
  ])('refuses %s as invalid', (_what, handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'invalid' });
  });

  // Written as escapes so the reader can see which character each one is.
  it.each([
    ['a Cyrillic a (U+0430) in admin', '\u0430dmin'],
    ['a Cyrillic o (U+043E) in lumen_fox', 'lumen_f\u043Ex'],
    ['a Greek omicron (U+03BF)', 'lumen_f\u03BFx'],
    ['full-width letters (U+FF41...)', '\uFF41\uFF42\uFF43'],
    ['an accented letter (U+00E9)', 'caf\u00E9'],
    ['a combining accent (U+0301)', 'cafe\u0301'],
    ['a zero-width space (U+200B)', 'ad\u200Bmin'],
    ['a zero-width joiner (U+200D)', 'ad\u200Dmin'],
    ['a right-to-left override (U+202E)', '\u202Enimda'],
    ['a dotless i (U+0131)', 'adm\u0131n'],
    ['a capital I with dot (U+0130)', '\u0130stanbul'],
    ['a Kelvin sign (U+212A)', '\u212Aelvin'],
    ['a non-breaking hyphen (U+2011)', 'lumen\u2011fox'],
    ['a soft hyphen (U+00AD)', 'lu\u00ADmen'],
    ['a no-break space (U+00A0) at the end', 'lumen\u00A0'],
  ])('refuses the look-alike with %s as invalid, never as a different free handle', (_what, handle) => {
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'invalid' });
    expect(decideHandleClaim(handle, free)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses values that are not strings', () => {
    for (const value of [undefined, null, 42, {}, ['abc'], true]) {
      expect(checkHandle(value as unknown as string)).toEqual({ ok: false, reason: 'invalid' });
    }
  });
});

describe('handle key (case-insensitive uniqueness)', () => {
  it('lower-cases ASCII letters only', () => {
    expect(handleKey('Lumen_Fox')).toBe('lumen_fox');
    expect(handleKey('LUMEN-FOX9')).toBe('lumen-fox9');
    expect(handleKey('lumen_fox')).toBe('lumen_fox');
  });

  it('gives handles that differ only in letter case the same key', () => {
    const keys = ['lumen_fox', 'Lumen_Fox', 'LUMEN_FOX', 'lUmEn_FoX'].map((handle) => {
      const checked = checkHandle(handle);
      return checked.ok ? checked.handleLower : 'refused';
    });
    expect(new Set(keys)).toEqual(new Set(['lumen_fox']));
  });

  it('keeps underscore and hyphen apart: they are different handles', () => {
    expect(handleKey('lumen_fox')).not.toBe(handleKey('lumen-fox'));
  });
});

describe('claiming a handle', () => {
  it('accepts a well-formed, unreserved, untaken, unheld handle', () => {
    expect(decideHandleClaim('Lumen_Fox', free)).toEqual({ ok: true, handle: 'Lumen_Fox', handleLower: 'lumen_fox' });
  });

  it('refuses a handle another identity has, whatever the letter case, as taken', () => {
    expect(decideHandleClaim('LUMEN_FOX', { now: NOW, takenByAnother: true })).toEqual({ ok: false, reason: 'taken' });
  });

  it('refuses a held handle until the hold ends, in any letter case', () => {
    const hold = createHandleHold('Lumen_Fox', changed, NOW);
    const dayBefore = new Date(hold.heldUntil.getTime() - 1);
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: false, hold })).toEqual({ ok: false, reason: 'held' });
    expect(decideHandleClaim('LUMEN_FOX', { now: dayBefore, takenByAnother: false, hold })).toEqual({ ok: false, reason: 'held' });
    expect(decideHandleClaim('lumen_fox', { now: hold.heldUntil, takenByAnother: false, hold })).toEqual({
      ok: true,
      handle: 'lumen_fox',
      handleLower: 'lumen_fox',
    });
  });

  it('refuses a handle held after an account deletion the same way', () => {
    const hold = createHandleHold('gone_player', { reason: 'deleted' }, NOW);
    expect(decideHandleClaim('Gone_Player', { now: NOW, takenByAnother: false, hold })).toEqual({ ok: false, reason: 'held' });
    expect(decideHandleClaim('Gone_Player', { now: NOW, takenByAnother: false, hold, askingUserId: OWNER })).toEqual({
      ok: false,
      reason: 'held',
    });
  });

  it('lets the identity that released a handle by a change take it back, and nobody else (FR-021)', () => {
    const hold = createHandleHold('Lumen_Fox', changed, NOW);
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: false, hold, askingUserId: OWNER })).toEqual({
      ok: true,
      handle: 'lumen_fox',
      handleLower: 'lumen_fox',
    });
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: false, hold, askingUserId: OTHER })).toEqual({
      ok: false,
      reason: 'held',
    });
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: false, hold })).toEqual({ ok: false, reason: 'held' });
    // Taken wins: if someone else has it by now, the releaser does not get it back.
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: true, hold, askingUserId: OWNER })).toEqual({
      ok: false,
      reason: 'taken',
    });
  });

  it('throws on an invalid date instead of deciding', () => {
    expect(() => decideHandleClaim('lumen_fox', { now: new Date(Number.NaN), takenByAnother: false })).toThrow();
  });

  it('gives the first reason that applies: invalid, reserved, taken, held', () => {
    const hold = createHandleHold('admin', changed, NOW);
    expect(decideHandleClaim('ad', { now: NOW, takenByAnother: true, hold: createHandleHold('abc', changed, NOW) })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(decideHandleClaim('admin', { now: NOW, takenByAnother: true, hold })).toEqual({ ok: false, reason: 'reserved' });
    const fox = createHandleHold('lumen_fox', changed, NOW);
    expect(decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: true, hold: fox })).toEqual({ ok: false, reason: 'taken' });
  });

  it('throws when given the hold of a different handle, instead of ignoring it', () => {
    const other = createHandleHold('someone_else', changed, NOW);
    expect(() => decideHandleClaim('lumen_fox', { now: NOW, takenByAnother: false, hold: other })).toThrow(/hold/);
  });
});
