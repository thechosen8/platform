// The match driver: a shell for the pure match host that plays one whole match in memory
// (host contract, section 12). It carries out the host's effects the way a server would: bots are
// run from the game's entry, a seat can be played by a script, and everything the host asks to be
// written is kept. Time is simulated: it stands still while a bot or a script thinks, and moves
// only when the host has nothing else to wait for than its own `schedule`. Nothing here reads a
// clock or draws a random number of its own, so a run is a function of its input.
//
// The host's state is opaque to a shell (host contract, section 12): the driver knows the step from
// the records it was told to write, the time from its own clock, who left from the leave records and
// everything else from effects and `hostSync`. The one thing it reads inside a host state is the
// game's state, of the first state and of a snapshot, until the engine gives that an accessor (T052).
//
// The property kit plays its matches through this driver, and so does the simulator.

import { checkConfig, checkOutcome, createRng, hostSync, reduceHost, resumeHost, startHost } from '@chosen8/engine';
import type {
  ClockSpec, GameDefinition, GameEntry, GameEvent, GameTypes, HostEffect, HostInput, HostMessage, HostResult, HostSettings,
  HostState, LeaveRecord, MatchConfig, MatchResult, Reply, Seat, SeatSetup, Snapshot, StepRecord,
} from '@chosen8/engine';
import { deepFreeze } from './compare.ts';

/** When a driven match starts unless told otherwise: a fixed moment, never the present one. */
export const START_TIME = 1_800_000_000_000;

/** The host's default settings (host contract, section 2). The engine exports none, so they are repeated here. */
export const DEFAULT_SETTINGS: Readonly<HostSettings> = Object.freeze({
  countdownMs: 5000,
  botBudgetMs: 2000,
  resumeMinMs: 15000,
  botReactMs: 1200,
  forfeitMissed: 2,
  forfeitOfflineMs: 180000,
  snapshotEvery: 25,
});

/** The driver was given something it cannot play: a table the game refuses, a snapshot of another match. */
export class DriverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriverError';
  }
}

/**
 * One table: the game's options and each seat's team (null in free-for-all), with a name for
 * reports. A match config's seats and options are both built from this one value. A game exports a
 * function that makes its tables (refbid: `refbidTable`), so the two cannot disagree.
 */
export interface TableSpec<O> {
  label: string;
  options: O;
  teams: readonly (number | null)[];   // by seat; its length is the number of seats
}

/**
 * A player made of code. It is called when its seat is asked to act, with the view that seat was
 * sent, and returns what the seat submits. `null` or `undefined` submits nothing: time then passes
 * until the host's own rules play the seat. It is asked once per decision.
 */
export type Script<G extends GameTypes> = (view: G['view'], seat: Seat, step: number) => unknown;

export interface PlayInput<G extends GameTypes> {
  table: TableSpec<G['options']>;
  seed: string;                                    // the match seed, 64 lower-case hex characters
  bots?: readonly string[];                        // bot ids, dealt to the seats in turn; default: every bot of the entry
  scripts?: Readonly<Record<number, Script<G>>>;   // seats played by a script; they are the match's human seats
  clock?: ClockSpec;                               // default: the game's first clock preset by name
  settings?: Partial<HostSettings>;                // over the host's defaults
  startAt?: number;                                // default START_TIME
  maxSteps?: number;                               // stop after this many steps; default: the game's `maxSteps`
  freeze?: boolean;                                // freeze every argument of every rules call deeply
}

export type RulesFn = 'setup' | 'decision' | 'view' | 'validate' | 'defaultAction' | 'resolve' | 'outcome' | 'facts' | 'maxSteps';

/** A rules function that threw, or an outcome the engine's `checkOutcome` refuses. */
export interface RulesFault {
  fn: RulesFn;
  step: number;      // steps resolved when it was called
  message: string;
}

export type MatchEnd<G extends GameTypes> =
  | { how: 'finished'; result: MatchResult<G> }
  | { how: 'aborted'; reason: string; fault: RulesFault | null }   // `fault`: what failed, for a `game-fault`. With
                                                                     // `fn: 'maxSteps'` the host stopped a match that
                                                                     // outran the game's own `maxSteps`
  | { how: 'step-limit' };                                           // still running after `limit` steps, where the
                                                                     // input's `maxSteps` is below the game's

export interface BotCall {
  step: number;
  seat: Seat;
  bot: string;
  action: unknown;    // what the bot answered; undefined when it threw, and when it answered nothing at all
  error?: string;     // what it threw
}

/** Everything one driven match produced. */
export interface MatchRun<G extends GameTypes> {
  entry: GameEntry<G>;
  input: PlayInput<G>;
  config: MatchConfig<G['options']>;
  limit: number;                               // the step limit the driver played under
  host: HostState<G>;                          // the host's last state, opaque: for `hostSync` and `reduceHost`
  now: number;                                 // the driver's clock: the simulated time at the end
  end: MatchEnd<G>;
  steps: StepRecord<G['action']>[];
  leaves: LeaveRecord[];
  snapshots: Snapshot<G>[];
  states: G['state'][];                        // states[n]: the game's state after n steps
  events: GameEvent<G['event']>[][];           // events[n - 1]: every event of step n, whoever it was for
  effects: HostEffect<G>[];                    // every effect of this run, in order
  messages: { to: Seat | 'spectator' | 'all'; msg: HostMessage<G> }[];
  replies: { seat: Seat; cmdId: string; reply: Reply }[];
  botCalls: BotCall[];
  faults: RulesFault[];
}

/** What one viewer was sent in a run, in order: the messages for it alone and those for everyone. */
export function messagesFor<G extends GameTypes>(run: MatchRun<G>, viewer: Seat | 'spectator'): HostMessage<G>[] {
  return run.messages.filter((sent) => sent.to === viewer || sent.to === 'all').map((sent) => sent.msg);
}

function seatSetups(config: MatchConfig): SeatSetup[] {
  return config.seats.map(({ seat, team }) => ({ seat, team }));
}

/**
 * The config of a match at a table. The seats and the options both come from `input.table`, the
 * options as the game's own schema returns them, and the finished config has passed `checkConfig`.
 */
export function matchConfig<G extends GameTypes>(entry: GameEntry<G>, input: PlayInput<G>): MatchConfig<G['options']> {
  const def = entry.definition;
  const { table } = input;
  let options: G['options'];
  try {
    const parsed = def.optionsSchema['~standard'].validate(table.options);
    if (parsed instanceof Promise || parsed.issues !== undefined) throw new Error('refused');
    options = parsed.value;
  } catch {
    throw new DriverError(`Table "${table.label}": the game's options schema refuses its options.`);
  }
  const bots = input.bots ?? Object.keys(entry.bots);
  if (bots.length === 0) throw new DriverError('The driver needs at least one bot to seat.');
  const preset = Object.keys(def.clockPresets).sort()[0];
  const clock = input.clock ?? (preset === undefined ? undefined : def.clockPresets[preset]);
  if (clock === undefined) throw new DriverError('The game has no clock preset and the input names no clock.');
  const scripts = input.scripts ?? {};
  const config: MatchConfig<G['options']> = {
    v: 1,
    gameId: def.id,
    rulesVersion: def.rulesVersion,
    seats: table.teams.map((team, seat) => ({
      seat, team, occupant: Object.hasOwn(scripts, seat) ? { kind: 'human' } : { kind: 'bot', bot: bots[seat % bots.length]! },
    })),
    options,
    clock: { ...clock },
    seed: input.seed,
    standInBot: entry.standInBot,
    settings: { ...DEFAULT_SETTINGS, ...input.settings },
  };
  const verdict = checkConfig(entry, config);
  if (!verdict.ok) throw new DriverError(`Table "${table.label}": the engine refuses the config (${verdict.code}).`);
  return config;
}

/** What the driver learns from inside the rules calls of one match. */
interface Probe<G extends GameTypes> {
  step: number;                                                       // steps resolved when the current input was fed
  faults: RulesFault[];
  resolved: { state: G['state']; events: GameEvent<G['event']>[] }[];   // what `resolve` returned during the current input
}

/**
 * The definition with every rules function watched: a function that throws is noted before the host
 * absorbs it or aborts the match (an `abort` says no more than `game-fault`), an invalid outcome is
 * noted, and what `resolve` returns is kept, because events addressed to a bot's seat are in no
 * effect. With `freeze`, every argument is frozen deeply first, so a write throws (engine contract,
 * section 3, rule 2). The game's functions are called with the same arguments as without the watch.
 */
function watched<G extends GameTypes>(def: GameDefinition<G>, probe: Probe<G>, seats: SeatSetup[], freeze: boolean): GameDefinition<G> {
  function call<T>(fn: RulesFn, args: unknown[], run: () => T): T {
    if (freeze) for (const arg of args) deepFreeze(arg);
    try {
      return run();
    } catch (error) {
      probe.faults.push({ fn, step: probe.step, message: String(error) });
      throw error;
    }
  }
  const out: GameDefinition<G> = {
    ...def,
    setup: (input) => call('setup', [input], () => def.setup(input)),
    decision: (state) => call('decision', [state], () => def.decision(state)),
    view: (state, viewer) => call('view', [state], () => def.view(state, viewer)),
    validate: (view, seat, action) => call('validate', [view, action], () => def.validate(view, seat, action)),
    defaultAction: (view, seat) => call('defaultAction', [view], () => def.defaultAction(view, seat)),
    resolve(state, batch, rng) {
      const result = call('resolve', [state, batch], () => def.resolve(state, batch, rng));
      probe.resolved.push(result);
      return result;
    },
    outcome(state) {
      const result = call('outcome', [state], () => def.outcome(state));
      const verdict = checkOutcome(result, seats);
      if (!verdict.ok) probe.faults.push({ fn: 'outcome', step: probe.step, message: `returned an invalid outcome (${verdict.code})` });
      return result;
    },
  };
  const { facts } = def;
  if (facts !== undefined) out.facts = (state, outcome) => call('facts', [state, outcome], () => facts(state, outcome));
  return out;
}

interface Session<G extends GameTypes> {
  run: MatchRun<G>;
  def: GameDefinition<G>;
  probe: Probe<G>;
  queue: HostEffect<G>[];       // bot requests and scripted seats' decisions, waiting to be carried out
  now: number;                  // the driver's own clock: the time of the last input it fed
  scheduleAt: number | null;
  commands: number;
  ended: boolean;
}

function session<G extends GameTypes>(entry: GameEntry<G>, config: MatchConfig<G['options']>, input: PlayInput<G>): Session<G> {
  const seats = seatSetups(config);
  let limit = input.maxSteps;
  if (limit === undefined) {
    try {
      limit = entry.definition.maxSteps({ seats, options: config.options });
    } catch (error) {
      throw new DriverError(`The game's maxSteps threw: ${String(error)}`);
    }
  }
  if (!Number.isSafeInteger(limit) || limit < 0) throw new DriverError(`The step limit is ${String(limit)}; it must be a whole number.`);
  const probe: Probe<G> = { step: 0, faults: [], resolved: [] };
  const run: MatchRun<G> = {
    entry, input, config, limit,
    host: null as unknown as HostState<G>, now: 0, end: { how: 'step-limit' },
    steps: [], leaves: [], snapshots: [], states: [], events: [], effects: [], messages: [], replies: [], botCalls: [],
    faults: probe.faults,
  };
  return { run, def: watched(entry.definition, probe, seats, input.freeze === true), probe, queue: [], now: 0, scheduleAt: null, commands: 0, ended: false };
}

function scriptOf<G extends GameTypes>(s: Session<G>, seat: Seat): Script<G> | undefined {
  const scripts = s.run.input.scripts;
  return scripts !== undefined && Object.hasOwn(scripts, seat) ? scripts[seat] : undefined;
}

/** Carries out what needs no thought (keeping what the host writes and sends) and queues the rest. */
function take<G extends GameTypes>(s: Session<G>, result: HostResult<G>, faultsBefore: number): void {
  const { run } = s;
  run.host = result.h;
  run.now = s.now;
  let resolved = 0;
  for (const effect of result.effects) {
    run.effects.push(effect);
    switch (effect.t) {
      case 'persistStep': {
        const made = s.probe.resolved[resolved++];
        if (made === undefined) throw new DriverError(`Step ${effect.record.step} was written, but the game's resolve was not seen to run.`);
        run.steps.push(effect.record);
        run.states.push(made.state);
        run.events.push(made.events);
        break;
      }
      case 'persistLeave': run.leaves.push(effect.record); break;
      case 'snapshot': run.snapshots.push(effect.snapshot); break;
      case 'reply': run.replies.push({ seat: effect.seat, cmdId: effect.cmdId, reply: effect.reply }); break;
      case 'send':
        run.messages.push({ to: effect.to, msg: effect.msg });
        if (typeof effect.to === 'number' && effect.msg.t === 'step' && scriptOf(s, effect.to) !== undefined
          && effect.msg.decision !== null && effect.msg.decision.seats.includes(effect.to)) s.queue.push(effect);
        break;
      case 'runBot': s.queue.push(effect); break;
      case 'schedule': s.scheduleAt = effect.at; break;
      case 'finish':
        run.end = { how: 'finished', result: effect.result };
        s.ended = true;
        break;
      case 'abort': {
        // What failed: the last thing noted during this input that the host does not absorb.
        // The host itself names one cause no rules call shows: a match that outran `maxSteps`.
        const noted = run.faults.slice(faultsBefore).filter((fault) => fault.fn !== 'validate' && fault.fn !== 'defaultAction');
        const outran: RulesFault | null = effect.fault?.fn === 'maxSteps' ? { fn: 'maxSteps', step: stepOf(s), message: effect.fault.message } : null;
        run.end = { how: 'aborted', reason: effect.reason, fault: effect.reason === 'game-fault' ? outran ?? noted[noted.length - 1] ?? null : null };
        s.ended = true;
        break;
      }
    }
  }
  s.probe.resolved.length = 0;
}

/** Steps resolved so far: the host has every one of them written. */
function stepOf<G extends GameTypes>(s: Session<G>): number {
  return s.run.steps.length;
}

function feed<G extends GameTypes>(s: Session<G>, input: HostInput): void {
  s.now = input.now;
  s.probe.step = stepOf(s);
  s.probe.resolved.length = 0;
  const faultsBefore = s.run.faults.length;
  take(s, reduceHost(s.run.host, input, s.def), faultsBefore);
}

function going<G extends GameTypes>(s: Session<G>): boolean {
  return !s.ended && stepOf(s) < s.run.limit;
}

/** A scripted seat answers the decision it was shown. */
function ask<G extends GameTypes>(s: Session<G>, seat: Seat, view: G['view'], step: number): void {
  const script = scriptOf(s, seat);
  if (script === undefined || step !== stepOf(s)) return;
  const action = script(view, seat, step);
  if (action === null || action === undefined) return;
  feed(s, { t: 'submit', now: s.now, seat, step, cmdId: `kit-${++s.commands}`, action });
}

/** Runs the match until it ends or reaches the step limit. */
function drive<G extends GameTypes>(s: Session<G>): void {
  const { run } = s;
  const mostTicks = 10 * (run.limit + 10) * run.config.seats.length;
  for (let ticks = 0; ; ticks++) {
    while (s.queue.length > 0 && going(s)) {
      const effect = s.queue.shift()!;
      if (effect.t === 'send') {
        if (typeof effect.to === 'number' && effect.msg.t === 'step') ask(s, effect.to, effect.msg.view, effect.msg.step);
        continue;
      }
      // A request for a step that has resolved since it was queued is dropped, as a server drops it.
      if (effect.t !== 'runBot' || effect.step !== stepOf(s)) continue;
      // The bot answers at the moment it was asked: time stands still while it thinks (host contract, section 7).
      let action: unknown;
      try {
        action = run.entry.bots[effect.bot]!.decide(effect.view, effect.seat, createRng(effect.rngSeed), effect.budgetMs);
      } catch (error) {
        // A bot that throws gives no answer; its slot runs out of time like any other.
        run.botCalls.push({ step: effect.step, seat: effect.seat, bot: effect.bot, action: undefined, error: String(error) });
        continue;
      }
      // `undefined` is no answer a bot may give (an action, or null to pass). The call is kept as it
      // was, for the bots property to report, and the host is told the seat passes.
      run.botCalls.push({ step: effect.step, seat: effect.seat, bot: effect.bot, action });
      feed(s, { t: 'botAction', now: s.now, seat: effect.seat, step: effect.step, action: action ?? null });
    }
    if (s.ended) return;
    if (stepOf(s) >= run.limit) {
      run.end = { how: 'step-limit' };
      return;
    }
    // Nobody has anything left to do now, so time moves on to the host's next moment.
    if (s.scheduleAt === null) throw new DriverError('The match goes on, but the host scheduled nothing.');
    if (ticks >= mostTicks) throw new DriverError(`The match stalled at step ${stepOf(s)}: time passes and nothing resolves.`);
    feed(s, { t: 'tick', now: Math.max(s.scheduleAt, s.now) });
  }
}

/** Plays one match at a table, from `startHost` to its end or to the step limit. */
export function playMatch<G extends GameTypes>(entry: GameEntry<G>, input: PlayInput<G>): MatchRun<G> {
  const config = matchConfig(entry, input);
  const s = session(entry, config, input);
  const humans = config.seats.filter((seat) => seat.occupant.kind === 'human').map((seat) => seat.seat);
  s.now = input.startAt ?? START_TIME;
  const started = startHost(s.def, { config, connected: humans, now: s.now });
  if (!started.effects.some((effect) => effect.t === 'abort')) s.run.states.push(started.h.state);
  take(s, started, 0);
  drive(s);
  return s.run;
}

/**
 * Restarts a match that `playMatch` played, the way a server restarts (host contract, section 11):
 * from one of its snapshots, the step records after it up to step `steps`, and the leaves written
 * by then. The restart happens at the moment of the last record kept. Scripted seats reconnect at
 * once and are shown the open decision. Then the match is played on to its end.
 *
 * The returned run holds the whole match's records and its states from the snapshot on; its
 * effects, messages, replies and bot calls are those after the restart.
 */
export function resumeMatch<G extends GameTypes>(played: MatchRun<G>, from: { snapshot: Snapshot<G>; steps: number }): MatchRun<G> {
  const { snapshot, steps: kept } = from;
  if (!Number.isInteger(kept) || kept < snapshot.step || kept > played.steps.length) {
    throw new DriverError(`A restart from the snapshot of step ${snapshot.step} keeps between ${snapshot.step} and ${played.steps.length} steps, not ${kept}.`);
  }
  const s = session(played.entry, played.config, played.input);
  const { run } = s;
  const records = played.steps.slice(snapshot.step, kept);
  const leaves = played.leaves.filter((leave) => leave.step <= kept);
  run.steps.push(...played.steps.slice(0, kept));
  run.leaves.push(...leaves);
  run.snapshots.push(...played.snapshots.filter((taken) => taken.step <= kept));
  run.states.push(...played.states.slice(0, snapshot.step), snapshot.host.state);
  run.events.push(...played.events.slice(0, snapshot.step));

  s.probe.step = snapshot.step;
  // The moment of the last thing written: the last record kept, which for a snapshot alone is the
  // step it was taken after, and the start of the match for the snapshot of step 0.
  const last = played.steps[kept - 1];
  s.now = last === undefined ? played.input.startAt ?? START_TIME : last.at;
  const resumed = resumeHost(s.def, { snapshot, steps: records, leaves, now: s.now });
  for (const made of s.probe.resolved) {
    run.states.push(made.state);
    run.events.push(made.events);
  }
  s.probe.resolved.length = 0;
  take(s, resumed, 0);

  for (const { seat, occupant } of run.config.seats) {
    if (occupant.kind !== 'human' || scriptOf(s, seat) === undefined || !going(s)) continue;
    feed(s, { t: 'conn', now: s.now, seat, up: true });
    if (!going(s) || run.leaves.some((leave) => leave.seat === seat)) continue;
    const picture = hostSync(run.host, s.def, seat);
    if (picture.decision !== null && picture.decision.seats.includes(seat)) ask(s, seat, picture.view, picture.step);
  }
  drive(s);
  return run;
}
