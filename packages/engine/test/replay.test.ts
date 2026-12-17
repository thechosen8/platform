// checkConfig, initialState and applyStep (engine contract, sections 2 and 9), and "replay equals
// live": a match played through the host and the same match rebuilt from its config and step records
// give the same state and events after every step.
import { describe, expect, it } from 'vitest';
import type { GameEvent, MatchConfig, Seat } from '../src/contract.ts';
import { applyStep, checkConfig, initialState } from '../src/replay.ts';
import { createRng, deriveSeed, publicSeedOf } from '../src/rng.ts';
import { fixtureConfig, tally, tallyEntry } from './fixture-game.ts';
import type { TallyEvent, TallyOptions, TallyState } from './fixture-game.ts';
import { deepFreeze, sent, Table } from './host-harness.ts';
import type { Effect } from './host-harness.ts';

function codeOf(config: unknown): string {
  const verdict = checkConfig(tallyEntry, config as MatchConfig);
  return verdict.ok ? 'ok' : verdict.code;
}

function change(over: (config: MatchConfig<TallyOptions>) => unknown): unknown {
  const config = fixtureConfig();
  return over(config) ?? config;
}

describe('checkConfig', () => {
  it('accepts the fixture config, with and without teams', () => {
    expect(checkConfig(tallyEntry, fixtureConfig())).toEqual({ ok: true });
    const teams = fixtureConfig({ seats: [0, 1, 2, 3].map((seat) => ({ seat, team: seat % 2, occupant: { kind: 'human' as const } })) });
    expect(checkConfig(tallyEntry, teams)).toEqual({ ok: true });
    expect(codeOf(fixtureConfig({ clock: { firstTurnMs: 60_000, matchCapMs: 600_000 } }))).toBe('ok');
  });

  it('never throws, whatever it is given', () => {
    for (const junk of [undefined, null, 0, 'config', [], {}, { v: 1 }, { ...fixtureConfig(), seats: 'three' }, { ...fixtureConfig(), clock: null }, { ...fixtureConfig(), settings: [] }]) {
      expect(codeOf(junk)).not.toBe('ok');
    }
  });

  it('refuses a config of another shape or protocol version', () => {
    expect(codeOf(null)).toBe('CONFIG_SHAPE');
    expect(codeOf(change((c) => ({ ...c, v: 2 })))).toBe('CONFIG_VERSION');
  });

  it('refuses another game or rules version', () => {
    expect(codeOf(change((c) => { c.gameId = 'another'; }))).toBe('CONFIG_GAME');
    expect(codeOf(change((c) => { c.rulesVersion = 2; }))).toBe('CONFIG_GAME');
  });

  it('refuses seats that are not dense from 0 or outside the game\'s range', () => {
    expect(codeOf(change((c) => { c.seats = c.seats.slice(0, 1); }))).toBe('CONFIG_SEATS');
    expect(codeOf(change((c) => { c.seats[2]!.seat = 5; }))).toBe('CONFIG_SEATS');
    expect(codeOf(change((c) => { c.seats = [...c.seats].reverse(); }))).toBe('CONFIG_SEATS');
    expect(codeOf(change((c) => { c.seats = Array.from({ length: 9 }, (_, seat) => ({ seat, team: null, occupant: { kind: 'human' } })); }))).toBe('CONFIG_SEATS');
    expect(codeOf(change((c) => ({ ...c, seats: [...c.seats.slice(0, 2), { seat: 2, team: null, occupant: { kind: 'ghost' } }] })))).toBe('CONFIG_SEATS');
  });

  it('refuses teams for only some seats', () => {
    expect(codeOf(change((c) => { c.seats[0]!.team = 1; }))).toBe('CONFIG_TEAMS');
    expect(codeOf(change((c) => ({ ...c, seats: c.seats.map((s) => ({ ...s, team: 0.5 })) })))).toBe('CONFIG_TEAMS');
  });

  it('refuses a bot or a stand-in the entry does not have', () => {
    expect(codeOf(change((c) => { c.seats[2]!.occupant = { kind: 'bot', bot: 'nobody' }; }))).toBe('CONFIG_BOTS');
    expect(codeOf(change((c) => { c.seats[2]!.occupant = { kind: 'bot', bot: 'toString' }; }))).toBe('CONFIG_BOTS');
    expect(codeOf(change((c) => { c.standInBot = 'nobody'; }))).toBe('CONFIG_BOTS');
  });

  it('refuses options the game\'s schema refuses', () => {
    expect(codeOf(change((c) => ({ ...c, options: { rounds: 'many' } })))).toBe('CONFIG_OPTIONS');
  });

  it('refuses a clock or settings with values out of range', () => {
    expect(codeOf(fixtureConfig({ clock: { turnMs: 0 } }))).toBe('CONFIG_CLOCK');
    expect(codeOf(fixtureConfig({ clock: { bankMs: -1 } }))).toBe('CONFIG_CLOCK');
    expect(codeOf(fixtureConfig({ clock: { incrementMs: 0.5 } }))).toBe('CONFIG_CLOCK');
    expect(codeOf(fixtureConfig({ clock: { firstTurnMs: 0 } }))).toBe('CONFIG_CLOCK');
    expect(codeOf(fixtureConfig({ clock: { matchCapMs: Number.NaN } }))).toBe('CONFIG_CLOCK');
    expect(codeOf(fixtureConfig({ settings: { countdownMs: -1 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { botBudgetMs: 0 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { forfeitMissed: 0 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { forfeitOfflineMs: 0 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { snapshotEvery: 0 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { botReactMs: 1.5 } }))).toBe('CONFIG_SETTINGS');
    expect(codeOf(fixtureConfig({ settings: { resumeMinMs: -5 } }))).toBe('CONFIG_SETTINGS');
  });

  it('refuses a seed that is not 64 lower-case hex characters', () => {
    expect(codeOf(fixtureConfig({ seed: 'abc' }))).toBe('CONFIG_SEED');
    expect(codeOf(fixtureConfig({ seed: fixtureConfig().seed.toUpperCase() }))).toBe('CONFIG_SEED');
  });
});

describe('initialState and applyStep', () => {
  it('initialState gives setup the seats, the options, the public seed and the two streams of section 5', () => {
    const config = fixtureConfig();
    let given: Parameters<typeof tally.setup>[0] | null = null;
    const spy = { ...tally, setup: (input: Parameters<typeof tally.setup>[0]): TallyState => { given = input; return tally.setup(input); } };
    const state = initialState(spy, config);
    const input = given!;
    expect(input.seats).toEqual([{ seat: 0, team: null }, { seat: 1, team: null }, { seat: 2, team: null }]);
    expect(input.options).toBe(config.options);
    expect(input.publicSeed).toBe(publicSeedOf(config.seed));
    expect(Object.keys(input).sort()).toEqual(['options', 'publicRng', 'publicSeed', 'secretRng', 'seats']);
    // The streams are the ones section 5 names: the state setup built from them says so.
    const expected = tally.setup({
      seats: input.seats, options: config.options, publicSeed: publicSeedOf(config.seed),
      publicRng: createRng(publicSeedOf(config.seed)), secretRng: createRng(deriveSeed(config.seed, 2)),
    });
    expect(state).toEqual(expected);
    expect(initialState(tally, config)).toEqual(state);
    expect(JSON.stringify(state)).not.toContain(config.seed);
  });

  it('applyStep resolves with the step\'s own stream and changes nothing it was given', () => {
    const config = deepFreeze(fixtureConfig());
    const state = deepFreeze(initialState(tally, config));
    const batch = deepFreeze([{ seat: 0, action: { n: 2, tag: 'a' } }, { seat: 2, action: { n: 1, tag: 'b' } }]);
    const one = applyStep(tally, config, state, { step: 1, batch });
    expect(one).toEqual(tally.resolve(state, batch, createRng(deriveSeed(config.seed, 3, 1))));
    expect(applyStep(tally, config, state, { step: 1, batch })).toEqual(one);
    // Another step number is another stream.
    const other = applyStep(tally, config, state, { step: 2, batch });
    expect(other.state.cards).not.toEqual(one.state.cards);
  });

  it('applyStep hands resolve only seat and action, also when given stored batch entries', () => {
    const config = fixtureConfig();
    const state = initialState(tally, config);
    let seen: unknown = null;
    const spy = { ...tally, resolve: (s: TallyState, batch: Parameters<typeof tally.resolve>[1], rng: Parameters<typeof tally.resolve>[2]) => { seen = batch; return tally.resolve(s, batch, rng); } };
    const stored = [{ seat: 1, action: { n: 3, tag: 'x' }, by: 'player' as const }];
    applyStep(spy, config, state, { step: 1, batch: stored });
    expect(seen).toEqual([{ seat: 1, action: { n: 3, tag: 'x' } }]);
  });
});

/** The events one viewer gets: those to everyone and, for a seat, those that list it. */
function eventsFor(events: GameEvent<TallyEvent>[], viewer: Seat | 'spectator'): TallyEvent[] {
  return events.filter((e) => e.to === 'all' || (typeof viewer === 'number' && e.to.includes(viewer))).map((e) => e.data);
}

describe('replay equals live', () => {
  it('rebuilds every state, view and event of a match from its config and step records', () => {
    // A match with everything in it: windows, a revisable round, a round for two seats, passes by a
    // failing bot, a timeout, a leave.
    const table = new Table({
      options: {
        rounds: 14,
        defaultMode: 'pass',
        plan: { 2: { when: 'any', turnMs: 3000 }, 3: { revisable: true }, 5: { seats: [0, 2] }, 6: { when: 'any', turnMs: 3000 }, 9: { seats: [1] } },
      },
      settings: { snapshotEvery: 5 },
    });
    const live: { step: number; state: TallyState; effects: Effect[] }[] = [];
    const record = (effects: Effect[]): void => {
      if (effects.some((e) => e.t === 'persistStep')) live.push({ step: table.h.step, state: table.h.state, effects });
    };
    const start = table.h.state;

    record(table.finishStep(100));                    // 1
    record(table.finishStep(100));                    // 2
    record(table.submit(1, 500, 4, { tag: 'window' }));   // 3: a window won by seat 1
    table.submit(0, 100, 1, { tag: 'draft' });
    table.submit(0, 200, 5, { tag: 'final' });
    record(table.finishStep(300));                    // 4: revised
    table.submit(0, 100);
    table.submit(1, 100);
    record(table.tick(2000));                         // 5: the bot is late and its default is a pass
    record(table.finishStep(100));                    // 6: two seats asked
    record(table.tick(3000));                         // 7: a window nobody used
    table.bot(2, 100);
    table.submit(1, 100);
    table.tick(50_000);                               // seat 0 runs out of time
    record(table.bot(0, 50_100, { n: 3, tag: 'stand-in' }));   // 8
    record(table.finishStep(100));                    // 9
    table.resign(1, 100);
    record(table.finishStep(200));                    // 10
    while (table.h.phase === 'running') record(table.finishStep(100));
    expect(table.h.phase).toBe('finished');
    expect(live.map((l) => l.step)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(table.steps[4]!.batch.map((m) => m.seat)).toEqual([0, 1]);   // the pass is missing from the batch

    // The replay: config and steps, through a JSON round trip as a store would give them back.
    const config = JSON.parse(JSON.stringify(table.config)) as MatchConfig<TallyOptions>;
    const steps = JSON.parse(JSON.stringify(table.steps)) as typeof table.steps;
    let state = initialState(tally, config);
    expect(state).toEqual(start);
    for (const stored of steps) {
      const replayed = applyStep(tally, config, state, { step: stored.step, batch: stored.batch });
      state = replayed.state;
      const played = live[stored.step - 1]!;
      expect(state).toEqual(played.state);
      const messages = sent(played.effects, 'step').filter((s) => s.msg.step === stored.step);
      expect(messages.map((s) => s.to)).toEqual([0, 1, 'spectator']);
      for (const { to, msg } of messages) {
        expect(msg.events).toEqual(eventsFor(replayed.events, to as Seat | 'spectator'));
        expect(msg.view).toEqual(tally.view(state, to as Seat | 'spectator'));
      }
    }
    for (const snapshot of table.snapshots) {
      let at = initialState(tally, config);
      for (const stored of steps.slice(0, snapshot.step)) at = applyStep(tally, config, at, stored).state;
      expect(snapshot.host.state).toEqual(at);
    }
    expect(state).toEqual(table.h.state);
  });
});
