// The properties every game must have (spec FR-029; engine contract, sections 3, 5, 6 and 10),
// checked the same way for any game: `runGameProperties(entry, testing, config)`.
//
// For each table and match seed the kit plays one match through the real host with the entry's
// bots (the baseline), and each property looks at that match or plays it again in another way.
// Every run is a function of the run seed: time is simulated, the clock and `Math.random` are
// pinned while game code runs, and every choice the kit makes is drawn from a seed derived from
// the match seed. So a failure is reproduced by its report.

import { applyStep, checkOutcome, createRng, deriveSeed, initialState, publicSeedOf } from '@chosen8/engine';
import type { ClockSpec, GameDefinition, GameEntry, GameEvent, GameTesting, GameTypes, HostSettings, Move, Seat, SeatSetup } from '@chosen8/engine';
import * as fc from 'fast-check';
import { withAmbient } from './ambient.ts';
import type { Ambient } from './ambient.ts';
import { plainJsonFault } from './canonical-hash.ts';
import { difference, fingerprint, reorderKeys } from './compare.ts';
import { DriverError, matchConfig, playMatch, resumeMatch } from './driver.ts';
import type { MatchEnd, MatchRun, PlayInput, TableSpec } from './driver.ts';
import { PROPERTIES, REPLAY_VARIABLE, formatFailure, parseReplay, reproduceCommand, reproducePowerShell } from './report.ts';
import type { KitFailure, PropertyName, Replay } from './report.ts';

export interface KitConfig<G extends GameTypes> {
  seed: string;                                    // the run seed, 64 lower-case hex characters; every match seed is derived from it
  tables?: readonly TableSpec<G['options']>[];     // the tables to play; default: the game's own, `GameTesting.tables`
  matches?: number;                                // matches per table; default 2
  only?: readonly PropertyName[];                  // default: every property
  fuzzRuns?: number;                               // generated actions per match for `validate`; default 100
  command?: string;                                // the command that runs this kit call, for reproduce lines; default `bun run test`
  replay?: Replay | null;                          // check one case only: what a reproduce line names. null: the whole
                                                   // run, whatever the environment names (`runGameProperties`)
  settings?: Partial<HostSettings>;                // host settings for the kit's matches, over the defaults and `snapshotEvery: 5`
  clock?: ClockSpec;                               // the clock of the kit's matches; default: the game's first preset by name
}

export interface KitReport {
  game: { id: string; rulesVersion: number };
  failures: KitFailure[];                          // at most one per property: the first the kit found
  failed: PropertyName[];
  checked: Record<PropertyName, number>;           // matches each property looked at
  variants: number;                                // hidden variants the game gave the non-interference check
  throughNextStep: number;                         // of those, the ones also compared through the step after
  hiddenBatches: number;                           // other batches the game gave the non-interference check, each
                                                   // resolved and compared with the real batch of its step
  publicParts: number;                             // public parts compared by the public-seed check
  defaultActions: number;                          // default actions checked by the validate property
  bots: Record<string, number>;                    // every bot of the entry: the seats it played in this run
  replay: Replay | null;                           // the one case this run was limited to
}

/** The kit was asked for a run it cannot repeat or play. */
export class KitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KitError';
  }
}

// Seeds the kit derives. The match seeds come from the run seed, everything else from the match
// seed, so a case is repeated from its match seed alone. Domains from 100 are for tools (engine
// contract, section 5); 100 itself is the simulator's.
const D_MATCH = 110;      // a = table, b = match
const D_BOTS = 111;       // which bot sits where
const D_VARIANT = 112;    // a = step, b = viewer and draw: the hidden variant's random source
const D_SECRET = 113;     // a = n: other match seeds for the public-seed check
const D_FUZZ = 114;       // fast-check's seed
const D_AMBIENT = 115;    // the other Math.random
const D_RESUME = 116;     // which snapshots and restart points
const D_BATCH = 117;      // a = step, b = viewer and draw: the hidden batch's random source

const SEED_FORMAT = /^[0-9a-f]{64}$/;

/**
 * Hidden variants asked of the game for every state and viewer, and other batches for every step
 * and viewer when it gives `hiddenBatch`: one draw seldom reaches every kind of secret, and the kit
 * plays few matches. A caller that plays many (the simulator) can ask for fewer.
 */
const DRAWS = 3;

/** What the clock and `Math.random` say while the kit plays, and in the one other run of the determinism check. */
const PINNED: Ambient = { now: 1_750_000_000_000, random: () => 0.5 };
function otherAmbient(seed: string): Ambient {
  const rng = createRng(deriveSeed(seed, D_AMBIENT));
  return { now: 1_950_000_012_345, random: () => rng.next() };
}

interface Problem { step: number; message: string }

/** What the checks counted while they looked: nothing passes by checking nothing. */
export interface KitCounts {
  variants: number;          // hidden variants the game gave
  throughNextStep: number;   // of those, the ones also compared through the step after
  hiddenBatches: number;     // other batches the game gave, each resolved and compared
  publicParts: number;       // public parts compared
  defaultActions: number;    // default actions checked
}

interface Case<G extends GameTypes> {
  entry: GameEntry<G>;
  def: GameDefinition<G>;
  testing: GameTesting<G>;
  tables: readonly TableSpec<G['options']>[];      // the tables of the run: a restart sets one of them up first
  fuzzRuns: number;
  draws: number;                                   // hidden variants, and other batches, asked for each state and viewer
  seed: string;
  input: PlayInput<G>;
  baseline: MatchRun<G>;
  seats: SeatSetup[];
  viewers: (Seat | 'spectator')[];
  cursor: { step: number };                        // where a check is, for a failure that arrives as an exception
  stats: KitCounts;
}

function show(value: unknown): string {
  const text = fc.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function nameOf(viewer: Seat | 'spectator'): string {
  return viewer === 'spectator' ? 'the spectator' : `seat ${viewer}`;
}

function eventsFor<E>(events: readonly GameEvent<E>[], viewer: Seat | 'spectator'): E[] {
  return events.filter((event) => event.to === 'all' || (typeof viewer === 'number' && event.to.includes(viewer))).map((event) => event.data);
}

/** How a match ended, without the times, which a restart may move. */
function endOf<G extends GameTypes>(end: MatchEnd<G>): unknown {
  if (end.how === 'finished') return { how: end.how, result: { ...end.result, at: 0 } };
  if (end.how === 'aborted') return { how: end.how, reason: end.reason, fault: end.fault === null ? null : { fn: end.fault.fn, message: end.fault.message } };
  return end;
}

function endText<G extends GameTypes>(end: MatchEnd<G>): string {
  if (end.how === 'finished') return `finished (${end.result.end}) after ${end.result.step} steps`;
  if (end.how === 'aborted') return `aborted (${end.reason}${end.fault === null ? '' : `: ${end.fault.fn} ${end.fault.message}`})`;
  return 'still running at the step limit';
}

/**
 * The first difference between a match and the same match played another way, from step `from` on:
 * the state after every step, every step's events and batch, and how the match ended.
 */
function compareRuns<G extends GameTypes>(one: MatchRun<G>, other: MatchRun<G>, how: string, from = 0): Problem | null {
  const most = Math.max(one.states.length, other.states.length);
  for (let step = from; step < most; step++) {
    if (step >= one.states.length || step >= other.states.length) {
      return { step, message: `${how}, the match has ${other.states.length - 1} steps against ${one.states.length - 1} (it ${endText(other.end)}, against ${endText(one.end)})` };
    }
    if (step > from) {
      const batch = difference(one.steps[step - 1]!.batch, other.steps[step - 1]!.batch);
      if (batch !== null) return { step, message: `${how}, the batch of step ${step} differs at ${batch}` };
      const events = difference(one.events[step - 1], other.events[step - 1]);
      if (events !== null) return { step, message: `${how}, the events of step ${step} differ at ${events}` };
    }
    const state = difference(one.states[step], other.states[step]);
    if (state !== null) return { step, message: `${how}, the state after step ${step} differs at ${state}` };
  }
  const end = difference(endOf(one.end), endOf(other.end));
  if (end !== null) return { step: other.steps.length, message: `${how}, the match ${endText(other.end)}, against ${endText(one.end)} (${end})` };
  return null;
}

// ---- the properties ----

/** The same seed and table played again, with another clock and other `Math.random` values. */
function determinism<G extends GameTypes>(c: Case<G>): Problem | null {
  const again = withAmbient(otherAmbient(c.seed), () => playMatch(c.entry, c.input));
  const found = compareRuns(c.baseline, again, 'played a second time');
  if (found !== null) return found;
  const effects = difference(c.baseline.effects, again.effects) === null;
  return effects ? null : { step: 0, message: 'played a second time, the host\'s effects differ although every state and event is the same' };
}

/**
 * Plain JSON everywhere (engine contract, section 3, rule 3), and no meaning in key order (rule 4):
 * the match is replayed as a store would give it back (section 9). The options, every state and
 * every step record are stored as JSON and read back with their keys in the opposite order, the
 * match is set up from those options and continues from each read-back state, and it must give the
 * same states, events, views, decisions, outcomes and facts. The omniscient view is part of it on
 * every state of a match that ended, because a replay asks for it on each of them.
 */
function roundTrip<G extends GameTypes>(c: Case<G>): Problem | null {
  const { def, baseline: run } = c;
  const plain = (step: number, what: string, value: unknown): Problem | null => {
    const fault = plainJsonFault(value);
    return fault === null ? null : { step, message: `${what} is not plain JSON: ${fault.path} is ${fault.found}` };
  };
  const ended = run.end.how !== 'step-limit';
  for (let step = 0; step < run.states.length; step++) {
    c.cursor.step = step;
    const state = run.states[step];
    const found = plain(step, `the state after step ${step}`, state)
      ?? (step === 0 ? null : plain(step, `the batch of step ${step}`, run.steps[step - 1]!.batch))
      ?? (step === 0 ? null : plain(step, `an event of step ${step}`, run.events[step - 1]))
      ?? plain(step, `the decision after step ${step}`, def.decision(state))
      ?? plain(step, `the outcome after step ${step}`, def.outcome(state));
    if (found !== null) return found;
    for (const viewer of [...c.viewers, ...(ended ? ['omniscient' as const] : [])]) {
      const view = plain(step, `the view of ${viewer === 'omniscient' ? 'the omniscient viewer' : nameOf(viewer)} after step ${step}`, def.view(state, viewer));
      if (view !== null) return view;
    }
  }
  if (run.end.how === 'finished') {
    const facts = plain(run.steps.length, 'the facts', run.end.result.facts);
    if (facts !== null) return facts;
  }
  if (run.states.length === 0) return null;

  const stored = <T>(value: T): T => reorderKeys(JSON.parse(JSON.stringify(value)) as T);
  c.cursor.step = 0;
  const config = { ...run.config, options: stored(run.config.options) };
  const first = difference(run.states[0], initialState(def, config));
  if (first !== null) return { step: 0, message: `set up from options stored as JSON and read back with their keys in another order, the first state differs at ${first}` };

  let state = stored(run.states[0]);
  for (let step = 0; ; step++) {
    c.cursor.step = step;
    const straight = run.states[step];
    const how = `after step ${step}, with the state stored as JSON and read back with its keys in another order,`;
    const kept = difference(straight, state);
    if (kept !== null) return { step, message: `${how} the state differs at ${kept}` };
    for (const viewer of [...c.viewers, ...(ended ? ['omniscient' as const] : [])]) {
      const view = difference(def.view(straight, viewer), def.view(state, viewer));
      if (view !== null) return { step, message: `${how} the view of ${viewer === 'omniscient' ? 'the omniscient viewer' : nameOf(viewer)} differs at ${view}` };
    }
    const decision = difference(def.decision(straight), def.decision(state));
    if (decision !== null) return { step, message: `${how} the decision differs at ${decision}` };
    const outcome = difference(def.outcome(straight), def.outcome(state));
    if (outcome !== null) return { step, message: `${how} the outcome differs at ${outcome}` };

    const record = run.steps[step];
    if (record === undefined) {
      const { facts } = def;
      if (facts === undefined || run.end.how !== 'finished') return null;
      const placed = run.end.result.outcome;
      const told = difference(facts(straight, placed), facts(state, stored(placed)));
      return told === null ? null : { step, message: `${how} the facts differ at ${told}` };
    }
    c.cursor.step = step + 1;
    const next = applyStep(def, config, state, stored(record));
    const events = difference(run.events[step], next.events);
    if (events !== null) return { step: step + 1, message: `resolved from a state and a batch read back from JSON with their keys in another order, the events of step ${step + 1} differ at ${events}` };
    state = stored(next.state);
  }
}

/**
 * Restart (host contract, section 11): from the first snapshot, the last and one between, each with
 * the records up to a restart point drawn from the seed, and once after the match's last step. The
 * restarted match must end as the one played straight through. A server that restarts has not run
 * `setup` for this match, so before each restart the kit sets up another table of the run.
 */
function resume<G extends GameTypes>(c: Case<G>): Problem | null {
  const { baseline: run } = c;
  if (run.snapshots.length === 0) return null;
  const rng = createRng(deriveSeed(c.seed, D_RESUME));
  const total = run.steps.length;
  const lastIndex = run.snapshots.length - 1;
  const picks = new Map<string, { index: number; kept: number }>();
  for (const index of [0, rng.int(run.snapshots.length), lastIndex]) {
    const from = run.snapshots[index]!.step;
    const kept = from + rng.int(total - from + 1);
    picks.set(`${index}:${kept}`, { index, kept });
  }
  picks.set(`${lastIndex}:${total}`, { index: lastIndex, kept: total });

  const elsewhere = c.tables.find((table) => table.teams.length !== run.config.seats.length);
  try {
    for (const { index, kept } of picks.values()) {
      const snapshot = run.snapshots[index]!;
      c.cursor.step = kept;
      if (elsewhere !== undefined) {
        try {
          initialState(c.def, matchConfig(c.entry, { table: elsewhere, seed: c.seed }));
        } catch {
          // Another table's setup is only there to have run; what it says is that table's business.
        }
      }
      const resumed = resumeMatch(run, { snapshot, steps: kept });
      const found = compareRuns(run, resumed, `restarted from the snapshot of step ${snapshot.step} with the records up to step ${kept}`, snapshot.step);
      if (found !== null) return found;
    }
    return null;
  } finally {
    try {
      initialState(c.def, run.config);   // leave the game as this match's own setup left it
    } catch {
      // A setup that fails is the termination property's to report.
    }
  }
}

/** Every match ends: `decision` returns null within `maxSteps`, and no rules function fails on the way. */
function termination<G extends GameTypes>(c: Case<G>): Problem | null {
  const { baseline: run } = c;
  const { end } = run;
  // The host stops such a match itself and says so; the driver's own limit only shows when it was set below the game's.
  if (end.how === 'step-limit' || (end.how === 'aborted' && end.fault?.fn === 'maxSteps')) {
    return { step: run.limit, message: `the match is still running after maxSteps (${run.limit}) steps` };
  }
  // An invalid or failing outcome is the placements property's; a throwing validate or defaultAction, the validate property's.
  // What made the host abort the match is the `abort` effect's to say (the driver keeps it as the end's fault).
  const mine = run.faults.find((fault) => fault.fn !== 'outcome' && fault.fn !== 'facts' && fault.fn !== 'validate' && fault.fn !== 'defaultAction');
  if (mine !== undefined) return { step: mine.step, message: `${mine.fn} failed with ${run.steps.length} steps resolved: ${mine.message}` };
  if (end.how === 'aborted' && end.reason !== 'game-fault') {
    return { step: run.steps.length, message: `the match was aborted (${end.reason}), not ended by the game` };
  }
  if (end.how === 'finished' && end.result.end !== 'complete') {
    return { step: run.steps.length, message: `the match ended as "${end.result.end}", not by the game's own end` };
  }
  return null;
}

/** `outcome` gives a valid ranking on every state (engine contract, section 8), and so do the final placements. */
function placements<G extends GameTypes>(c: Case<G>): Problem | null {
  const { def, baseline: run } = c;
  for (let step = 0; step < run.states.length; step++) {
    c.cursor.step = step;
    const outcome = def.outcome(run.states[step]);
    const verdict = checkOutcome(outcome, c.seats);
    if (!verdict.ok) return { step, message: `the outcome after step ${step} is not a valid ranking (${verdict.code}): ${show(outcome)}` };
  }
  const fault = run.faults.find((noted) => noted.fn === 'outcome' || noted.fn === 'facts');
  if (fault !== undefined) return { step: fault.step, message: `${fault.fn} failed with ${run.steps.length} steps resolved: ${fault.message}` };
  if (run.end.how === 'finished') {
    const verdict = checkOutcome(run.end.result.outcome, c.seats);
    if (!verdict.ok) return { step: run.steps.length, message: `the final placements are not a valid ranking (${verdict.code})` };
  }
  return null;
}

/** Values no client should send and some will. */
const AWKWARD: readonly unknown[] = [
  null, undefined, true, false, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '', 'x', [], [1], {}, { constructor: 1 },
  Object.create(null),
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `validate`, `defaultAction` and the schemas are total (engine contract, section 3, rule 6):
 * whatever they are given, they answer and never throw. `validate` is tried on every state of the
 * match with values no client should send, with every action the match saw and each of them with a
 * part missing, and then with actions generated by fast-check, which also shrinks a failure to a
 * small one. `defaultAction` is asked on every state for every seat of the open decision: it gives
 * null, or an action the schema and `validate` accept (section 7). The kit's matches seldom reach
 * it otherwise, because a bot that answers in time never needs it.
 */
async function validate<G extends GameTypes>(c: Case<G>): Promise<Problem | null> {
  const { def, baseline: run } = c;
  const views = new Map<string, G['view']>();
  const viewOf = (step: number, seat: Seat): G['view'] => {
    const key = `${step}:${seat}`;
    if (!views.has(key)) views.set(key, def.view(run.states[step], seat));
    return views.get(key);
  };
  const verdictOf = (step: number, seat: Seat, action: unknown, what: string): Problem | null => {
    let verdict: unknown;
    try {
      verdict = def.validate(viewOf(step, seat), seat, action);
    } catch (error) {
      return { step, message: `validate threw on ${what} ${show(action)} from seat ${seat}: ${String(error)}` };
    }
    const fine = isRecord(verdict) && (verdict['ok'] === true || (verdict['ok'] === false && typeof verdict['code'] === 'string'));
    return fine ? null : { step, message: `validate answered ${show(verdict)}, which is no verdict, to ${what} ${show(action)} from seat ${seat}` };
  };
  /** One value against the action schema and against `validate`, as given and as the schema returns it. */
  const tryAction = (step: number, seat: Seat, action: unknown): Problem | null => {
    let parsed: unknown;
    try {
      parsed = def.actionSchema['~standard'].validate(action);
    } catch (error) {
      return { step, message: `the action schema threw on ${show(action)}: ${String(error)}` };
    }
    if (!isRecord(parsed) || typeof parsed['then'] === 'function') {
      return { step, message: `the action schema gave no result at once for ${show(action)}; a schema must answer synchronously` };
    }
    const raw = verdictOf(step, seat, action, 'the value');
    if (raw !== null) return raw;
    return accepted(parsed) ? verdictOf(step, seat, parsed.value, 'the schema\'s output') : null;
  };

  const accepted = (parsed: unknown): parsed is { value: unknown } =>
    isRecord(parsed) && (parsed['issues'] === undefined || parsed['issues'] === null) && 'value' in parsed;
  /** What the host plays for a seat that ran out of time. */
  const defaultOf = (step: number, seat: Seat): Problem | null => {
    const asked = `for seat ${seat} on the decision after step ${step}`;
    let action: unknown;
    try {
      action = def.defaultAction(viewOf(step, seat), seat);
    } catch (error) {
      return { step, message: `defaultAction threw ${asked}: ${String(error)}` };
    }
    c.stats.defaultActions++;
    if (action === null) return null;
    if (action === undefined) return { step, message: `defaultAction gave undefined ${asked}; it gives an action, or null to pass` };
    let parsed: unknown;
    try {
      parsed = def.actionSchema['~standard'].validate(action);
    } catch (error) {
      return { step, message: `the action schema threw on ${show(action)}, which defaultAction gave ${asked}: ${String(error)}` };
    }
    if (!accepted(parsed)) return { step, message: `defaultAction gave ${show(action)} ${asked}, which the action schema refuses` };
    let verdict: unknown;
    try {
      verdict = def.validate(viewOf(step, seat), seat, parsed.value);
    } catch (error) {
      return { step, message: `validate threw on ${show(action)}, which defaultAction gave ${asked}: ${String(error)}` };
    }
    if (isRecord(verdict) && verdict['ok'] === true) return null;
    const code = isRecord(verdict) && typeof verdict['code'] === 'string' ? verdict['code'] : show(verdict);
    return { step, message: `defaultAction gave ${show(action)} ${asked}, which validate refuses (${code})` };
  };

  const seen = run.steps.flatMap((record) => record.batch.map((move) => move.action as unknown));
  const known = [...new Map(seen.map((action) => [fingerprint(action), action])).values()].slice(0, 50);
  const early = withAmbient(PINNED, (): Problem | null => {
    const thrown = run.faults.find((fault) => fault.fn === 'validate' || fault.fn === 'defaultAction');
    if (thrown !== undefined) return { step: thrown.step, message: `${thrown.fn} threw during the match: ${thrown.message}` };
    for (const value of AWKWARD) {
      try {
        const result: unknown = def.optionsSchema['~standard'].validate(value);
        if (!isRecord(result) || typeof result['then'] === 'function') return { step: 0, message: `the options schema gave no result at once for ${show(value)}` };
      } catch (error) {
        return { step: 0, message: `the options schema threw on ${show(value)}: ${String(error)}` };
      }
    }
    const partial = known.flatMap((action) => (isRecord(action) ? Object.keys(action).map((key) => {
      const less: Record<string, unknown> = { ...action };
      delete less[key];
      return less;
    }) : []));
    for (let step = 0; step < run.states.length; step++) {
      c.cursor.step = step;
      const open = def.decision(run.states[step]);
      for (const seat of open === null ? [] : open.seats) {
        const found = defaultOf(step, seat);
        if (found !== null) return found;
      }
      for (const { seat } of c.seats) {
        for (const value of [...AWKWARD, ...known, ...partial]) {
          const found = tryAction(step, seat, value);
          if (found !== null) return found;
        }
      }
    }
    return null;
  });
  if (early !== null || run.states.length === 0) return early;

  // An action the match saw with one member replaced, a member added, or anything at all.
  const anything = fc.anything();
  const arbitraries = [anything];
  const shaped = known.filter(isRecord);
  if (shaped.length > 0) {
    arbitraries.push(fc.tuple(fc.constantFrom(...shaped), fc.constantFrom('extra', ...shaped.flatMap((action) => Object.keys(action))), anything)
      .map(([action, key, value]): unknown => ({ ...action, [key]: value })));
  }
  let last: Problem | null = null;
  const property = fc.property(fc.nat(run.states.length - 1), fc.nat(c.seats.length - 1), fc.oneof(...arbitraries), (step, seat, action) => {
    const found = withAmbient(PINNED, () => tryAction(step, seat, action));
    if (found === null) return;
    last = found;   // fast-check shrinks after a failure, so the last one it sees is the smallest it found
    throw new Error(found.message);
  });
  const seed = createRng(deriveSeed(c.seed, D_FUZZ)).int(2 ** 31);
  try {
    await fc.assert(property, { seed, numRuns: c.fuzzRuns });
  } catch (error) {
    return last ?? { step: 0, message: String(error) };
  }
  return null;
}

/**
 * No bot of the entry fails or is refused: the host counts either as an incident (spec FR-026). A
 * bot answers with an action or with null; `undefined` is neither. That every bot of the entry sat
 * in some match of the run is checked once for the whole run, in `checkGameProperties`.
 */
function bots<G extends GameTypes>(c: Case<G>): Problem | null {
  const { def, baseline: run } = c;
  const silent = run.botCalls.find((call) => call.action === undefined && call.error === undefined);
  if (silent !== undefined) {
    return { step: silent.step, message: `bot "${silent.bot}" in seat ${silent.seat} answered undefined to the decision after step ${silent.step}; a bot answers with an action, or null to pass` };
  }
  const told = (step: number, seat: Seat): Problem | null => {
    const call = run.botCalls.find((made) => made.step === step && made.seat === seat);
    if (call === undefined) return { step, message: `the bot in seat ${seat} gave no usable answer to the decision after step ${step}` };
    if (call.error !== undefined) return { step, message: `bot "${call.bot}" in seat ${seat} threw on the decision after step ${step}: ${call.error}` };
    let why = 'the action schema refuses it';
    const parsed: unknown = def.actionSchema['~standard'].validate(call.action);
    if (isRecord(parsed) && (parsed['issues'] === undefined || parsed['issues'] === null) && 'value' in parsed) {
      const verdict = def.validate(def.view(run.states[step], seat), seat, parsed['value']);
      why = verdict.ok ? 'the host refused it' : `the game refuses it (${verdict.code})`;
    }
    return { step, message: `bot "${call.bot}" in seat ${seat} answered ${show(call.action)} to the decision after step ${step}; ${why}` };
  };
  let before = run.config.seats.map(() => 0);
  for (const record of run.steps) {
    c.cursor.step = record.step - 1;
    for (const ledger of record.seats) {
      if (ledger.incidents > before[ledger.seat]!) return told(record.step - 1, ledger.seat);
    }
    before = record.seats.map((ledger) => ledger.incidents);
  }
  const failed = run.botCalls.find((call) => call.error !== undefined);
  return failed === undefined ? null : told(failed.step, failed.seat);
}

/** The match again with every argument of every rules call frozen deeply (engine contract, section 3, rule 2). */
function frozenArguments<G extends GameTypes>(c: Case<G>): Problem | null {
  const { baseline: run } = c;
  const frozen = playMatch(c.entry, { ...c.input, freeze: true });
  const fresh = frozen.faults.find((fault, index) => {
    const before = run.faults[index];
    return before === undefined || before.fn !== fault.fn || before.message !== fault.message;
  });
  if (fresh !== undefined) {
    return { step: fresh.step, message: `with every argument frozen, ${fresh.fn} failed with ${fresh.step} steps resolved: ${fresh.message}` };
  }
  return compareRuns(run, frozen, 'with every argument of every rules call frozen');
}

/**
 * Non-interference (engine contract, section 6, rule 2), in two halves.
 *
 * Hidden state. On every state of the match, for every seat and the spectator, the game gives states
 * that viewer must not be able to tell from the real one, three for each (`draws`). Its view and the decision
 * must be the same for both. When the game says the difference stays hidden through the next step,
 * and the batch the match resolved next is legal in both, the events addressed to the viewer, its
 * view after the step and the decision after it must be the same too.
 *
 * Hidden actions. That half resolves the same batch on both states, so it cannot see what a step's
 * own actions give away (a bid laid face down, sent to everyone). A game whose actions stay hidden
 * after they resolve gives `hiddenBatch`, and then, for every step of the match and every viewer,
 * the game is asked three times for another batch that viewer must not be able to tell from the one
 * the match resolved. Both are resolved on the same state, and the events addressed to the viewer,
 * its view after the step and the decision after it must be the same.
 */
function nonInterference<G extends GameTypes>(c: Case<G>): Problem | null {
  const { def, testing, baseline: run } = c;
  const legal = (state: G['state'], seat: Seat, action: G['action']): boolean => def.validate(def.view(state, seat), seat, action).ok;
  for (let step = 0; step < run.states.length; step++) {
    c.cursor.step = step;
    const state = run.states[step];
    const record = run.steps[step];
    // The real side of every comparison at this step is the same for every viewer and draw, so it is
    // worked out once, and only when a comparison asks for it.
    const real: RealStep<G> = {
      decision: once(() => def.decision(state)),
      legal: once(() => record !== undefined && record.batch.every((move) => legal(state, move.seat, move.action))),
      resolved: once(() => applyStep(def, run.config, state, record!)),
      decisionAfter: once(() => def.decision(real.resolved().state)),
    };
    for (const [index, viewer] of c.viewers.entries()) {
      const who = nameOf(viewer);
      const mine: RealView<G> = {
        view: once(() => def.view(state, viewer)),
        events: once(() => eventsFor(real.resolved().events, viewer)),
        viewAfter: once(() => def.view(real.resolved().state, viewer)),
      };
      for (let draw = 0; draw < c.draws; draw++) {
        // A game that gives no hook hides nothing in its state: the same as a hook that answers null.
        const variant = testing.hiddenVariant === undefined ? null : testing.hiddenVariant(state, viewer, createRng(deriveSeed(c.seed, D_VARIANT, step, index * c.draws + draw)));
        if (variant === null) continue;
        c.stats.variants++;
        if (difference(state, variant.state) === null) {
          return { step, message: `hiddenVariant gave ${who} the state itself after step ${step}; a variant differs in something that viewer must not see` };
        }
        const view = difference(mine.view(), def.view(variant.state, viewer));
        if (view !== null) return { step, message: `${who} can tell the state after step ${step} from its hidden variant: its view differs at ${view}` };
        const decision = difference(real.decision(), def.decision(variant.state));
        if (decision !== null) return { step, message: `the decision after step ${step} tells the state from the hidden variant of ${who}: it differs at ${decision}` };

        if (!variant.throughNextStep || record === undefined) continue;
        if (!real.legal() || !record.batch.every((move) => legal(variant.state, move.seat, move.action))) continue;
        c.cursor.step = step + 1;
        c.stats.throughNextStep++;
        const other = applyStep(def, run.config, variant.state, record);
        const through = `the variant said to stay hidden from ${who} through step ${step + 1}`;
        const events = difference(mine.events(), eventsFor(other.events, viewer));
        if (events !== null) return { step: step + 1, message: `${through}, but the events of that step sent to ${who} differ at ${events}` };
        const after = difference(mine.viewAfter(), def.view(other.state, viewer));
        if (after !== null) return { step: step + 1, message: `${through}, but its view after that step differs at ${after}` };
        const next = difference(real.decisionAfter(), def.decision(other.state));
        if (next !== null) return { step: step + 1, message: `${through}, but the decision after that step differs at ${next}` };
        c.cursor.step = step;
      }
      const found = hiddenBatches(c, step, index, viewer, real, mine);
      if (found !== null) return found;
    }
  }
  return null;
}

/** A value worked out when it is first asked for, and kept. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

/** The real side of the comparisons at one step: what the match itself did there. */
interface RealStep<G extends GameTypes> {
  decision: () => ReturnType<GameDefinition<G>['decision']>;    // the decision open before the step
  legal: () => boolean;                                          // the recorded batch is legal on the real state
  resolved: () => ReturnType<GameDefinition<G>['resolve']>;      // the recorded batch resolved on the real state
  decisionAfter: () => ReturnType<GameDefinition<G>['decision']>;
}

/** The same for one viewer. */
interface RealView<G extends GameTypes> {
  view: () => G['view'];           // before the step
  events: () => G['event'][];      // the events of the step addressed to the viewer
  viewAfter: () => G['view'];
}

/**
 * The second half of non-interference, for one step and one viewer: other batches from the game's
 * `hiddenBatch` for the step about to resolve. A batch the hook gives must have the same seats in
 * the same order as the real one, every action legal on the acting seat's own view (the action
 * schema, then `validate`), and at least one action different; anything else is a failure of the
 * hook. Then the other batch is resolved on the same state as the real one, and the two are
 * compared as that viewer sees them.
 */
function hiddenBatches<G extends GameTypes>(
  c: Case<G>, step: number, index: number, viewer: Seat | 'spectator', real: RealStep<G>, mine: RealView<G>,
): Problem | null {
  const { def, testing, baseline: run } = c;
  const record = run.steps[step];
  if (testing.hiddenBatch === undefined || record === undefined) return null;
  const state = run.states[step];
  const who = nameOf(viewer);
  const batch: Move<G['action']>[] = record.batch.map(({ seat, action }) => ({ seat, action }));
  const wrong = (what: string): Problem => ({ step, message: `hiddenBatch gave ${who} a batch for step ${step + 1} ${what}` });
  for (let draw = 0; draw < c.draws; draw++) {
    c.cursor.step = step;
    const given: unknown = testing.hiddenBatch(state, viewer, batch, createRng(deriveSeed(c.seed, D_BATCH, step, index * c.draws + draw)));
    if (given === null) continue;
    c.stats.hiddenBatches++;
    if (!Array.isArray(given) || given.length !== batch.length || given.some((move: unknown, at) => !isRecord(move) || move['seat'] !== batch[at]!.seat || !('action' in move))) {
      const seats = Array.isArray(given) ? show(given.map((move: unknown) => (isRecord(move) ? move['seat'] : move))) : show(given);
      return wrong(`with other seats (${seats}) than the real one (${show(batch.map((move) => move.seat))}); it keeps the same seats in the same order, or is null`);
    }
    const moves: Move<G['action']>[] = [];
    for (const move of given as Move<unknown>[]) {
      const parsed: unknown = def.actionSchema['~standard'].validate(move.action);
      if (!isRecord(parsed) || (parsed['issues'] !== undefined && parsed['issues'] !== null) || !('value' in parsed)) {
        return wrong(`in which the action of seat ${move.seat}, ${show(move.action)}, is one the action schema refuses; every action is legal`);
      }
      const verdict = def.validate(def.view(state, move.seat), move.seat, parsed['value']);
      if (!verdict.ok) return wrong(`in which the action of seat ${move.seat}, ${show(move.action)}, is not legal on that seat's own view (${verdict.code}); every action is legal`);
      moves.push({ seat: move.seat, action: parsed['value'] });
    }
    if (difference(batch, moves) === null) return wrong('that is the real batch itself; at least one action differs');

    c.cursor.step = step + 1;
    const other = applyStep(def, run.config, state, { step: record.step, batch: moves });
    const told = `${who} can tell the batch of step ${step + 1} from the other batch hiddenBatch gave it`;
    const events = difference(mine.events(), eventsFor(other.events, viewer));
    if (events !== null) return { step: step + 1, message: `${told}: the events of that step sent to ${who} differ at ${events}` };
    const after = difference(mine.viewAfter(), def.view(other.state, viewer));
    if (after !== null) return { step: step + 1, message: `${told}: its view after that step differs at ${after}` };
    const next = difference(real.decisionAfter(), def.decision(other.state));
    if (next !== null) return { step: step + 1, message: `${told}: the decision after that step differs at ${next}` };
  }
  c.cursor.step = step;
  return null;
}

/**
 * Public-seed independence (engine contract, section 5; spec FR-005a): `setup` is run with the
 * match's public seed and public source, and with the secret source of three other match seeds.
 * What `publicParts` reads from every viewer's first view must be the same each time. A match seed
 * cannot be varied under a fixed public seed through the host, since one is derived from the other,
 * so this property calls `setup` itself.
 */
function publicSeed<G extends GameTypes>(c: Case<G>): Problem | null {
  const { def, testing, baseline: run } = c;
  const publicParts = testing.publicParts;
  if (publicParts === undefined) return null;
  const shown = publicSeedOf(c.seed);
  const partsWith = (matchSeed: string): unknown[] => {
    const state = def.setup({
      seats: c.seats, options: run.config.options, publicSeed: shown,
      publicRng: createRng(shown), secretRng: createRng(deriveSeed(matchSeed, 2)),
    });
    return c.viewers.map((viewer) => publicParts(def.view(state, viewer)));
  };
  const real = partsWith(c.seed);
  for (let n = 1; n <= 3; n++) {
    const other = partsWith(deriveSeed(c.seed, D_SECRET, n));
    for (const [index, viewer] of c.viewers.entries()) {
      c.stats.publicParts++;
      const found = difference(real[index], other[index]);
      if (found !== null) {
        return { step: 0, message: `with the public seed fixed and another match seed, the public parts of the first view of ${nameOf(viewer)} differ at ${found}: setup draws them from the secret source` };
      }
    }
  }
  return null;
}

const CHECKS: { [K in PropertyName]: <G extends GameTypes>(c: Case<G>) => Problem | null | Promise<Problem | null> } = {
  determinism, roundTrip, resume, termination, placements, validate, bots, frozenArguments, nonInterference, publicSeed,
};

/** Game code that throws where the kit calls it directly is a failure of the property that called it. */
async function run<G extends GameTypes>(property: PropertyName, c: Case<G>): Promise<Problem | null> {
  c.cursor.step = 0;
  try {
    // `validate` awaits fast-check, so it pins the clock itself around each call into the game.
    if (property === 'validate') return await validate(c);
    return await withAmbient(PINNED, () => CHECKS[property](c));
  } catch (error) {
    if (error instanceof DriverError || error instanceof KitError) throw error;
    return { step: c.cursor.step, message: `the game threw while the kit checked this: ${String(error)}` };
  }
}

function noCounts(): KitCounts {
  return { variants: 0, throughNextStep: 0, hiddenBatches: 0, publicParts: 0, defaultActions: 0 };
}

export interface MatchCheckInput<G extends GameTypes> {
  play: PlayInput<G>;                              // the match: its table, match seed, bots, settings and clock
  only?: readonly PropertyName[];                  // default: every property
  fuzzRuns?: number;                               // generated actions for `validate`; default 100
  draws?: number;                                  // hidden variants, and other batches, asked for each state and
                                                   // viewer; default 3. A run of many matches can do with 1
  tables?: readonly TableSpec<G['options']>[];     // the run's tables: the resume property sets up one with another
                                                   // seat count before a restart, as a server with other matches does
  counts?: KitCounts;                              // counted into, when the caller adds up a whole run
}

export interface MatchCheck<G extends GameTypes> {
  baseline: MatchRun<G>;                           // the match as played through the host: what the properties looked at
  problems: { property: PropertyName; step: number; message: string }[];   // at most one per property, in the kit's order
  counts: KitCounts;
}

/**
 * One match under the properties: plays it through the host and checks each property asked for on
 * it. The simulator calls this for every match of a run; `checkGameProperties` for every match of
 * the kit's own. It never throws for something wrong with the game.
 */
export async function checkMatchProperties<G extends GameTypes>(
  entry: GameEntry<G>, testing: GameTesting<G>, input: MatchCheckInput<G>,
): Promise<MatchCheck<G>> {
  const def = entry.definition;
  const counts = input.counts ?? noCounts();
  const baseline = withAmbient(PINNED, () => playMatch(entry, input.play));
  const seats = baseline.config.seats.map(({ seat, team }) => ({ seat, team }));
  const c: Case<G> = {
    entry, def, testing, tables: input.tables ?? [], fuzzRuns: input.fuzzRuns ?? 100, draws: input.draws ?? DRAWS, seed: input.play.seed, input: input.play, baseline, seats,
    viewers: [...seats.map(({ seat }) => seat), 'spectator'],
    cursor: { step: 0 }, stats: counts,
  };
  const problems: MatchCheck<G>['problems'] = [];
  for (const property of PROPERTIES.filter((name) => (input.only ?? PROPERTIES).includes(name))) {
    const problem = await run(property, c);
    if (problem !== null) problems.push({ property, step: problem.step, message: problem.message });
  }
  return { baseline, problems, counts };
}

/**
 * Checks the properties of spec FR-029 for a game and returns what it found. It never throws for
 * something wrong with the game; it throws `KitError` or `DriverError` for a run it cannot play.
 */
export async function checkGameProperties<G extends GameTypes>(
  entry: GameEntry<G>, testing: GameTesting<G>, config: KitConfig<G>,
): Promise<KitReport> {
  if (typeof config.seed !== 'string' || !SEED_FORMAT.test(config.seed)) throw new KitError('The kit needs a run seed of 64 lower-case hex characters: a run without a stated seed cannot be repeated.');
  const tables = config.tables ?? testing.tables ?? [];
  if (tables.length === 0) throw new KitError('The kit needs at least one table to play: in its config, or in the game\'s `GameTesting.tables`.');
  const matches = config.matches ?? 2;
  if (!Number.isInteger(matches) || matches < 1) throw new KitError('The kit plays at least one match per table.');
  const replay = config.replay ?? null;
  const command = config.command ?? 'bun run test';
  if (replay !== null && tables[replay.table] === undefined) throw new KitError(`The case to replay names table ${replay.table}, which this run does not have.`);

  const def = entry.definition;
  const game = { id: def.id, rulesVersion: def.rulesVersion };
  const wanted = PROPERTIES.filter((name) => (config.only ?? PROPERTIES).includes(name) && (replay === null || replay.property === name));
  const checked = Object.fromEntries(PROPERTIES.map((name) => [name, 0])) as Record<PropertyName, number>;
  const counts = noCounts();
  const failures: KitFailure[] = [];
  const botIds = Object.keys(entry.bots);
  if (botIds.length === 0) throw new KitError('The entry has no bot to seat.');
  const sat: Record<string, number> = Object.fromEntries(botIds.map((id) => [id, 0]));
  // Every bot of the entry gets to play. The bots are dealt to the seats in turn, and each match
  // goes on where the one before it stopped, from a start the run seed picks. So a run with at least
  // as many seats as the entry has bots seats every one of them. Where a match's turn begins depends
  // on the tables and matches before it, not on what they found.
  const dealFrom = createRng(deriveSeed(config.seed, D_BOTS)).int(botIds.length);
  const seatsBefore = (tableIndex: number, match: number): number =>
    tables.slice(0, tableIndex).reduce((sum, earlier) => sum + earlier.teams.length * matches, 0) + match * tables[tableIndex]!.teams.length;
  let complete = true;

  for (const [tableIndex, table] of tables.entries()) {
    if (replay !== null && replay.table !== tableIndex) continue;
    for (let match = 0; match < (replay === null ? matches : 1); match++) {
      const open = wanted.filter((name) => !failures.some((failure) => failure.property === name));
      if (open.length === 0) {
        complete = false;
        break;
      }
      const seed = replay === null ? deriveSeed(config.seed, D_MATCH, tableIndex, match) : replay.seed;
      // A replayed case is dealt as the run dealt it: its place in the run is found from its seed.
      // A seed the run would not have played gets a start of its own.
      let first = (dealFrom + seatsBefore(tableIndex, match)) % botIds.length;
      if (replay !== null) {
        const played = Array.from({ length: matches }, (_, index) => index).find((index) => deriveSeed(config.seed, D_MATCH, tableIndex, index) === seed);
        first = played === undefined ? createRng(deriveSeed(seed, D_BOTS)).int(botIds.length) : (dealFrom + seatsBefore(tableIndex, played)) % botIds.length;
      }
      const play: PlayInput<G> = {
        table, seed,
        bots: botIds.map((_, index) => botIds[(first + index) % botIds.length]!),
        settings: { snapshotEvery: 5, ...config.settings },
        ...(config.clock === undefined ? {} : { clock: config.clock }),
      };
      const { baseline, problems } = await checkMatchProperties(entry, testing, {
        play, only: open, tables, counts, ...(config.fuzzRuns === undefined ? {} : { fuzzRuns: config.fuzzRuns }),
      });
      for (const { occupant } of baseline.config.seats) if (occupant.kind === 'bot') sat[occupant.bot] = (sat[occupant.bot] ?? 0) + 1;
      for (const property of open) checked[property]++;
      for (const { property, step, message } of problems) {
        failures.push({
          property, game, table: table.label, tableIndex, options: baseline.config.options,
          seats: table.teams.length, teams: [...table.teams], seed, step, message,
          reproduce: reproduceCommand({ property, table: tableIndex, seed }, command),
          reproducePowerShell: reproducePowerShell({ property, table: tableIndex, seed }, command),
        });
      }
    }
  }

  // A bot that sat in no match was not checked at all. Said of the whole run, once it was played
  // through; a replayed case is one match and says nothing about the others.
  const unseated = botIds.filter((id) => sat[id] === 0);
  if (replay === null && complete && wanted.includes('bots') && unseated.length > 0 && !failures.some((failure) => failure.property === 'bots')) {
    const seated = botIds.filter((id) => sat[id]! > 0).map((id) => `"${id}" in ${sat[id]} ${sat[id] === 1 ? 'seat' : 'seats'}`).join(', ');
    failures.push({
      property: 'bots', game, table: 'the whole run', tableIndex: -1, options: null, seats: 0, teams: [], seed: config.seed, step: 0,
      message: `${unseated.map((id) => `bot "${id}"`).join(' and ')} of the entry sat in no match of this run, which seated ${seated}; a run needs at least as many seats as the entry has bots`,
      reproduce: command, reproducePowerShell: command,
    });
  }
  return {
    game, failures, failed: failures.map((failure) => failure.property), checked,
    variants: counts.variants, throughNextStep: counts.throughNextStep, hiddenBatches: counts.hiddenBatches,
    publicParts: counts.publicParts, defaultActions: counts.defaultActions, bots: sat, replay,
  };
}

/** The whole report as text: every failure with its reproduce line. */
export function formatReport(report: KitReport): string {
  if (report.failures.length === 0) return `${report.game.id} (rules version ${report.game.rulesVersion}) passes every property checked.`;
  return report.failures.map(formatFailure).join('\n\n');
}

/**
 * Runs the kit for a game and throws when a property fails, with every failure and its reproduce
 * line in the message. A game calls it from its own test suite. When the environment names a case
 * to replay (the reproduce line of a failure sets it), only that case is checked.
 */
export async function runGameProperties<G extends GameTypes>(
  entry: GameEntry<G>, testing: GameTesting<G>, config: KitConfig<G>,
): Promise<KitReport> {
  let chosen = config;
  const environment = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const named = environment?.[REPLAY_VARIABLE];
  // `replay: null` asks for the whole run whatever the environment says: the kit's own tests use it,
  // so that the reproduce line of one of them does not narrow the others.
  if (config.replay === undefined && named !== undefined && named !== '') {
    const replay = parseReplay(named);
    if (replay === null) throw new KitError(`${REPLAY_VARIABLE} is "${named}"; it names a case as <property>:<table>:<seed>.`);
    chosen = { ...config, replay };
  }
  const report = await checkGameProperties(entry, testing, chosen);
  if (report.failures.length > 0) throw new KitError(formatReport(report));
  return report;
}
