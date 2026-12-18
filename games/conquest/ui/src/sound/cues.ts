// Pure sound cue builders for Lanternreach (T089, FR-042, FR-043).
// Every function maps interface state to timed Web Audio notes with no side effects.
// Harmony lives in D Lydian (D, E, F#, G#, A, B, C#) to match the opening nocturne.
import type { PlaybackStep } from '../playback.ts';
import type { BellPhase, Speed } from '../types.ts';
import type { SoundNote } from './engine.ts';

export type PlanAction = 'select' | 'kindle' | 'drift' | 'brace' | 'rekindle' | 'lock' | 'clear' | 'undo';

export interface PlaybackCueOptions {
  speed: Speed;
  paused: boolean;
  held: boolean;
  reduced: boolean;
}

export interface BellCueOptions extends PlaybackCueOptions {
  isLast?: boolean;
}

// D Lydian pitch palette (Hz)
const D3 = 146.83;
const A3 = 220.0;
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
const A5 = 880.0;

function scaleTiming(notes: SoundNote[], speed: Speed): SoundNote[] {
  if (speed === 1) return notes;
  const k = 1 / speed;
  return notes.map((n) => ({
    ...n,
    at: n.at * k,
    dur: Math.max(0.04, n.dur * k),
    ...(n.release !== undefined ? { release: Math.max(0.02, n.release * k) } : {}),
  }));
}

/** Short melodic cues for planning actions. */
export function planCue(action: PlanAction, reduced = false): SoundNote[] {
  switch (action) {
    case 'select':
      return [{ freq: A4, at: 0, dur: 0.07, gain: 0.14, type: 'sine', attack: 0.008, release: 0.07 }];
    case 'kindle':
      return reduced
        ? [{ freq: FS5, at: 0, dur: 0.14, gain: 0.18, type: 'triangle', filterHz: 2600, release: 0.12 }]
        : [
            { freq: D5, at: 0, dur: 0.1, gain: 0.15, type: 'triangle', filterHz: 2800, release: 0.1 },
            { freq: FS5, at: 0.055, dur: 0.14, gain: 0.18, type: 'sine', release: 0.14 },
          ];
    case 'drift':
      return reduced
        ? [{ freq: E5, at: 0, dur: 0.14, gain: 0.16, type: 'sine', release: 0.12 }]
        : [
            { freq: A4, endFreq: E5, at: 0, dur: 0.16, gain: 0.16, type: 'sine', attack: 0.015, release: 0.12 },
            { freq: B4, at: 0.08, dur: 0.12, gain: 0.11, type: 'triangle', filterHz: 2200, release: 0.1 },
          ];
    case 'brace':
      return [
        { freq: D4, at: 0, dur: 0.18, gain: 0.18, type: 'triangle', filterHz: 1400, release: 0.14 },
        { freq: A4, at: 0.02, dur: 0.18, gain: 0.13, type: 'sine', release: 0.14 },
      ];
    case 'rekindle':
      return reduced
        ? [
            { freq: D5, at: 0, dur: 0.22, gain: 0.18, type: 'triangle', filterHz: 2600, release: 0.18 },
            { freq: A5, at: 0, dur: 0.22, gain: 0.13, type: 'sine', release: 0.18 },
          ]
        : [
            { freq: D4, at: 0, dur: 0.14, gain: 0.16, type: 'triangle', filterHz: 2200, release: 0.12 },
            { freq: FS4, at: 0.07, dur: 0.14, gain: 0.16, type: 'triangle', filterHz: 2400, release: 0.12 },
            { freq: A4, at: 0.14, dur: 0.16, gain: 0.18, type: 'sine', release: 0.16 },
            { freq: D5, at: 0.21, dur: 0.22, gain: 0.19, type: 'sine', release: 0.2 },
          ];
    case 'lock':
      return [
        { freq: D4, at: 0, dur: 0.24, gain: 0.2, type: 'triangle', filterHz: 1800, release: 0.2 },
        { freq: A4, at: 0.03, dur: 0.24, gain: 0.17, type: 'sine', release: 0.22 },
        { freq: D5, at: 0.06, dur: 0.26, gain: 0.14, type: 'sine', release: 0.24 },
      ];
    case 'clear':
    case 'undo':
      return reduced
        ? [{ freq: E4, at: 0, dur: 0.12, gain: 0.14, type: 'sine', release: 0.1 }]
        : [
            { freq: FS4, at: 0, dur: 0.09, gain: 0.14, type: 'sine', release: 0.08 },
            { freq: D4, at: 0.06, dur: 0.12, gain: 0.13, type: 'sine', release: 0.1 },
          ];
  }
}

export type ArriveOutcome = 'capture' | 'loss' | 'tie' | 'battle' | 'quiet';

/** Classify an arrive playback step purely from its battles and the viewing player. */
export function classifyArrive(step: PlaybackStep, me: number | null): ArriveOutcome {
  if (step.battles.length === 0) return 'quiet';
  if (me !== null) {
    const wonCapture = step.battles.some(
      (b) => b.captured && !b.tie && b.winner !== null && b.forces[b.winner]?.seat === me,
    );
    if (wonCapture) return 'capture';
    const lostShard = step.battles.some(
      (b) => b.captured && b.ownerBefore === me && b.ownerAfter !== me,
    );
    if (lostShard) return 'loss';
  }
  if (step.battles.some((b) => b.tie)) return 'tie';
  return 'battle';
}

/** Pure cue for one playback step; returns [] when paused or held (FR-043). */
export function stepCue(step: PlaybackStep | null, me: number | null, opts: PlaybackCueOptions): SoundNote[] {
  if (!step || opts.paused || opts.held) return [];

  let notes: SoundNote[];
  switch (step.kind) {
    case 'kindle':
      notes = opts.reduced
        ? [{ freq: FS5, at: 0, dur: 0.2, gain: 0.16, type: 'sine', release: 0.16 }]
        : [
            { freq: A4, at: 0, dur: 0.14, gain: 0.14, type: 'triangle', filterHz: 2600, release: 0.12 },
            { freq: CS5, at: 0.08, dur: 0.16, gain: 0.15, type: 'sine', release: 0.14 },
            { freq: FS5, at: 0.16, dur: 0.2, gain: 0.16, type: 'sine', release: 0.18 },
          ];
      break;

    case 'depart':
      notes = opts.reduced
        ? [{ freq: B4, at: 0, dur: 0.18, gain: 0.13, type: 'sine', release: 0.14 }]
        : [
            { freq: E4, endFreq: B4, at: 0, dur: 0.24, gain: 0.13, type: 'sine', attack: 0.03, release: 0.16 },
            { freq: FS4, endFreq: CS5, at: 0.09, dur: 0.22, gain: 0.1, type: 'triangle', filterHz: 2000, release: 0.14 },
          ];
      break;

    case 'clash':
      notes = opts.reduced
        ? [{ freq: GS4, at: 0, dur: 0.18, gain: 0.18, type: 'triangle', filterHz: 2200, release: 0.14 }]
        : [
            { freq: GS4, at: 0, dur: 0.14, gain: 0.19, type: 'triangle', filterHz: 2600, release: 0.12 },
            { freq: D5, at: 0.04, dur: 0.16, gain: 0.17, type: 'sine', release: 0.14 },
          ];
      break;

    case 'arrive': {
      const outcome = classifyArrive(step, me);
      if (outcome === 'capture') {
        notes = opts.reduced
          ? [
              { freq: D5, at: 0, dur: 0.24, gain: 0.2, type: 'triangle', filterHz: 2800, release: 0.2 },
              { freq: A5, at: 0, dur: 0.24, gain: 0.14, type: 'sine', release: 0.2 },
            ]
          : [
              { freq: D5, at: 0, dur: 0.14, gain: 0.18, type: 'triangle', filterHz: 2800, release: 0.12 },
              { freq: FS5, at: 0.09, dur: 0.16, gain: 0.19, type: 'sine', release: 0.14 },
              { freq: A5, at: 0.18, dur: 0.24, gain: 0.2, type: 'sine', release: 0.22 },
            ];
      } else if (outcome === 'loss') {
        notes = opts.reduced
          ? [{ freq: E4, at: 0, dur: 0.24, gain: 0.18, type: 'triangle', filterHz: 1400, release: 0.2 }]
          : [
              { freq: B4, at: 0, dur: 0.16, gain: 0.17, type: 'triangle', filterHz: 1800, release: 0.14 },
              { freq: FS4, at: 0.11, dur: 0.18, gain: 0.17, type: 'triangle', filterHz: 1500, release: 0.16 },
              { freq: E4, at: 0.22, dur: 0.24, gain: 0.16, type: 'sine', release: 0.22 },
            ];
      } else if (outcome === 'tie') {
        notes = [
          { freq: E4, at: 0, dur: 0.22, gain: 0.16, type: 'triangle', filterHz: 2000, release: 0.18 },
          { freq: B4, at: 0.03, dur: 0.22, gain: 0.14, type: 'sine', release: 0.18 },
        ];
      } else if (outcome === 'battle') {
        notes = [
          { freq: A4, at: 0, dur: 0.14, gain: 0.17, type: 'triangle', filterHz: 2400, release: 0.12 },
          { freq: E5, at: 0.06, dur: 0.16, gain: 0.14, type: 'sine', release: 0.14 },
        ];
      } else {
        notes = [{ freq: D5, at: 0, dur: 0.12, gain: 0.12, type: 'sine', release: 0.1 }];
      }
      break;
    }

    case 'scatter':
      notes = opts.reduced
        ? [{ freq: A4, at: 0, dur: 0.2, gain: 0.14, type: 'sine', release: 0.16 }]
        : [
            { freq: E5, at: 0, dur: 0.1, gain: 0.13, type: 'sine', release: 0.1 },
            { freq: CS5, at: 0.09, dur: 0.1, gain: 0.12, type: 'sine', release: 0.1 },
            { freq: A4, at: 0.18, dur: 0.14, gain: 0.11, type: 'sine', release: 0.14 },
          ];
      break;
  }

  return scaleTiming(notes, opts.speed);
}

/** Pure cue for a Bell phase; returns [] when paused or held (FR-043). */
export function bellCue(phase: BellPhase, opts: BellCueOptions): SoundNote[] {
  if (opts.paused || opts.held) return [];
  const fund = opts.isLast ? D3 : A3;
  let notes: SoundNote[];

  switch (phase) {
    case 'sweep':
      // Additive bell partials (fundamental + minor-tenth/fifth shimmer) — pure synthesis, no samples.
      notes = [
        { freq: fund, at: 0, dur: 0.7, gain: 0.24, type: 'sine', attack: 0.008, release: 0.6 },
        { freq: fund * 2, at: 0, dur: 0.45, gain: 0.13, type: 'sine', attack: 0.006, release: 0.4 },
        { freq: fund * 3, at: 0.01, dur: 0.3, gain: 0.08, type: 'triangle', filterHz: 2600, release: 0.25 },
      ];
      break;
    case 'count':
      notes = opts.reduced
        ? [{ freq: A5, at: 0, dur: 0.22, gain: 0.15, type: 'sine', release: 0.18 }]
        : [
            { freq: D5, at: 0, dur: 0.14, gain: 0.14, type: 'sine', release: 0.12 },
            { freq: FS5, at: 0.1, dur: 0.16, gain: 0.15, type: 'sine', release: 0.14 },
            { freq: A5, at: 0.2, dur: 0.22, gain: 0.16, type: 'sine', release: 0.2 },
          ];
      break;
    case 'toll':
      notes = opts.reduced
        ? [{ freq: D4, at: 0, dur: 0.35, gain: 0.18, type: 'triangle', filterHz: 1200, release: 0.28 }]
        : [
            { freq: A4, at: 0, dur: 0.26, gain: 0.16, type: 'triangle', filterHz: 1500, release: 0.22 },
            { freq: E4, at: 0.16, dur: 0.3, gain: 0.17, type: 'triangle', filterHz: 1300, release: 0.26 },
            { freq: D4, at: 0.32, dur: 0.38, gain: 0.18, type: 'sine', release: 0.32 },
          ];
      break;
    case 'settled':
      notes = [
        { freq: D4, at: 0, dur: 0.28, gain: 0.14, type: 'sine', release: 0.24 },
        { freq: A4, at: 0.04, dur: 0.28, gain: 0.12, type: 'sine', release: 0.24 },
      ];
      break;
  }

  return scaleTiming(notes, opts.speed);
}

/** Pure cue for the end of a match. */
export function endCue(won: boolean, reduced = false): SoundNote[] {
  if (won) {
    return reduced
      ? [
          { freq: D5, at: 0, dur: 0.5, gain: 0.18, type: 'triangle', filterHz: 2600, release: 0.4 },
          { freq: A5, at: 0, dur: 0.5, gain: 0.14, type: 'sine', release: 0.4 },
        ]
      : [
          { freq: D4, at: 0, dur: 0.35, gain: 0.18, type: 'triangle', filterHz: 2200, release: 0.25 },
          { freq: FS4, at: 0.14, dur: 0.35, gain: 0.17, type: 'triangle', filterHz: 2400, release: 0.25 },
          { freq: A4, at: 0.28, dur: 0.35, gain: 0.18, type: 'sine', release: 0.25 },
          { freq: D5, at: 0.42, dur: 0.5, gain: 0.2, type: 'sine', release: 0.4 },
          { freq: FS5, at: 0.56, dur: 0.6, gain: 0.18, type: 'sine', release: 0.45 },
        ];
  }
  return reduced
    ? [{ freq: D4, at: 0, dur: 0.45, gain: 0.16, type: 'sine', release: 0.35 }]
    : [
        { freq: A4, at: 0, dur: 0.28, gain: 0.16, type: 'sine', release: 0.22 },
        { freq: FS4, at: 0.18, dur: 0.3, gain: 0.15, type: 'sine', release: 0.24 },
        { freq: D4, at: 0.36, dur: 0.45, gain: 0.16, type: 'triangle', filterHz: 1400, release: 0.35 },
      ];
}
