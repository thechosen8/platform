// The additions of 2026-12-17 from the review of the property kit (host contract, section 14, last
// block): the step cap, the fault an `abort` carries, the exported defaults and `hostGameState`.
// Case 29 of section 13 is with the other scripted cases in match-core.lifecycle.test.ts.
import { describe, expect, it } from 'vitest';
import type { GameDefinition, GameTesting, TestTable } from '../src/contract.ts';
import * as engine from '../src/index.ts';
import { DEFAULT_HOST_SETTINGS, HostError, hostGameState, hostSync, reduceHost, resumeHost, startHost } from '../src/match-core.ts';
import type { GameFault, HostResult, HostState } from '../src/match-core.ts';
import { DEFAULT_SETTINGS, fixtureConfig, tally } from './fixture-game.ts';
import type { Tally, TallyOptions } from './fixture-game.ts';
import { of, T0, Table } from './host-harness.ts';
import type { Effect } from './host-harness.ts';

type Def = GameDefinition<Tally>;

/** A made-up error text, as a game's error that quotes hidden state would be. */
const MARK = 'zq-fault-text-7f3a91';

function fail(): never {
  throw new Error(MARK);
}

function faultOf(effects: readonly Effect[]): GameFault | undefined {
  const aborts = of(effects, 'abort');
  expect(aborts.length).toBe(1);
  expect(aborts[0]!.reason).toBe('game-fault');
  return aborts[0]!.fault;
}

function start(def: Def, options: Parameters<typeof fixtureConfig>[0] = {}): HostResult<Tally> {
  return startHost(def, { config: fixtureConfig(options), connected: [0, 1], now: T0 });
}

describe('the step cap (host contract, section 14)', () => {
  const bad: [string, Def['maxSteps']][] = [
    ['throws', fail],
    ['returns 0', () => 0],
    ['returns 2.5', () => 2.5],
    ['returns NaN', () => Number.NaN],
    ['returns -1', () => -1],
    ['returns Infinity', () => Number.POSITIVE_INFINITY],
    ['returns no number', () => '3' as unknown as number],
  ];
  for (const [name, maxSteps] of bad) {
    it(`a maxSteps that ${name} is a failing setup: the match is aborted at the start`, () => {
      const started = start({ ...tally, maxSteps });
      expect(started.effects).toEqual([
        { t: 'abort', reason: 'game-fault', at: T0, fault: { fn: 'maxSteps', message: expect.any(String) as string } },
      ]);
      expect(started.h.phase).toBe('aborted');
      expect(started.h.end).toEqual({ how: 'aborted', reason: 'game-fault', at: T0 });
      expect(started.h.open).toBeNull();
    });
  }

  it('maxSteps is asked with the seats and the options of the config', () => {
    const asked: unknown[] = [];
    const config = fixtureConfig({ options: { rounds: 4 } });
    startHost<Tally>({ ...tally, maxSteps: (setup) => { asked.push(setup); return tally.maxSteps(setup); } }, { config, connected: [0, 1], now: T0 });
    expect(asked).toEqual([{ seats: [{ seat: 0, team: null }, { seat: 1, team: null }, { seat: 2, team: null }], options: config.options }]);
  });

  it('a game that ends with its last allowed step is finished, not aborted', () => {
    const table = new Table({ options: { rounds: 3 }, def: { ...tally, maxSteps: () => 3 } });
    table.playTo(3);
    expect(of(table.all, 'abort')).toEqual([]);
    expect(of(table.all, 'finish').map((e) => e.result.step)).toEqual([3]);
    expect(table.steps.map((s) => s.step)).toEqual([1, 2, 3]);
  });

  it('a one-step cap ends a match that goes on after its first step', () => {
    const table = new Table({ def: { ...tally, maxSteps: () => 1 } });
    const effects = table.finishStep(0);
    expect(faultOf(effects)!.fn).toBe('maxSteps');
    expect(table.steps).toEqual([]);
    expect(table.h.step).toBe(0);
  });

  it('a failing decision after the last allowed step is reported as the decision, not the cap', () => {
    const table = new Table({ options: { faults: { decisionAt: 3 } }, def: { ...tally, maxSteps: () => 3 } });
    table.playTo(2);
    expect(faultOf(table.finishStep(0))).toEqual({ fn: 'decision', message: 'fixture: decision fails' });
  });

  describe('on a restart', () => {
    // Stored by a host that did not hold the game to three steps: four steps, snapshots at 0, 2 and 4.
    const stored = new Table({ settings: { snapshotEvery: 2 } });
    stored.playTo(4);
    const capped: Def = { ...tally, maxSteps: () => 3 };
    const R = stored.now + 60_000;

    it('a resumed match that reaches the cap with a decision still open is aborted', () => {
      for (const snapshot of [stored.snapshots[0]!, stored.snapshots[1]!]) {
        const steps = stored.steps.filter((s) => s.step > snapshot.step && s.step <= 3);
        const resumed = resumeHost(capped, { snapshot, steps, leaves: [], now: R });
        expect(resumed.effects).toEqual([
          { t: 'abort', reason: 'game-fault', at: R, fault: { fn: 'maxSteps', message: expect.any(String) as string } },
        ]);
        expect(resumed.h.phase).toBe('aborted');
        expect(resumed.h.end).toEqual({ how: 'aborted', reason: 'game-fault', at: R });
      }
    });

    it('also when the stored steps go past the cap, or the snapshot itself is at it', () => {
      const past = resumeHost(capped, { snapshot: stored.snapshots[1]!, steps: stored.steps.filter((s) => s.step > 2), leaves: [], now: R });
      expect(faultOf(past.effects)!.fn).toBe('maxSteps');
      const at = resumeHost({ ...tally, maxSteps: () => 2 }, { snapshot: stored.snapshots[1]!, steps: [], leaves: [], now: R });
      expect(faultOf(at.effects)!.fn).toBe('maxSteps');
    });

    it('a resumed match below the cap goes on', () => {
      const steps = stored.steps.filter((s) => s.step <= 2);
      const resumed = resumeHost(capped, { snapshot: stored.snapshots[0]!, steps, leaves: [], now: R });
      expect(of(resumed.effects, 'abort')).toEqual([]);
      expect(resumed.h).toMatchObject({ phase: 'running', step: 2 });
    });

    it('a maxSteps that fails on a restart aborts the match', () => {
      for (const maxSteps of [fail, () => 0]) {
        const resumed = resumeHost({ ...tally, maxSteps }, { snapshot: stored.snapshots[0]!, steps: stored.steps, leaves: [], now: R });
        expect(resumed.effects.length).toBe(1);
        expect(faultOf(resumed.effects)!.fn).toBe('maxSteps');
        expect(resumed.h.phase).toBe('aborted');
      }
    });

    it('a match that ended with its last allowed step is finished on a restart', () => {
      const done = new Table({ options: { rounds: 3 }, settings: { snapshotEvery: 2 } });
      done.playTo(3);
      const resumed = resumeHost(capped, { snapshot: done.snapshots[1]!, steps: done.steps.filter((s) => s.step > 2), leaves: [], now: done.now + 10 });
      expect(of(resumed.effects, 'abort')).toEqual([]);
      expect(of(resumed.effects, 'finish').length).toBe(1);
    });
  });
});

/** One failing rules function: how to break the fixture, and how far to play before it fails. */
interface Path {
  name: string;
  fn: GameFault['fn'];
  message: string | null;          // the exact text, when the function throws; null when the host words it
  def: Def;
  options?: Partial<Omit<TallyOptions, 'faults'>>;
  startOnly?: boolean;             // the match is aborted by startHost
  resume?: boolean;                // the fault shows when the stored match is resumed
}

const afterTwo = (state: Tally['state']): boolean => state.round >= 2;

const PATHS: Path[] = [
  { name: 'setup throws', fn: 'setup', message: MARK, startOnly: true, def: { ...tally, setup: fail } },
  { name: 'maxSteps throws', fn: 'maxSteps', message: MARK, startOnly: true, def: { ...tally, maxSteps: fail } },
  { name: 'maxSteps returns no whole number', fn: 'maxSteps', message: null, startOnly: true, def: { ...tally, maxSteps: () => 2.5 } },
  { name: 'the cap is reached', fn: 'maxSteps', message: null, def: { ...tally, maxSteps: () => 2 } },
  { name: 'decision throws', fn: 'decision', message: MARK, def: { ...tally, decision: (s) => (afterTwo(s) ? fail() : tally.decision(s)) } },
  {
    name: 'decision returns an invalid decision', fn: 'decision', message: null,
    def: { ...tally, decision: (s) => (afterTwo(s) ? { seats: [0, 99], resolveWhen: 'all', revisable: false } : tally.decision(s)) },
  },
  { name: 'resolve throws', fn: 'resolve', message: MARK, def: { ...tally, resolve: (s, batch, rng) => (s.round >= 1 ? fail() : tally.resolve(s, batch, rng)) } },
  {
    name: 'resolve returns no events', fn: 'resolve', message: null,
    def: { ...tally, resolve: (s, batch, rng) => (s.round >= 1 ? ({ state: s } as unknown as ReturnType<Def['resolve']>) : tally.resolve(s, batch, rng)) },
  },
  { name: 'view throws', fn: 'view', message: MARK, def: { ...tally, view: (s, viewer) => (afterTwo(s) ? fail() : tally.view(s, viewer)) } },
  { name: 'outcome throws', fn: 'outcome', message: MARK, options: { rounds: 2 }, def: { ...tally, outcome: fail } },
  {
    name: 'outcome returns an invalid outcome', fn: 'outcome', message: null, options: { rounds: 2 },
    def: { ...tally, outcome: () => ({ placements: [{ seat: 0, place: 1 }], reason: 'short' }) },
  },
  { name: 'facts throws', fn: 'facts', message: MARK, options: { rounds: 2 }, def: { ...tally, facts: fail } },
  { name: 'facts returns the wrong number of entries', fn: 'facts', message: null, options: { rounds: 2 }, def: { ...tally, facts: () => [] } },
];

/** Plays the path until the match is aborted. Returns every effect and every host state on the way. */
function run(path: Path): { effects: Effect[]; states: HostState<Tally>[]; def: Def } {
  if (path.startOnly === true) {
    const started = start(path.def, { options: path.options ?? {} });
    return { effects: started.effects, states: [started.h], def: path.def };
  }
  const table = new Table({ options: path.options ?? {}, def: path.def });
  const states = [table.h];
  while (table.h.phase === 'running' && table.h.step < 5) {
    table.finishStep(0);
    states.push(table.h);
  }
  // A command after the end is answered from the host state as well.
  table.feed({ t: 'submit', now: table.now + 10, seat: 0, step: table.h.step, cmdId: 'after', action: { n: 2, tag: 'after' } });
  states.push(table.h);
  return { effects: table.all, states, def: path.def };
}

describe('an abort says what failed (host contract, section 14)', () => {
  for (const path of PATHS) {
    it(`${path.name}: fault.fn is '${path.fn}', with a message`, () => {
      const { effects, states } = run(path);
      const fault = faultOf(effects)!;
      expect(Object.keys(fault).sort()).toEqual(['fn', 'message']);
      expect(fault.fn).toBe(path.fn);
      expect(typeof fault.message).toBe('string');
      expect(fault.message.length).toBeGreaterThan(0);
      if (path.message !== null) expect(fault.message).toBe(path.message);
      expect(states[states.length - 1]!.phase).toBe('aborted');
      expect(of(effects, 'finish')).toEqual([]);
    });
  }

  it('a failing resolve and a failing decision say so on a restart too', () => {
    const stored = new Table({ settings: { snapshotEvery: 2 } });
    stored.playTo(3);
    const R = stored.now + 1000;
    const from = { snapshot: stored.snapshots[0]!, steps: stored.steps, leaves: [], now: R };
    expect(resumeHost({ ...tally, resolve: fail }, from).effects).toEqual([
      { t: 'abort', reason: 'game-fault', at: R, fault: { fn: 'resolve', message: MARK } },
    ]);
    expect(resumeHost({ ...tally, decision: fail }, from).effects).toEqual([
      { t: 'abort', reason: 'game-fault', at: R, fault: { fn: 'decision', message: MARK } },
    ]);
    expect(resumeHost({ ...tally, view: fail }, from).effects).toEqual([
      { t: 'abort', reason: 'game-fault', at: R, fault: { fn: 'view', message: MARK } },
    ]);
  });

  it('what a game throws need not be an Error', () => {
    const texts: [unknown, string][] = [['plain text', 'plain text'], [{ message: 'an object' }, 'an object'], [null, 'null'], [undefined, 'undefined'], [7, '7']];
    for (const [thrown, message] of texts) {
      const started = start({ ...tally, setup: () => { throw thrown; } });
      expect(faultOf(started.effects)).toEqual({ fn: 'setup', message });
    }
    // Something that cannot even be turned into text still aborts the match.
    const hostile = { get message(): string { throw new Error('no'); }, toString(): string { throw new Error('no'); } };
    const started = start({ ...tally, setup: () => { throw hostile; } });
    expect(faultOf(started.effects)!.fn).toBe('setup');
    expect(typeof faultOf(started.effects)!.message).toBe('string');
  });

  it('an abort that is no game fault carries no fault', () => {
    const cancelled = new Table();
    const effects = cancelled.feed({ t: 'cancel', now: cancelled.now + 5, reason: 'operator' });
    expect(of(effects, 'abort')).toEqual([{ t: 'abort', reason: 'operator', at: cancelled.now }]);
    expect('fault' in of(effects, 'abort')[0]!).toBe(false);

    const empty = new Table({ acted: false });
    empty.resign(0);
    const left = empty.resign(1);
    expect(of(left, 'abort')).toEqual([{ t: 'abort', reason: 'never-started', at: empty.now }]);
    expect('fault' in of(left, 'abort')[0]!).toBe(false);
  });
});

describe('the fault stays on the server: nothing that can reach a client holds its text', () => {
  for (const path of PATHS.filter((p) => p.message === MARK)) {
    it(`${path.name}`, () => {
      const { effects, states, def } = run(path);
      // The control: the text is where a server-side tool reads it, and only there.
      expect(faultOf(effects)!.message).toBe(MARK);
      const others = effects.filter((e) => e.t !== 'abort');
      expect(JSON.stringify(others)).not.toContain(MARK);
      expect(JSON.stringify(effects.filter((e) => e.t === 'send' || e.t === 'reply'))).not.toContain(MARK);
      for (const abort of of(effects, 'abort')) expect(JSON.stringify({ ...abort, fault: null })).not.toContain(MARK);

      for (const h of states) {
        expect(JSON.stringify(h)).not.toContain(MARK);
        expect(JSON.stringify(h)).not.toContain('"fault"');
        const viewers = h.phase === 'aborted' ? [0, 1, 2, 'spectator', 'omniscient'] as const : [0, 1, 2, 'spectator'] as const;
        for (const viewer of viewers) {
          try {
            const sync = hostSync(h, def, viewer);
            expect(JSON.stringify(sync)).not.toContain(MARK);
            expect(JSON.stringify(sync)).not.toContain('"fault"');
          } catch (error) {
            // The game cannot give a view of this state: the host's own error, without the game's text.
            expect(error).toBeInstanceOf(HostError);
            expect((error as Error).message).not.toContain(MARK);
          }
        }
      }

      // A later input gives the stored reply and nothing else.
      const last = states[states.length - 1]!;
      const again = reduceHost(last, { t: 'resign', now: last.now + 20, seat: 1, cmdId: 'late' }, def);
      expect(again.effects).toEqual([{ t: 'reply', seat: 1, cmdId: 'late', reply: { ok: false, code: 'NOT_RUNNING' } }]);
      expect(again.h).toBe(last);
    });
  }

  it('a resumed match that is aborted keeps the text out of its host state as well', () => {
    const stored = new Table();
    stored.playTo(2);
    const resumed = resumeHost({ ...tally, resolve: fail }, { snapshot: stored.snapshots[0]!, steps: stored.steps, leaves: [], now: stored.now + 1 });
    expect(faultOf(resumed.effects)!.message).toBe(MARK);
    expect(JSON.stringify(resumed.h)).not.toContain(MARK);
  });
});

describe('DEFAULT_HOST_SETTINGS', () => {
  it('holds the documented defaults', () => {
    expect(DEFAULT_HOST_SETTINGS).toEqual({
      countdownMs: 5000,
      botBudgetMs: 2000,
      resumeMinMs: 15000,
      botReactMs: 1200,
      forfeitMissed: 2,
      forfeitOfflineMs: 180000,
      snapshotEvery: 25,
    });
  });

  it('is frozen', () => {
    expect(Object.isFrozen(DEFAULT_HOST_SETTINGS)).toBe(true);
    expect(() => { (DEFAULT_HOST_SETTINGS as { countdownMs: number }).countdownMs = 1; }).toThrow(TypeError);
    expect(DEFAULT_HOST_SETTINGS.countdownMs).toBe(5000);
  });

  it('is the package export, and what the fixture of these tests uses', () => {
    expect(engine.DEFAULT_HOST_SETTINGS).toBe(DEFAULT_HOST_SETTINGS);
    expect(DEFAULT_SETTINGS).toBe(DEFAULT_HOST_SETTINGS);
  });

  it('passes checkConfig, and a copy of it starts a match', () => {
    const config = fixtureConfig({ settings: { ...DEFAULT_HOST_SETTINGS } });
    expect(config.settings).toEqual(DEFAULT_HOST_SETTINGS);
    expect(start(tally, { settings: { ...DEFAULT_HOST_SETTINGS } }).h.phase).toBe('countdown');
  });
});

describe('hostGameState', () => {
  it('returns the game state inside a host state, itself and not a copy', () => {
    const table = new Table();
    expect(hostGameState(table.h)).toBe(table.h.state);
    expect(hostGameState(table.h).round).toBe(0);
    table.playTo(2);
    expect(hostGameState(table.h)).toBe(table.h.state);
    expect(hostGameState(table.h).round).toBe(2);
    expect(engine.hostGameState).toBe(hostGameState);
  });
});

describe('the testing hooks added to the contract (types only)', () => {
  it('a game may give hiddenBatch and tables, and may leave both out', () => {
    const table: TestTable<TallyOptions> = { label: 'three seats', options: fixtureConfig().options, teams: [null, null, null] };
    const without: GameTesting<Tally> = { hiddenVariant: () => null };
    const withBoth: GameTesting<Tally> = {
      hiddenVariant: () => null,
      hiddenBatch: (_state, viewer, batch, _rng) => (viewer === 'spectator' ? null : batch.map((move) => ({ seat: move.seat, action: { n: move.action.n, tag: 'other' } }))),
      tables: [table],
    };
    expect(without.hiddenBatch).toBeUndefined();
    expect(without.tables).toBeUndefined();
    expect(withBoth.tables![0]!.teams.length).toBe(3);
    expect(withBoth.hiddenBatch!(fixtureConfig().options as unknown as Tally['state'], 0, [{ seat: 0, action: { n: 1, tag: 'a' } }], null as never))
      .toEqual([{ seat: 0, action: { n: 1, tag: 'other' } }]);
  });
});
