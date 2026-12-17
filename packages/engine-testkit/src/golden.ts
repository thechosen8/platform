// Golden replays (engine contract, section 9): how the freeze of a published rules version is
// checked. A golden replay is one recorded match: its config, the version's `maxSteps` for it, its
// steps, and what the rules must give again: before the first step and after every step the hash of
// the state, one hash over every viewer's view and the hash of the decision; for every step the hash
// of its events; at the end the outcome and the facts. `goldenOf` makes one from a match the driver
// played (the simulator writes them, with made-up seeds and bots; section 6, rule 7), and
// `checkGolden` replays one through `initialState` and `applyStep`, the functions the host itself
// uses, and names the first difference.
//
// So a golden replay holds `setup`, `resolve`, `view`, `decision`, `maxSteps`, `outcome` and `facts`
// for the match it records. It does not hold `validate` or `defaultAction`: a replay hands the
// rules the actions that were accepted, and never asks which others would have been.
//
// A golden replay holds the whole match, its seed included, so it is only ever made from a match
// that has ended.

import { applyStep, initialState } from '@chosen8/engine';
import type { GameDefinition, GameTypes, MatchConfig, Move, Outcome, Seat } from '@chosen8/engine';
import { canonicalJson, stateHash } from './canonical-hash.ts';
import { difference } from './compare.ts';
import type { MatchRun } from './driver.ts';

/** What the rules give at one point of a match, as three hashes. */
export interface GoldenPoint {
  state: string;         // the hash of the state
  views: string;         // one hash over the list of every viewer's view: each seat in order, then the spectator
  decision: string;      // the hash of the decision open there; of null when the match is over
}

export interface GoldenStep<A> extends GoldenPoint {   // the point after this step
  step: number;
  batch: Move<A>[];      // what `resolve` was given: seat and action, ascending by seat
  events: string;        // the hash of every event of this step, whoever it was for
}

export interface GoldenReplay<G extends GameTypes> {
  golden: 1;                              // the format of this file
  table: string;                          // the table's label, for a reader
  config: MatchConfig<G['options']>;
  maxSteps: number;                       // the version's `maxSteps` for the seats and options of the config
  initial: GoldenPoint;                   // before the first step
  steps: GoldenStep<G['action']>[];
  outcome: Outcome;                       // the game's `outcome` on the last state
  facts: G['facts'][] | null;             // the game's `facts` on the last state; null when it has none
}

/** One hash over every viewer's view of a state: each seat in the config's order, then the spectator. */
function viewsHash<G extends GameTypes>(def: GameDefinition<G>, config: MatchConfig<G['options']>, state: G['state']): string {
  const viewers: (Seat | 'spectator')[] = [...config.seats.map(({ seat }) => seat), 'spectator'];
  return stateHash(viewers.map((viewer) => def.view(state, viewer)));
}

function pointOf<G extends GameTypes>(def: GameDefinition<G>, config: MatchConfig<G['options']>, state: G['state']): GoldenPoint {
  return { state: stateHash(state), views: viewsHash(def, config, state), decision: stateHash(def.decision(state)) };
}

function maxStepsOf<G extends GameTypes>(def: GameDefinition<G>, config: MatchConfig<G['options']>): number {
  return def.maxSteps({ seats: config.seats.map(({ seat, team }) => ({ seat, team })), options: config.options });
}

/** The golden replay of a match that was played to the game's own end. Throws for any other match. */
export function goldenOf<G extends GameTypes>(run: MatchRun<G>): GoldenReplay<G> {
  const def = run.entry.definition;
  if (run.end.how !== 'finished' || run.end.result.end !== 'complete') throw new TypeError('A golden replay is made from a match that was played to its end.');
  const last = run.states[run.states.length - 1];
  const outcome = def.outcome(last);
  return {
    golden: 1,
    table: run.input.table.label,
    config: run.config,
    maxSteps: maxStepsOf(def, run.config),
    initial: pointOf(def, run.config, run.states[0]),
    steps: run.steps.map((record, index) => ({
      step: record.step,
      batch: record.batch.map(({ seat, action }) => ({ seat, action })),
      events: stateHash(run.events[index]),
      ...pointOf(def, run.config, run.states[index + 1]),
    })),
    outcome,
    facts: def.facts === undefined ? null : def.facts(last, outcome),
  };
}

/**
 * A golden replay as the text of its file: canonical JSON, one member to a line and one step to a
 * line, so that the same match always gives the same bytes and a changed step shows as one line.
 */
export function goldenText<G extends GameTypes>(golden: GoldenReplay<G>): string {
  const member = (name: string, value: unknown): string => `${JSON.stringify(name)}:${canonicalJson(value)}`;
  return [
    '{',
    `${member('golden', golden.golden)},`,
    `${member('table', golden.table)},`,
    `${member('config', golden.config)},`,
    `${member('maxSteps', golden.maxSteps)},`,
    `${member('initial', golden.initial)},`,
    '"steps":[',
    golden.steps.map((step) => canonicalJson(step)).join(',\n'),
    '],',
    `${member('outcome', golden.outcome)},`,
    member('facts', golden.facts),
    '}',
    '',
  ].join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Replays a golden replay under a definition and returns the first difference in words, or null
 * when the rules still give exactly this match: the same `maxSteps`; the same state, the same views
 * of every viewer and the same decision before the first step and after every step; the same events
 * of every step; a match that is over after the last step and not before; and the same outcome and
 * facts. A difference in a view or a decision is named with the first step after which it shows.
 * The stored options and actions are handed to the rules as stored (engine contract, section 9).
 */
export function checkGolden<G extends GameTypes>(def: GameDefinition<G>, golden: GoldenReplay<G>): string | null {
  const given: unknown = golden;
  if (
    !isRecord(given) || given['golden'] !== 1 || !isRecord(given['config']) || !Array.isArray(given['steps'])
    || !isRecord(given['initial']) || typeof given['maxSteps'] !== 'number'
  ) {
    return 'this is not a golden replay of format 1';
  }
  const { config } = golden;
  if (config.gameId !== def.id || config.rulesVersion !== def.rulesVersion) {
    return `the replay is of ${config.gameId} version ${config.rulesVersion}, the definition is ${def.id} version ${def.rulesVersion}`;
  }
  try {
    const limit = maxStepsOf(def, config);
    if (limit !== golden.maxSteps) return `maxSteps differs: ${String(limit)} for this table, ${golden.maxSteps} in the replay`;
    /** The first of the three hashes of a point that differs, in words. */
    const pointDiffers = (now: G['state'], recorded: GoldenPoint, where: string): string | null => {
      if (stateHash(now) !== recorded.state) return `the state ${where} differs`;
      if (viewsHash(def, config, now) !== recorded.views) return `the views ${where} differ`;
      return stateHash(def.decision(now)) === recorded.decision ? null : `the decision ${where} differs`;
    };
    let state = initialState(def, config);
    const first = pointDiffers(state, golden.initial, 'before the first step');
    if (first !== null) return first;
    for (const [index, recorded] of golden.steps.entries()) {
      if (recorded.step !== index + 1) return `the steps are not numbered from 1 without gaps at step ${index + 1}`;
      if (def.decision(state) === null) return `the match is over after step ${index}, the replay goes on to step ${golden.steps.length}`;
      const next = applyStep(def, config, state, recorded);
      if (stateHash(next.events) !== recorded.events) return `the events of step ${recorded.step} differ`;
      const after = pointDiffers(next.state, recorded, `after step ${recorded.step}`);
      if (after !== null) return after;
      state = next.state;
    }
    if (def.decision(state) !== null) return `the match is not over after step ${golden.steps.length}, the last of the replay`;
    const outcome = def.outcome(state);
    const placed = difference(golden.outcome, outcome);
    if (placed !== null) return `the outcome differs at ${placed}`;
    const facts = def.facts === undefined ? null : def.facts(state, outcome);
    const told = difference(golden.facts, facts);
    return told === null ? null : `the facts differ at ${told}`;
  } catch (error) {
    return `the rules failed while the replay was played: ${String(error)}`;
  }
}
