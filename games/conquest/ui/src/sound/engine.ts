// Web Audio synthesis engine for Lanternreach (T088, FR-040, FR-041, FR-045).
// Creates at most one AudioContext lazily on the first user gesture, remembers mute
// in localStorage, and degrades to a silent no-op when audio or storage is unavailable.

export type WaveType = 'sine' | 'triangle' | 'sawtooth' | 'square';

export interface SoundNote {
  /** Starting pitch in Hz. */
  freq: number;
  /** Optional ending pitch in Hz for a smooth glide. */
  endFreq?: number;
  /** Start offset in seconds from now. */
  at: number;
  /** Note duration in seconds. */
  dur: number;
  /** Peak gain (0..1) before master volume. */
  gain: number;
  /** Oscillator waveform (defaults to 'sine'). */
  type?: WaveType;
  /** Attack time in seconds (defaults to 0.015). */
  attack?: number;
  /** Release tail in seconds (defaults to 0.08). */
  release?: number;
  /** Optional low-pass filter cutoff in Hz for warm lantern timbre. */
  filterHz?: number;
  /** Optional detune in cents. */
  detune?: number;
}

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  linearRampToValueAtTime(value: number, endTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
  cancelScheduledValues?(cancelTime: number): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike | void;
  disconnect?(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: string;
  frequency: AudioParamLike;
  Q?: AudioParamLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: WaveType;
  frequency: AudioParamLike;
  detune?: AudioParamLike;
  onended?: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: AudioNodeLike;
  resume(): Promise<void> | void;
  close?(): Promise<void> | void;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorNodeLike;
  createBiquadFilter?(): BiquadFilterNodeLike;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SoundEngineOptions {
  /** Factory for the lazy AudioContext. Never called before unlock(). */
  createContext?: () => AudioContextLike | null;
  /** Persistence store for mute preference (defaults to browser localStorage when available). */
  storage?: StorageLike | null;
  /** Master volume (0..1, defaults to 0.42). */
  volume?: number;
}

export const SOUND_MUTE_KEY = 'lanternreach:sound-muted';

function readMuted(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(SOUND_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeMuted(storage: StorageLike | null, muted: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(SOUND_MUTE_KEY, muted ? '1' : '0');
  } catch {
    // Private browsing or blocked storage: keep working silently.
  }
}

interface ActiveVoice {
  group: string;
  stop: () => void;
}

export class SoundEngine {
  private readonly createContext: () => AudioContextLike | null;
  private readonly storage: StorageLike | null;
  private readonly volume: number;
  private ctx: AudioContextLike | null = null;
  private master: GainNodeLike | null = null;
  private unlocked = false;
  private muted: boolean;
  private readonly voices = new Set<ActiveVoice>();
  private readonly listeners = new Set<(muted: boolean) => void>();

  constructor(opts: SoundEngineOptions = {}) {
    this.createContext = opts.createContext ?? (() => null);
    this.storage = opts.storage ?? null;
    this.volume = Math.max(0, Math.min(1, opts.volume ?? 0.42));
    this.muted = readMuted(this.storage);
  }

  /** True once a user gesture has unlocked audio and a context is available. */
  isUnlocked(): boolean {
    return this.unlocked && this.ctx !== null;
  }

  /** True when the player has muted sound. Default is false (sound on). */
  isMuted(): boolean {
    return this.muted;
  }

  /** Subscribe to mute changes. Returns an unsubscribe function. */
  onChange(fn: (muted: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /**
   * Call from a user gesture (pointerdown, click, keydown). Lazily constructs or resumes
   * the single AudioContext. Silent no-op if audio is missing or refused (FR-041, FR-045).
   */
  unlock(): boolean {
    if (!this.ctx) {
      try {
        const created = this.createContext();
        if (!created) return false;
        const master = created.createGain();
        master.gain.setValueAtTime(this.muted ? 0 : this.volume, created.currentTime);
        master.connect(created.destination);
        this.ctx = created;
        this.master = master;
      } catch {
        this.ctx = null;
        this.master = null;
        return false;
      }
    }
    this.unlocked = true;
    try {
      if (this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => undefined);
        }
      }
    } catch {
      // Ignore refused resume.
    }
    return true;
  }

  /** Mute or unmute sound immediately and persist the choice on this device. */
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    writeMuted(this.storage, muted);
    if (muted) {
      this.stopAll();
      if (this.ctx && this.master) {
        try {
          const now = this.ctx.currentTime;
          this.master.gain.cancelScheduledValues?.(now);
          this.master.gain.setValueAtTime(0, now);
        } catch {
          // Silent fallback.
        }
      }
    } else if (this.ctx && this.master) {
      try {
        const now = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues?.(now);
        this.master.gain.setValueAtTime(this.volume, now);
      } catch {
        // Silent fallback.
      }
    }
    for (const fn of this.listeners) fn(muted);
  }

  /** Toggle mute from a user click/keypress; also unlocks audio when unmuting. */
  toggleMute(): boolean {
    if (this.muted) {
      this.unlock();
      this.setMuted(false);
    } else {
      this.setMuted(true);
    }
    return this.muted;
  }

  /** Schedule a list of synthesised notes under a named group (default 'cue'). */
  schedule(notes: readonly SoundNote[], group = 'cue'): void {
    if (!this.unlocked || this.muted || !this.ctx || !this.master || notes.length === 0) return;
    const ctx = this.ctx;
    const master = this.master;
    const base = ctx.currentTime;

    for (const n of notes) {
      if (!(n.freq > 0) || !(n.dur > 0) || !(n.gain > 0)) continue;
      try {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const start = base + Math.max(0, n.at);
        const attack = Math.min(n.attack ?? 0.015, n.dur * 0.45);
        const release = Math.max(0.02, n.release ?? 0.08);
        const end = start + n.dur + release;

        osc.type = n.type ?? 'sine';
        osc.frequency.setValueAtTime(n.freq, start);
        if (n.endFreq !== undefined && n.endFreq > 0 && n.endFreq !== n.freq) {
          osc.frequency.exponentialRampToValueAtTime(n.endFreq, start + n.dur);
        }
        if (n.detune !== undefined && osc.detune) {
          osc.detune.setValueAtTime(n.detune, start);
        }

        const peak = Math.max(0.0001, Math.min(1, n.gain));
        env.gain.setValueAtTime(0.0001, start);
        env.gain.linearRampToValueAtTime(peak, start + attack);
        env.gain.exponentialRampToValueAtTime(0.0001, end);

        let tail: AudioNodeLike = osc;
        let filter: BiquadFilterNodeLike | null = null;
        if (n.filterHz !== undefined && ctx.createBiquadFilter) {
          filter = ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(n.filterHz, start);
          osc.connect(filter);
          tail = filter;
        }
        tail.connect(env);
        env.connect(master);

        let stopped = false;
        const voice: ActiveVoice = {
          group,
          stop: () => {
            if (stopped) return;
            stopped = true;
            this.voices.delete(voice);
            try {
              osc.stop(ctx.currentTime);
            } catch {
              // Already stopped.
            }
            try {
              osc.disconnect?.();
              filter?.disconnect?.();
              env.disconnect?.();
            } catch {
              // Ignore disconnect errors.
            }
          },
        };
        this.voices.add(voice);
        osc.onended = () => {
          stopped = true;
          this.voices.delete(voice);
          try {
            osc.disconnect?.();
            filter?.disconnect?.();
            env.disconnect?.();
          } catch {
            // Ignore.
          }
        };

        osc.start(start);
        osc.stop(end + 0.01);
      } catch {
        // Never leak an audio error to the console (FR-045).
      }
    }
  }

  /** Stop all active voices belonging to a specific group (e.g., 'theme' or 'playback'). */
  stopGroup(group: string): void {
    for (const v of [...this.voices]) {
      if (v.group === group) v.stop();
    }
  }

  /** Stop every active voice immediately. */
  stopAll(): void {
    for (const v of [...this.voices]) v.stop();
  }

  /** Stop all voices and close the AudioContext if created. */
  dispose(): void {
    this.stopAll();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.unlocked = false;
    if (ctx?.close) {
      try {
        const p = ctx.close();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => undefined);
        }
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/** Create a browser-backed SoundEngine that never throws when Web Audio or localStorage is missing. */
export function createDefaultSoundEngine(): SoundEngine {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
    localStorage?: StorageLike;
  };
  let storage: StorageLike | null = null;
  try {
    storage = g.localStorage ?? null;
  } catch {
    storage = null;
  }
  return new SoundEngine({
    storage,
    createContext: () => {
      const Ctor = g.AudioContext ?? g.webkitAudioContext;
      return Ctor ? new Ctor() : null;
    },
  });
}
