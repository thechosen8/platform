// Original opening theme for Lanternreach: "Nocturne of the Eight Reaches" (T090, FR-044).
// Broad 4/4 D Lydian nocturne at 75 BPM (8 bars = 25.6 s) synthesised from scratch with
// glass-lantern lyre arpeggios, warm fifth choir pad, and a singing bell-tone melody.
// Distinct in meter (4/4), mode (D Lydian major-#4), and instrumentation from film/game scores.
import type { SoundEngine, SoundNote } from './engine.ts';

const BEAT = 0.8; // 75 BPM
export const THEME_DURATION_S = 32 * BEAT; // 8 bars of 4/4 = 25.6 s

// D Lydian pitches (Hz)
const D2 = 73.42;
const E2 = 82.41;
const FS2 = 92.5;
const G2 = 98.0;
const A2 = 110.0;
const B2 = 123.47;

const D3 = 146.83;
const E3 = 164.81;
const FS3 = 185.0;
const G3 = 196.0;
const A3 = 220.0;
const B3 = 246.94;
const CS4 = 277.18;

const D4 = 293.66;
const E4 = 329.63;
const FS4 = 369.99;
const GS4 = 415.3;
const A4 = 440.0;
const B4 = 493.88;
const CS5 = 554.37;
const D5 = 587.33;
const E5 = 659.25;
const FS5 = 739.99;

/** Pure note list for one full cycle of the opening theme. */
export function themeNotes(reduced = false): SoundNote[] {
  if (reduced) {
    // Reduced motion: one calm, sustained Dmaj9 lantern chord with no fast repeated loops (FR-043).
    return [
      { freq: D3, at: 0, dur: 2.8, gain: 0.1, type: 'sine', attack: 0.45, release: 1.2 },
      { freq: A3, at: 0.1, dur: 2.7, gain: 0.08, type: 'sine', attack: 0.45, release: 1.2 },
      { freq: FS4, at: 0.25, dur: 2.5, gain: 0.07, type: 'triangle', filterHz: 1400, attack: 0.4, release: 1.1 },
      { freq: E5, at: 0.4, dur: 2.3, gain: 0.05, type: 'sine', attack: 0.4, release: 1.1 },
    ];
  }

  const out: SoundNote[] = [];

  // 8-bar D Lydian chord progression: Dmaj7 | E/D | F#m7 | Gmaj7 | Bm9 | A6 | Gmaj7 | A13sus4
  const bars: Array<{ bass: number; pad: [number, number]; arp: [number, number, number, number] }> = [
    { bass: D2, pad: [D3, A3], arp: [D4, FS4, A4, CS5] },
    { bass: D2, pad: [E3, B3], arp: [E4, GS4, B4, E5] },
    { bass: FS2, pad: [FS3, CS4], arp: [FS4, A4, CS5, E5] },
    { bass: G2, pad: [G3, D4], arp: [G3 * 2, B4, D5, FS5] },
    { bass: B2, pad: [B3, FS4], arp: [D4, FS4, A4, CS5] },
    { bass: A2, pad: [A3, E4], arp: [E4, FS4, A4, CS5] },
    { bass: G2, pad: [G3, D4], arp: [D4, B4, D5, FS5] },
    { bass: A2, pad: [E3, A3], arp: [E4, A4, B4, E5] },
  ];

  // Warm choir pad & gentle lantern-lyre quarter-note arpeggios
  bars.forEach((bar, b) => {
    const t0 = b * 4 * BEAT;
    out.push({
      freq: bar.bass,
      at: t0,
      dur: 3.6 * BEAT,
      gain: 0.09,
      type: 'sine',
      attack: 0.35,
      release: 0.5,
    });
    for (const p of bar.pad) {
      out.push({
        freq: p,
        at: t0,
        dur: 3.5 * BEAT,
        gain: 0.06,
        type: 'triangle',
        filterHz: 950,
        attack: 0.4,
        release: 0.55,
      });
    }
    bar.arp.forEach((note, step) => {
      out.push({
        freq: note,
        at: t0 + step * BEAT,
        dur: 0.95 * BEAT,
        gain: 0.065,
        type: 'triangle',
        filterHz: 1900,
        attack: 0.025,
        release: 0.35,
      });
    });
  });

  // Singing bell-tone melody in D Lydian (floating long phrases across the 8 bars)
  const melody: Array<[number, number, number]> = [
    // [beatStart, beatDur, freq]
    [0, 2.0, A4],
    [2, 1.0, FS4],
    [3, 1.0, A4],
    [4, 2.5, GS4], // characteristic Lydian #4 lift
    [6.5, 1.5, B4],
    [8, 2.0, CS5],
    [10, 1.0, A4],
    [11, 1.0, E5],
    [12, 3.0, D5],
    [15, 1.0, B4],
    [16, 2.0, CS5],
    [18, 1.0, A4],
    [19, 1.0, FS4],
    [20, 2.5, E4],
    [22.5, 1.5, A4],
    [24, 2.0, B4],
    [26, 1.0, D5],
    [27, 1.0, FS5],
    [28, 3.2, E5],
  ];

  for (const [beatAt, beatDur, freq] of melody) {
    out.push({
      freq,
      at: beatAt * BEAT,
      dur: beatDur * BEAT * 0.92,
      gain: 0.11,
      type: 'sine',
      attack: 0.04,
      release: 0.42,
    });
    // Soft glassy overtone an octave above for lantern shimmer
    out.push({
      freq: freq * 2,
      at: beatAt * BEAT,
      dur: beatDur * BEAT * 0.5,
      gain: 0.022,
      type: 'sine',
      attack: 0.03,
      release: 0.25,
    });
  }

  return out;
}

export interface ThemePlayerOptions {
  reduced?: boolean;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * Controls the looping opening theme on the title screen only (T090).
 * Stops immediately when a match starts or when sound is muted.
 */
export class ThemePlayer {
  private readonly engine: SoundEngine;
  private readonly reduced: boolean;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private playing = false;
  private readonly unsub: () => void;

  constructor(engine: SoundEngine, opts: ThemePlayerOptions = {}) {
    this.engine = engine;
    this.reduced = opts.reduced ?? false;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));
    this.unsub = engine.onChange((muted) => {
      if (muted) this.stop();
    });
  }

  isPlaying(): boolean {
    return this.playing;
  }

  start(): boolean {
    if (this.playing || !this.engine.isUnlocked() || this.engine.isMuted()) return false;
    this.playing = true;
    this.playCycle();
    return true;
  }

  private playCycle(): void {
    if (!this.playing || this.engine.isMuted() || !this.engine.isUnlocked()) {
      this.stop();
      return;
    }
    this.engine.schedule(themeNotes(this.reduced), 'theme');
    if (this.reduced) {
      // No repeating loop under prefers-reduced-motion (FR-043).
      this.timer = null;
      return;
    }
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.playCycle();
    }, Math.round(THEME_DURATION_S * 1000));
  }

  stop(): void {
    this.playing = false;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.engine.stopGroup('theme');
  }

  dispose(): void {
    this.stop();
    this.unsub();
  }
}
