import { hash32 } from './hash.ts';
import { AVATAR_PALETTE } from './palette.ts';

/** The pattern is a square of this many cells each way. */
export const AVATAR_GRID = 8;

const CELL = 10;
const VIEW = AVATAR_GRID * CELL;
const HALF = AVATAR_GRID / 2;
/** Rows and columns 2 to 5 stay clear, so the letter always stands on the plain background. */
const CLEAR_FROM = 2;
const CLEAR_TO = 5;
/** Cells of the left half outside the clear square: 4 columns by 8 rows, less 2 columns by 4 rows. */
export const AVATAR_PATTERN_CELLS = 24;
const MIN_FILLED_HALF = 4;
const PATTERN_MASK = (1 << AVATAR_PATTERN_CELLS) - 1;

/**
 * Font size of the letter, in the picture's own units. The clear square is 40 wide; the widest
 * bold capitals (W, M) are about as wide as the font size, so 28 leaves room on both sides and
 * the letter never touches the pattern.
 */
export const AVATAR_LETTER_SIZE = 28;

const DEFAULT_SIZE = 64;
const MIN_SIZE = 16;
const MAX_SIZE = 512;

/** What is drawn, before it becomes markup. */
export interface AvatarModel {
  /** `cells[row][column]`, true where the pattern is filled. */
  readonly cells: readonly (readonly boolean[])[];
  /** Index into `AVATAR_PALETTE`. */
  readonly paletteIndex: number;
  /** One upper-case ASCII letter, or `?`. */
  readonly letter: string;
}

export interface AvatarOptions {
  /** The identity's `avatar_seed` (by default its user id). Only its hash is used. */
  readonly seed: string;
  /** The identity's handle; its first letter is shown. */
  readonly handle: string;
  /** Width and height in CSS pixels, a whole number from 16 to 512. 64 when left out or out of range. */
  readonly size?: number | undefined;
  /**
   * A text alternative, when the avatar stands alone. Left out, the picture is hidden from
   * assistive technology, which is right wherever the handle is written next to it.
   */
  readonly label?: string | undefined;
}

function letterOf(handle: string): string {
  const first = handle.charAt(0);
  return /^[A-Za-z]$/.test(first) ? first.toUpperCase() : '?';
}

function countBits(value: number): number {
  let bits = 0;
  for (let rest = value; rest !== 0; rest >>>= 1) bits += rest & 1;
  return bits;
}

/**
 * The pattern for a hash: its low 24 bits, one per free cell. A nearly empty pattern (fewer than
 * 4 cells of the 24) would leave only colour and letter to tell by, so its inverse is used.
 */
export function patternBits(hash: number): number {
  const bits = hash & PATTERN_MASK;
  return countBits(bits) < MIN_FILLED_HALF ? ~bits & PATTERN_MASK : bits;
}

/** Decides the picture for an identity: a pure function of the seed and the handle's first letter. */
export function avatarModel(seed: string, handle: string): AvatarModel {
  const bits = patternBits(hash32(seed, 1));

  const cells: boolean[][] = [];
  let next = 0;
  for (let row = 0; row < AVATAR_GRID; row += 1) {
    const line = new Array<boolean>(AVATAR_GRID).fill(false);
    for (let column = 0; column < HALF; column += 1) {
      const clear = row >= CLEAR_FROM && row <= CLEAR_TO && column >= CLEAR_FROM;
      if (clear) continue;
      const filled = ((bits >>> next) & 1) === 1;
      next += 1;
      line[column] = filled;
      line[AVATAR_GRID - 1 - column] = filled;
    }
    cells.push(line);
  }

  return {
    cells,
    paletteIndex: hash32(seed, 2) % AVATAR_PALETTE.length,
    letter: letterOf(handle),
  };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sizeOf(size: number | undefined): number {
  return typeof size === 'number' && Number.isInteger(size) && size >= MIN_SIZE && size <= MAX_SIZE ? size : DEFAULT_SIZE;
}

/**
 * The avatar as one line of SVG markup (spec FR-024). The same seed and handle always give the same
 * string. Nothing from the seed or the handle is copied into the markup except one checked letter,
 * and the optional label is escaped, so the result can be placed in a page as it is.
 */
export function renderAvatar(options: AvatarOptions): string {
  const model = avatarModel(options.seed, options.handle);
  const colours = AVATAR_PALETTE[model.paletteIndex] ?? AVATAR_PALETTE[0];
  if (colours === undefined) {
    throw new Error('renderAvatar: the palette is empty');
  }
  const size = sizeOf(options.size);

  let path = '';
  model.cells.forEach((line, row) => {
    line.forEach((filled, column) => {
      if (filled) path += `M${column * CELL} ${row * CELL}h${CELL}v${CELL}h-${CELL}z`;
    });
  });

  const label = options.label === undefined ? undefined : escapeXml(options.label);
  const naming = label === undefined ? 'aria-hidden="true"' : `role="img" aria-label="${label}"`;
  const title = label === undefined ? '' : `<title>${label}</title>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW} ${VIEW}" width="${size}" height="${size}" ${naming}>` +
    title +
    `<rect width="${VIEW}" height="${VIEW}" fill="${colours.background}"/>` +
    `<path fill="${colours.pattern}" d="${path}"/>` +
    `<text x="${VIEW / 2}" y="${VIEW / 2}" fill="${colours.letter}" font-family="system-ui, sans-serif" font-size="${AVATAR_LETTER_SIZE}" font-weight="700" text-anchor="middle" dominant-baseline="central">${model.letter}</text>` +
    '</svg>'
  );
}
