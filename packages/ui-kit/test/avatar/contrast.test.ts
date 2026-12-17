import { describe, expect, it } from 'vitest';
import { contrastRatio, relativeLuminance } from '../../src/avatar/contrast.ts';
import { AVATAR_PALETTE, MIN_LETTER_CONTRAST, MIN_PATTERN_CONTRAST } from '../../src/avatar/palette.ts';

describe('contrast ratio (WCAG 2 definition)', () => {
  it('matches the reference values of the definition', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 10);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 10);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    // Published reference pairs: #767676 is the lightest grey that passes 4.5 on white; #777777 just fails.
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#0000ff', '#ffffff')).toBeCloseTo(8.59, 2);
    expect(contrastRatio('#ff0000', '#ffffff')).toBeCloseTo(4.0, 2);
  });

  it('does not depend on the order of the two colours or on letter case', () => {
    expect(contrastRatio('#1f3a5f', '#FFFFFF')).toBe(contrastRatio('#ffffff', '#1F3A5F'));
  });

  it('refuses anything that is not a six-digit hex colour', () => {
    for (const bad of ['', 'fff', '#fff', '#gggggg', 'red', '#1234567', 'rgb(0,0,0)']) {
      expect(() => relativeLuminance(bad), bad).toThrow();
    }
  });
});

describe('avatar palette (research R4: colours from a fixed palette checked for contrast)', () => {
  it('asks for the WCAG thresholds: 4.5 for the letter, 3 for the pattern', () => {
    expect(MIN_LETTER_CONTRAST).toBe(4.5);
    expect(MIN_PATTERN_CONTRAST).toBe(3);
  });

  it('has at least 8 entries, all different', () => {
    expect(AVATAR_PALETTE.length).toBeGreaterThanOrEqual(8);
    const seen = new Set(AVATAR_PALETTE.map((entry) => `${entry.background}/${entry.pattern}/${entry.letter}`));
    expect(seen.size).toBe(AVATAR_PALETTE.length);
  });

  it.each(AVATAR_PALETTE.map((entry, index) => [index, entry] as const))(
    'entry %i: the letter and the pattern both stand out from the background, by computation',
    (_index, entry) => {
      for (const colour of [entry.background, entry.pattern, entry.letter]) {
        expect(colour).toMatch(/^#[0-9a-f]{6}$/);
      }
      expect(contrastRatio(entry.letter, entry.background)).toBeGreaterThanOrEqual(MIN_LETTER_CONTRAST);
      expect(contrastRatio(entry.pattern, entry.background)).toBeGreaterThanOrEqual(MIN_PATTERN_CONTRAST);
    },
  );
});
