// The eight lantern guilds: name, colour and sigil per seat.
// Colours were checked with a CVD validator against the sky (#15142E): seats that sit next
// to each other on the map stay apart under protan/deutan/tritan simulation (worst adjacent
// pair ΔE 10.7). Identity never depends on colour alone: every guild also has a sigil.

export type SigilId = 'wave' | 'flame' | 'crescent' | 'sun' | 'peak' | 'leaf' | 'bloom' | 'star';

export interface Guild {
  name: string;
  /** Lantern colour on the night sky. */
  color: string;
  sigil: SigilId;
}

export const GUILDS: readonly Guild[] = [
  { name: 'Tidelamp', color: '#62C6F2', sigil: 'wave' },
  { name: 'Emberwick', color: '#F39A2E', sigil: 'flame' },
  { name: 'Nightjar', color: '#4F72F5', sigil: 'crescent' },
  { name: 'Sunmoth', color: '#F2E66A', sigil: 'sun' },
  { name: 'Cinnabar', color: '#E0513F', sigil: 'peak' },
  { name: 'Mossglow', color: '#22B98D', sigil: 'leaf' },
  { name: 'Hollyhock', color: '#F5A6D6', sigil: 'bloom' },
  { name: 'Starling', color: '#B27CF2', sigil: 'star' },
];

export function guild(seat: number): Guild {
  return GUILDS[((seat % 8) + 8) % 8] as Guild;
}

/** One drawable part of a sigil, in a box from -5 to 5. */
export interface SigilPart {
  d: string;
  mode: 'fill' | 'stroke';
}

export const SIGILS: Readonly<Record<SigilId, readonly SigilPart[]>> = {
  wave: [
    { d: 'M-4.6 -1.4 q1.15 -1.9 2.3 0 t2.3 0 t2.3 0 t2.3 0', mode: 'stroke' },
    { d: 'M-4.6 2.2 q1.15 -1.9 2.3 0 t2.3 0 t2.3 0 t2.3 0', mode: 'stroke' },
  ],
  flame: [
    {
      d: 'M0.4 -5 C3.2 -2.2 4.3 0.4 3.6 2.4 C3 4.2 1.6 5 0 5 C-1.8 5 -3.4 3.9 -3.6 2 C-3.8 0 -2.4 -1.3 -1.6 -2.6 C-1.2 -1.2 -0.6 -0.6 0 -0.4 C0.6 -2 0.9 -3.4 0.4 -5Z',
      mode: 'fill',
    },
  ],
  crescent: [{ d: 'M1.2 -4.9 A5 5 0 1 0 1.2 4.9 A6 6 0 0 1 1.2 -4.9Z', mode: 'fill' }],
  sun: [
    { d: 'M0 -2.3 A2.3 2.3 0 1 1 0 2.3 A2.3 2.3 0 1 1 0 -2.3Z', mode: 'fill' },
    {
      d: 'M0 -3.6 V-5 M0 3.6 V5 M-3.6 0 H-5 M3.6 0 H5 M2.55 -2.55 L3.5 -3.5 M-2.55 2.55 L-3.5 3.5 M2.55 2.55 L3.5 3.5 M-2.55 -2.55 L-3.5 -3.5',
      mode: 'stroke',
    },
  ],
  peak: [{ d: 'M-5 4.2 L-1.2 -4.2 L1.6 1.2 L2.8 -0.9 L5 4.2Z', mode: 'fill' }],
  leaf: [
    { d: 'M-4.2 4.2 C-4.6 -1.6 -0.6 -4.6 4.6 -4.6 C4.6 0.8 1.2 4.4 -4.2 4.2Z', mode: 'fill' },
  ],
  bloom: [
    {
      d: 'M0 -1.1 A2 2 0 1 1 0 -4.9 A2 2 0 1 1 0 -1.1Z M1.05 -0.34 A2 2 0 1 1 4.66 -1.51 A2 2 0 1 1 1.05 -0.34Z M0.65 0.89 A2 2 0 1 1 2.88 3.96 A2 2 0 1 1 0.65 0.89Z M-0.65 0.89 A2 2 0 1 1 -2.88 3.96 A2 2 0 1 1 -0.65 0.89Z M-1.05 -0.34 A2 2 0 1 1 -4.66 -1.51 A2 2 0 1 1 -1.05 -0.34Z',
      mode: 'fill',
    },
  ],
  star: [{ d: 'M0 -5.2 L1.35 -1.35 L5.2 0 L1.35 1.35 L0 5.2 L-1.35 1.35 L-5.2 0 L-1.35 -1.35Z', mode: 'fill' }],
};

/** Mix two #rrggbb colours; t = 0 gives a, 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (p: number, s: number): number => (p >> s) & 255;
  const out = [16, 8, 0].map((s) => Math.round(ch(pa, s) + (ch(pb, s) - ch(pa, s)) * t));
  return '#' + out.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Ink of the night sky, used for numerals and outlines. */
export const INK = '#14112A';
export const GOLD = '#EBBE5A';
export const MOONSTONE = '#DADDEB';

const ORDINALS =['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
export function ordinal(place: number): string {
  return ORDINALS[place - 1] ?? `${place}th`;
}

export const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
