import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BattleEvent } from '@chosen8/conquest-rules';
import type { PlaybackStep } from '../src/playback.ts';
import {
  SOUND_MUTE_KEY,
  SoundEngine,
  type AudioContextLike,
  type AudioParamLike,
  type GainNodeLike,
  type OscillatorNodeLike,
  type StorageLike,
} from '../src/sound/engine.ts';
import { bellCue, classifyArrive, endCue, planCue, stepCue } from '../src/sound/cues.ts';
import { THEME_DURATION_S, ThemePlayer, themeNotes } from '../src/sound/theme.ts';
import { renderComponent } from './render.ts';

function fakeParam(initial = 0): AudioParamLike & { sets: Array<[number, number]> } {
  const sets: Array<[number, number]> = [];
  return {
    value: initial,
    sets,
    setValueAtTime(v: number, t: number) {
      this.value = v;
      sets.push([v, t]);
    },
    linearRampToValueAtTime(v: number) {
      this.value = v;
    },
    exponentialRampToValueAtTime(v: number) {
      this.value = v;
    },
    cancelScheduledValues() {
      // no-op
    },
  };
}

interface FakeContextRig {
  ctx: AudioContextLike;
  oscillators: Array<{ started: number | null; stopped: number | null; freq: number }>;
  masterGains: Array<ReturnType<typeof fakeParam>>;
  resumes: number;
}

function makeFakeContext(state: 'running' | 'suspended' = 'suspended'): FakeContextRig {
  const oscillators: FakeContextRig['oscillators'] = [];
  const masterGains: FakeContextRig['masterGains'] = [];
  let resumes = 0;
  const ctx: AudioContextLike = {
    currentTime: 1.0,
    state,
    destination: { connect: () => undefined },
    resume() {
      resumes += 1;
      return Promise.resolve();
    },
    createGain(): GainNodeLike {
      const g = fakeParam(1);
      masterGains.push(g);
      return { gain: g, connect: () => undefined, disconnect: () => undefined };
    },
    createOscillator(): OscillatorNodeLike {
      const f = fakeParam(440);
      const rec = { started: null as number | null, stopped: null as number | null, freq: 440 };
      oscillators.push(rec);
      return {
        type: 'sine',
        frequency: {
          ...f,
          setValueAtTime(v: number, t: number) {
            rec.freq = v;
            f.setValueAtTime(v, t);
          },
        },
        connect: () => undefined,
        disconnect: () => undefined,
        start(when?: number) {
          rec.started = when ?? 0;
        },
        stop(when?: number) {
          rec.stopped = when ?? 0;
        },
      };
    },
    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: fakeParam(2000),
        connect: () => undefined,
        disconnect: () => undefined,
      };
    },
  };
  return {
    ctx,
    oscillators,
    masterGains,
    get resumes() {
      return resumes;
    },
  };
}

function makeMemoryStorage(initial: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeStep(kind: PlaybackStep['kind'], battles: BattleEvent[] = []): PlaybackStep {
  return {
    kind,
    title: kind,
    caption: '',
    beats: 1,
    shards: [],
    braced: [],
    bursts: [],
    travellers: [],
    clashes: [],
    rekindles: [],
    battles,
    scatters: [],
  };
}

function makeBattle(opts: { shard: number; captured: boolean; tie?: boolean; ownerBefore: number | null; winnerSeat: number | null }): BattleEvent {
  return {
    type: 'battle',
    step: 'battle',
    shard: opts.shard,
    ownerBefore: opts.ownerBefore,
    ownerAfter: opts.captured ? opts.winnerSeat : opts.ownerBefore,
    sparksBefore: 2,
    sparksAfter: opts.tie ? 0 : 3,
    braced: false,
    captured: opts.captured,
    tie: Boolean(opts.tie),
    ownerTied: Boolean(opts.tie),
    winner: opts.tie ? null : 0,
    runnerUpStrength: 2,
    defenderCapped: false,
    forces: [
      {
        seat: opts.winnerSeat,
        role: opts.captured ? 'attacker' : 'defender',
        sparks: 4,
        footing: 0,
        braceBonus: 0,
        strength: 4,
        result: opts.tie ? 'tied' : 'won',
      },
    ],
  };
}

describe('Web Audio sound engine (T088, FR-041, FR-045)', () => {
  it('never creates an AudioContext before unlock(), creates it once on gesture, and remembers mute', () => {
    let created = 0;
    let rig: FakeContextRig | null = null;
    const storage = makeMemoryStorage();
    const engine = new SoundEngine({
      storage,
      createContext: () => {
        created += 1;
        rig = makeFakeContext('suspended');
        return rig.ctx;
      },
    });

    // Before first gesture: no AudioContext created, scheduling is a silent no-op, default is unmuted.
    assert.equal(engine.isMuted(), false);
    assert.equal(engine.isUnlocked(), false);
    engine.schedule(planCue('kindle'));
    assert.equal(created, 0, 'AudioContext must never be created before a user gesture');

    // First gesture unlocks and creates exactly one context.
    assert.equal(engine.unlock(), true);
    assert.equal(created, 1);
    assert.equal(engine.isUnlocked(), true);
    assert.equal(rig!.resumes, 1);

    // Subsequent unlock calls reuse the same context.
    assert.equal(engine.unlock(), true);
    assert.equal(created, 1);

    // Scheduling now creates oscillators; muting stops them at once and persists in storage.
    engine.schedule(planCue('lock'));
    assert.ok(rig!.oscillators.length >= 3);
    engine.setMuted(true);
    assert.equal(engine.isMuted(), true);
    assert.equal(storage.getItem(SOUND_MUTE_KEY), '1');
    assert.ok(rig!.oscillators.every((o) => o.stopped !== null), 'muting must stop active voices immediately');

    // Reloading with the same storage remembers the muted state.
    const reloaded = new SoundEngine({
      storage,
      createContext: () => makeFakeContext('running').ctx,
    });
    assert.equal(reloaded.isMuted(), true);
    reloaded.unlock();
    reloaded.schedule(planCue('kindle'));
    assert.equal(reloaded.isMuted(), true);
  });

  it('degrades to a silent no-op without throwing when AudioContext or storage is missing or throws (FR-045)', () => {
    const brokenStorage: StorageLike = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    };
    const missing = new SoundEngine({ storage: brokenStorage, createContext: () => null });
    assert.equal(missing.unlock(), false);
    assert.equal(missing.isUnlocked(), false);
    missing.schedule(planCue('kindle'));
    missing.toggleMute();
    missing.dispose();

    const throwing = new SoundEngine({
      createContext: () => {
        throw new Error('AudioContext refused');
      },
    });
    assert.equal(throwing.unlock(), false);
    throwing.schedule(planCue('lock'));
    throwing.dispose();
  });
});

describe('Pure sound cues and playback/reduced-motion rules (T089, FR-042, FR-043)', () => {
  it('chooses distinct cues per planning action, playback step, Bell phase, and match outcome', () => {
    const planSigs = new Set(
      (['select', 'kindle', 'drift', 'brace', 'rekindle', 'lock', 'clear'] as const).map((a) =>
        JSON.stringify(planCue(a).map((n) => [n.freq, n.endFreq ?? null])),
      ),
    );
    assert.equal(planSigs.size, 7, 'every distinct planning action must map to its own cue');

    const baseOpts = { speed: 1 as const, paused: false, held: false, reduced: false };
    const captureStep = makeStep('arrive', [makeBattle({ shard: 1, captured: true, ownerBefore: 2, winnerSeat: 0 })]);
    const lossStep = makeStep('arrive', [makeBattle({ shard: 0, captured: true, ownerBefore: 0, winnerSeat: 2 })]);
    const tieStep = makeStep('arrive', [makeBattle({ shard: 3, captured: false, tie: true, ownerBefore: 1, winnerSeat: null })]);
    const battleStep = makeStep('arrive', [makeBattle({ shard: 4, captured: false, ownerBefore: 2, winnerSeat: 2 })]);

    assert.equal(classifyArrive(captureStep, 0), 'capture');
    assert.equal(classifyArrive(lossStep, 0), 'loss');
    assert.equal(classifyArrive(tieStep, 0), 'tie');
    assert.equal(classifyArrive(battleStep, 0), 'battle');

    const stepSigs = new Set(
      [
        makeStep('kindle'),
        makeStep('depart'),
        makeStep('clash'),
        captureStep,
        lossStep,
        tieStep,
        battleStep,
        makeStep('scatter'),
      ].map((s) => JSON.stringify(stepCue(s, 0, baseOpts).map((n) => [n.freq, n.endFreq ?? null]))),
    );
    assert.equal(stepSigs.size, 8, 'every playback step / battle outcome must produce a distinct cue');

    const bellSigs = new Set(
      (['sweep', 'count', 'toll', 'settled'] as const).map((p) =>
        JSON.stringify(bellCue(p, baseOpts).map((n) => n.freq)),
      ),
    );
    assert.equal(bellSigs.size, 4, 'every Bell phase must produce a distinct cue');
    assert.notDeepEqual(endCue(true), endCue(false));
  });

  it('schedules nothing when paused or held, scales timing with speed, and avoids fast loops under reduced motion', () => {
    const step = makeStep('kindle');
    assert.deepEqual(stepCue(step, 0, { speed: 1, paused: true, held: false, reduced: false }), []);
    assert.deepEqual(stepCue(step, 0, { speed: 1, paused: false, held: true, reduced: false }), []);
    assert.deepEqual(bellCue('toll', { speed: 1, paused: true, held: false, reduced: false }), []);
    assert.deepEqual(bellCue('toll', { speed: 1, paused: false, held: true, reduced: false }), []);

    const at1x = stepCue(step, 0, { speed: 1, paused: false, held: false, reduced: false });
    const at2x = stepCue(step, 0, { speed: 2, paused: false, held: false, reduced: false });
    assert.equal(at2x[1]!.at, at1x[1]!.at / 2, '2x speed must halve cue note offsets');

    // Reduced motion: no rapid multi-note sequences on any step or Bell phase.
    for (const s of [makeStep('kindle'), makeStep('depart'), makeStep('clash'), makeStep('scatter')]) {
      const notes = stepCue(s, 0, { speed: 1, paused: false, held: false, reduced: true });
      assert.ok(notes.length <= 2 && notes.every((n) => n.at === 0), `reduced motion ${s.kind} must not play a fast repeated sequence`);
    }
    const reducedToll = bellCue('toll', { speed: 1, paused: false, held: false, reduced: true });
    assert.equal(reducedToll.length, 1);
  });
});

describe('Opening theme controller (T090, FR-043, FR-044)', () => {
  it('starts only after unlock, loops on opening screen, stops on match start or mute, and never loops in reduced motion', () => {
    let rig: FakeContextRig | null = null;
    const engine = new SoundEngine({
      createContext: () => {
        rig = makeFakeContext('running');
        return rig.ctx;
      },
    });
    let timerCb: (() => void) | null = null;
    let timerMs = 0;
    let cleared = 0;
    const player = new ThemePlayer(engine, {
      setTimer: (fn, ms) => {
        timerCb = fn;
        timerMs = ms;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        cleared += 1;
        timerCb = null;
      },
    });

    // Before unlock: cannot start.
    assert.equal(player.start(), false);
    assert.equal(player.isPlaying(), false);

    // After unlock: starts and schedules loop at THEME_DURATION_S.
    engine.unlock();
    assert.equal(player.start(), true);
    assert.equal(player.isPlaying(), true);
    assert.equal(timerMs, Math.round(THEME_DURATION_S * 1000));
    const countAfterFirst = rig!.oscillators.length;
    assert.ok(countAfterFirst > 20, 'opening theme must schedule pad, lyre, and melody notes');

    // Muting stops the theme and clears its loop timer immediately.
    engine.setMuted(true);
    assert.equal(player.isPlaying(), false);
    assert.equal(cleared, 1);
    assert.equal(timerCb, null);

    // Reduced motion plays a calm chord once with no repeating loop timer.
    engine.setMuted(false);
    let reducedTimerCalled = false;
    const reducedPlayer = new ThemePlayer(engine, {
      reduced: true,
      setTimer: () => {
        reducedTimerCalled = true;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
    });
    assert.equal(reducedPlayer.start(), true);
    assert.equal(reducedTimerCalled, false, 'reduced motion opening theme must not schedule a repeating loop');
    assert.ok(themeNotes(true).length <= 4);
    reducedPlayer.dispose();
    player.dispose();
  });

  it('SoundToggle renders a real button with its state in words and aria-pressed (T091)', async () => {
    const plain = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const onHtml = await renderComponent('SoundToggle', { muted: false, ontoggle: () => undefined });
    assert.ok(onHtml.includes('<button type="button"'), onHtml);
    assert.ok(onHtml.includes('aria-pressed="true"'), onHtml);
    assert.equal(plain(onHtml), 'Sound: On');

    const offHtml = await renderComponent('SoundToggle', { muted: true, ontoggle: () => undefined });
    assert.ok(offHtml.includes('<button type="button"'), offHtml);
    assert.ok(offHtml.includes('aria-pressed="false"'), offHtml);
    assert.equal(plain(offHtml), 'Sound: Off');
  });
});
