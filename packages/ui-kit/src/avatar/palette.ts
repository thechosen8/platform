/** The three colours of one avatar. */
export interface AvatarColours {
  readonly background: string;
  /** The glyph pattern around the letter. */
  readonly pattern: string;
  readonly letter: string;
}

/** WCAG 2 minimum for text against its background (success criterion 1.4.3). */
export const MIN_LETTER_CONTRAST = 4.5;
/** WCAG 2 minimum for a graphic against what is next to it (success criterion 1.4.11). */
export const MIN_PATTERN_CONTRAST = 3;

/**
 * The fixed palette (research R4). The colour only decorates: the letter and the pattern's shape
 * tell identities apart (constitution VIII). `test/avatar/contrast.test.ts` computes both contrast
 * ratios for every entry; an entry that does not reach the two minimums above fails the tests.
 */
export const AVATAR_PALETTE: readonly AvatarColours[] = [
  { background: '#1f3a5f', pattern: '#8fb8e8', letter: '#ffffff' },
  { background: '#5b2a86', pattern: '#c9a3ec', letter: '#ffffff' },
  { background: '#7a1f3d', pattern: '#f0a3b8', letter: '#ffffff' },
  { background: '#0f5c4d', pattern: '#7fd6c2', letter: '#ffffff' },
  { background: '#6b4a00', pattern: '#f2c65a', letter: '#ffffff' },
  { background: '#2d4a1e', pattern: '#a9d68c', letter: '#ffffff' },
  { background: '#7a3200', pattern: '#ffb27a', letter: '#ffffff' },
  { background: '#0b5a78', pattern: '#86d3f0', letter: '#ffffff' },
  { background: '#4a4a4a', pattern: '#c8c8c8', letter: '#ffffff' },
  { background: '#6a1b6a', pattern: '#f0a6ee', letter: '#ffffff' },
  { background: '#3b3b8f', pattern: '#b3b3f5', letter: '#ffffff' },
  { background: '#7d2a2a', pattern: '#f5b0a8', letter: '#ffffff' },
];
