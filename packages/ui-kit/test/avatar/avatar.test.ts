import { describe, expect, it } from 'vitest';
import {
  avatarModel,
  AVATAR_GRID,
  AVATAR_LETTER_SIZE,
  AVATAR_PATTERN_CELLS,
  patternBits,
  renderAvatar,
} from '../../src/avatar/avatar.ts';
import { AVATAR_PALETTE } from '../../src/avatar/palette.ts';

const SEED = 'user_0001_fixture';

function stripColours(svg: string): string {
  return svg.replace(/#[0-9a-f]{6}/g, '#000000');
}

function seeds(count: number): string[] {
  return Array.from({ length: count }, (_unused, index) => `user_fixture_${index}`);
}

describe('avatar: the same on every visit (spec FR-024)', () => {
  it('gives the same SVG for the same seed and handle, every time', () => {
    const first = renderAvatar({ seed: SEED, handle: 'lumen_fox' });
    for (let n = 0; n < 5; n += 1) {
      expect(renderAvatar({ seed: SEED, handle: 'lumen_fox' })).toBe(first);
    }
  });

  it('is pinned: this exact picture for this seed, so a change to the generator is noticed', () => {
    const model = avatarModel('user_0001_fixture', 'lumen_fox');
    expect(model.letter).toBe('L');
    expect(model.cells.map((row) => row.map((cell) => (cell ? '#' : '.')).join(''))).toMatchInlineSnapshot(`
      [
        ".######.",
        ".#....#.",
        ".#....#.",
        "........",
        "........",
        "##....##",
        "...##...",
        "#.#..#.#",
      ]
    `);
    expect(model.paletteIndex).toMatchInlineSnapshot(`7`);
  });

  it('is a complete SVG document without scripts, links or outside references', () => {
    const svg = renderAvatar({ seed: SEED, handle: 'lumen_fox' });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" ')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).toContain('viewBox="0 0 80 80"');
    expect(svg).not.toMatch(/<script|href|url\(|<image|<foreignObject|on[a-z]+=/i);
    expect(svg).not.toContain('\n');
  });

  it('gives different seeds different pictures', () => {
    const pictures = new Set(seeds(300).map((seed) => renderAvatar({ seed, handle: 'same' })));
    expect(pictures.size).toBe(300);
  });
});

describe('avatar: told apart by shape and letter, not by colour alone (constitution VIII)', () => {
  it('contains the first letter of the handle, in upper case, as text', () => {
    expect(renderAvatar({ seed: SEED, handle: 'lumen_fox' })).toMatch(/<text [^>]*>L<\/text>/);
    expect(renderAvatar({ seed: SEED, handle: 'Zed' })).toMatch(/<text [^>]*>Z<\/text>/);
    expect(renderAvatar({ seed: SEED, handle: 'guest-7k2m9x' })).toMatch(/<text [^>]*>G<\/text>/);
  });

  it('still differs between identities when every colour is made the same', () => {
    const one = stripColours(renderAvatar({ seed: 'user_fixture_a', handle: 'amber' }));
    const two = stripColours(renderAvatar({ seed: 'user_fixture_b', handle: 'birch' }));
    const sameLetter = stripColours(renderAvatar({ seed: 'user_fixture_b', handle: 'amber' }));
    expect(one).not.toBe(two);
    expect(one).not.toBe(sameLetter);
  });

  it('gives different shapes to identities that share a colour entry and a letter', () => {
    const byPalette = new Map<number, Set<string>>();
    for (const seed of seeds(300)) {
      const model = avatarModel(seed, 'same');
      const shape = model.cells.map((row) => row.map((cell) => (cell ? '1' : '0')).join('')).join('');
      const shapes = byPalette.get(model.paletteIndex) ?? new Set<string>();
      shapes.add(shape);
      byPalette.set(model.paletteIndex, shapes);
    }
    let total = 0;
    for (const shapes of byPalette.values()) total += shapes.size;
    expect(total).toBe(300);
    // Every colour entry is used; none is so rare that the hash is lopsided.
    expect(byPalette.size).toBe(AVATAR_PALETTE.length);
  });

  it('draws an 8 by 8 pattern mirrored left to right, clear behind the letter, never empty', () => {
    expect(AVATAR_GRID).toBe(8);
    for (const seed of seeds(300)) {
      const { cells } = avatarModel(seed, 'same');
      expect(cells).toHaveLength(8);
      let filled = 0;
      for (let row = 0; row < 8; row += 1) {
        expect(cells[row]).toHaveLength(8);
        for (let column = 0; column < 8; column += 1) {
          const cell = cells[row]?.[column];
          expect(cell).toBe(cells[row]?.[7 - column]);
          const behindLetter = row >= 2 && row <= 5 && column >= 2 && column <= 5;
          if (behindLetter) expect(cell).toBe(false);
          if (cell === true) filled += 1;
        }
      }
      expect(filled).toBeGreaterThanOrEqual(8);
      expect(filled).toBeLessThanOrEqual(40);
    }
  });

  it('never draws a nearly empty pattern: fewer than 4 of the 24 free cells set gives the inverse', () => {
    const ALL = 0xffffff;
    const bitsSet = (value: number): number => value.toString(2).replace(/0/g, '').length;
    expect(AVATAR_PATTERN_CELLS).toBe(24);
    expect(patternBits(0)).toBe(ALL);
    expect(patternBits(0b1)).toBe(ALL - 0b1);
    expect(patternBits(0b111)).toBe(ALL - 0b111);
    expect(patternBits(0x800001)).toBe(ALL - 0x800001);
    // Four or more stay as they are.
    expect(patternBits(0b1111)).toBe(0b1111);
    expect(patternBits(0x800007)).toBe(0x800007);
    expect(patternBits(ALL)).toBe(ALL);
    expect(patternBits(0xabcdef)).toBe(0xabcdef);
    // Only the low 24 bits of the hash are the pattern.
    expect(patternBits(0xff000000)).toBe(ALL);
    expect(patternBits(0xff00000f)).toBe(0b1111);
    expect(patternBits(0x12abcdef)).toBe(0xabcdef);
    for (const hash of [0, 1, 2, 3, 5, 7, 0x10, 0x100000, 0x800000, 0xff000000, 0xffffffff, 0x1000008]) {
      expect(bitsSet(patternBits(hash)), hash.toString(16)).toBeGreaterThanOrEqual(4);
    }
  });

  it('keeps the widest letter inside the clear square, away from the pattern', () => {
    // The clear square is 4 cells of 10 units. A bold W or M in a system font is at most about
    // 1.05 times the font size wide; ask for at least 4 units of room on each side.
    const CLEAR = 40;
    const WIDEST_LETTER_EM = 1.05;
    const MARGIN = 4;
    expect(AVATAR_LETTER_SIZE * WIDEST_LETTER_EM).toBeLessThanOrEqual(CLEAR - 2 * MARGIN);
    expect(AVATAR_LETTER_SIZE).toBeGreaterThanOrEqual(24);
    for (const handle of ['Wren', 'Moss', 'ivy']) {
      const svg = renderAvatar({ seed: SEED, handle });
      expect(svg).toContain(`font-size="${AVATAR_LETTER_SIZE}"`);
      expect(svg.match(/font-size="/g)).toHaveLength(1);
    }
  });

  it('draws one square per filled cell', () => {
    const { cells } = avatarModel(SEED, 'lumen_fox');
    const filled = cells.flat().filter(Boolean).length;
    const svg = renderAvatar({ seed: SEED, handle: 'lumen_fox' });
    expect(svg.match(/h10v10h-10z/g)).toHaveLength(filled);
  });

  it('uses only colours of the palette entry it chose', () => {
    for (const seed of seeds(50)) {
      const model = avatarModel(seed, 'same');
      const entry = AVATAR_PALETTE[model.paletteIndex];
      expect(entry).toBeDefined();
      const used = new Set(renderAvatar({ seed, handle: 'same' }).match(/#[0-9a-f]{6}/g));
      expect(used).toEqual(new Set([entry?.background, entry?.pattern, entry?.letter]));
    }
  });
});

describe('avatar: nothing supplied from outside reaches the markup', () => {
  it.each(['<script>alert(1)</script>', '"><svg onload=alert(1)>', '&amp;', '', ' ', '9lives', '_x', '\u00E9cole', '\u0430dmin'])(
    'shows ? for the handle %j, which does not start with an ASCII letter',
    (handle) => {
      const svg = renderAvatar({ seed: SEED, handle });
      expect(svg).toMatch(/<text [^>]*>\?<\/text>/);
      expect(svg).not.toMatch(/script|onload|alert/);
    },
  );

  it('never writes the seed into the picture', () => {
    const seed = '"><script>alert(1)</script>';
    const svg = renderAvatar({ seed, handle: 'lumen_fox' });
    expect(svg).not.toMatch(/script|alert/);
    expect(renderAvatar({ seed: 'private-user-id-fixture', handle: 'lumen_fox' })).not.toContain('private-user-id-fixture');
  });

  it('escapes the label when one is given, and hides the picture from assistive technology when none is', () => {
    const plain = renderAvatar({ seed: SEED, handle: 'lumen_fox' });
    expect(plain).toContain('aria-hidden="true"');
    expect(plain).not.toContain('role="img"');

    const labelled = renderAvatar({ seed: SEED, handle: 'lumen_fox', label: 'Avatar of <b>"lumen" & \'fox\'</b>' });
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="Avatar of &lt;b&gt;&quot;lumen&quot; &amp; &#39;fox&#39;&lt;/b&gt;"');
    expect(labelled).toContain('<title>Avatar of &lt;b&gt;&quot;lumen&quot; &amp; &#39;fox&#39;&lt;/b&gt;</title>');
    expect(labelled).not.toContain('<b>');
    expect(labelled).not.toContain('aria-hidden');
  });

  it('takes a whole-number size from 16 to 512 and falls back to 64 otherwise', () => {
    expect(renderAvatar({ seed: SEED, handle: 'lumen_fox' })).toContain('width="64" height="64"');
    expect(renderAvatar({ seed: SEED, handle: 'lumen_fox', size: 128 })).toContain('width="128" height="128"');
    for (const size of [0, -5, 15, 513, 64.5, Number.NaN, Number.POSITIVE_INFINITY, '100"><script>' as unknown as number]) {
      expect(renderAvatar({ seed: SEED, handle: 'lumen_fox', size })).toContain('width="64" height="64"');
    }
  });
});
