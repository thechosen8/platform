// The match host, version 1.
// Published in specs/002-engine-core/contracts/match-state-machine.md; section numbers below are that
// document's. The types are its section 2, unchanged.
//
// The host is pure: no I/O, no clock, no randomness of its own. Time arrives as `now` inside every
// input, and the shells (the live match room, the simulator, the property kit) carry out the effects
// it returns. No function here changes its arguments: each works on a copy of the host state and
// shares only what is never changed (the config and the game's state).

import type {
  Decision, GameDefinition, GameEvent, GameTypes, MatchConfig, Outcome, Seat, Viewer,
} from './contract.ts';
import {
  bankAfterAnswer, botCountsAt, botSlotTimes, capAt, earliest, playerSlotTimes, turnTime, windowSlotTimes, windowTime,
} from './clock.ts';
import { checkOutcome, finalPlacements } from './placements.ts';
import { applyStep, checkConfigFor, initialState, parseWith, seatSetups } from './replay.ts';
import { deriveSeed } from './rng.ts';

// ---------------------------------------------------------------------------------------------------
// Types (section 2)
// ---------------------------------------------------------------------------------------------------

export type Phase = 'countdown' | 'running' | 'finished' | 'aborted';
export type Controller = 'human' | 'autopilot' | 'bot';
export type LeaveHow = 'resigned' | 'forfeited' | 'noShow';
export type ActedBy = 'player' | 'bot' | 'default';
export type EndKind = 'complete' | 'cap' | 'all-left';

/** Host configuration. Copied into MatchConfig.settings at start; the same for the whole match. */
export interface HostSettings {
  countdownMs: number;        // default 5000; 0 starts the first decision at once
  botBudgetMs: number;        // default 2000; a bot answer later than this is replaced by the default action
  resumeMinMs: number;        // default 15000; after a restart the reopened decision runs at least this long
  botReactMs: number;         // default 1200; delay before a bot's answer counts in an 'any' window
  forfeitMissed: number;      // default 2
  forfeitOfflineMs: number;   // default 180000
  snapshotEvery: number;      // default 25
}

/** The defaults named above. A tool that builds configs copies them and does not repeat the numbers. */
export const DEFAULT_HOST_SETTINGS: Readonly<HostSettings> = Object.freeze({
  countdownMs: 5000,
  botBudgetMs: 2000,
  resumeMinMs: 15000,
  botReactMs: 1200,
  forfeitMissed: 2,
  forfeitOfflineMs: 180000,
  snapshotEvery: 25,
});

/** The durable part of a seat. Written with every step. */
export interface SeatLedger {
  seat: Seat;
  controller: Controller;
  bankMs: number;
  missed: number;         // decisions in a row not answered by the player
  missedTotal: number;
  hasActed: boolean;      // the player has had a submission of their own accepted
  incidents: number;      // bot answers that were late or illegal
}
export interface Leave {
  how: LeaveHow;
  step: number;          // steps resolved when the player left
  at: number;
  acted: boolean;        // the player had had a submission of their own accepted by then
}
export interface SeatState extends SeatLedger {
  connected: boolean;
  offlineSince: number | null;
  left: Leave | null;     // set once, never cleared
}

export interface Slot<A> {
  seat: Seat;
  actor: 'player' | 'bot';   // who answers for the seat in this decision
  timedOut: boolean;         // the player's time ran out and the stand-in took the slot
  turnEndsAt: number;        // free time ends
  dueAt: number;             // turn time and bank end
  // action null: pass. `at`: when it was given; for a bot's answer held in a window, when it starts to count.
  answer: { by: ActedBy; action: A | null; cmdId: string | null; at: number } | null;
}
export interface OpenDecision<A> { decision: Decision; openedAt: number; slots: Slot<A>[] }

export interface HostState<G extends GameTypes> {
  v: 1;                           // format of this object
  config: MatchConfig<G['options']>;
  phase: Phase;
  now: number;                    // latest time seen
  startedAt: number;
  runningSince: number | null;    // when the countdown was due to end: `startedAt + countdownMs`; null before that
  step: number;                   // steps resolved so far; the open decision is "decision `step`"
  state: G['state'];
  seats: SeatState[];
  written: SeatLedger[];          // every seat's ledger as written with the last step; as started, before the first
  open: OpenDecision<G['action']> | null;
  replies: Record<string, { step: number; reply: Reply }>;   // by seat and command id, for this step and the one before
  end: { how: EndKind | 'aborted'; reason: string; at: number } | null;
}

export type HostInput =
  | { t: 'submit'; now: number; seat: Seat; step: number; cmdId: string; action: unknown }
  | { t: 'botAction'; now: number; seat: Seat; step: number; action: unknown }   // null: the bot passes
  | { t: 'conn'; now: number; seat: Seat; up: boolean }
  | { t: 'resign'; now: number; seat: Seat; cmdId: string }
  | { t: 'reclaim'; now: number; seat: Seat; cmdId: string }
  | { t: 'tick'; now: number }
  | { t: 'cancel'; now: number; reason: string };

export type ReplyCode =
  | 'NOT_RUNNING' | 'STALE_STEP' | 'NOT_YOUR_TURN' | 'SEAT_NOT_CONTROLLED'
  | 'ALREADY_SUBMITTED' | 'INVALID_ACTION' | 'ILLEGAL';
export type Reply = { ok: true } | { ok: false; code: ReplyCode; reason?: string; detail?: unknown };
// ILLEGAL carries the game's own code in `reason` and its optional `detail`.

export interface StepRecord<A> {
  step: number;                                        // 1, 2, 3 ... without gaps
  at: number;
  batch: { seat: Seat; action: A; by: ActedBy }[];     // ascending seat; what `resolve` was given
  seats: SeatLedger[];                                 // every seat, after this step
}
export interface LeaveRecord extends Leave { seat: Seat }
export interface Snapshot<G extends GameTypes> { step: number; host: HostState<G> }   // host.open is null

export interface DecisionInfo extends Decision {
  step: number;
  openedAt: number;
  clocks: { seat: Seat; turnEndsAt: number; dueAt: number }[];
}
export interface SeatInfo { seat: Seat; controller: Controller; connected: boolean; left: LeaveHow | null }

export type HostMessage<G extends GameTypes> =
  | { t: 'step'; step: number; events: G['event'][]; view: G['view'];
      decision: DecisionInfo | null; timedOut: Seat[]; startsAt?: number }
  | { t: 'locked'; step: number; seats: Seat[] }       // seats that have answered the open decision
  | { t: 'seat'; seat: SeatInfo };

export interface SyncInfo<G extends GameTypes> {
  phase: Phase; step: number; view: G['view'];
  decision: DecisionInfo | null; startsAt: number | null;
  seats: SeatInfo[]; locked: Seat[];
  mine: G['action'] | null;                            // a seat's own unresolved submission
  end: { how: EndKind | 'aborted'; reason: string } | null;
}

export interface MatchResult<G extends GameTypes> {
  end: EndKind;
  at: number;
  step: number;                    // steps resolved
  outcome: Outcome;                // final placements (section 9); `reason` is the game's
  facts: G['facts'][] | null;      // by seat; null when the game has no `facts`
  seats: (SeatLedger & { left: Leave | null })[];   // as written with the last step, plus the leaves (section 9)
  seed: string;                    // the match seed, public from now on
}

export type HostEffect<G extends GameTypes> =
  | { t: 'persistStep'; record: StepRecord<G['action']> }
  | { t: 'persistLeave'; record: LeaveRecord }
  | { t: 'snapshot'; snapshot: Snapshot<G> }
  | { t: 'reply'; seat: Seat; cmdId: string; reply: Reply }
  | { t: 'send'; to: Seat | 'spectator' | 'all'; msg: HostMessage<G> }
  | { t: 'runBot'; seat: Seat; step: number; bot: string; view: G['view']; rngSeed: string; budgetMs: number }
  | { t: 'finish'; result: MatchResult<G> }
  | { t: 'abort'; reason: string; at: number; fault?: GameFault }   // `fault` with `game-fault` only
  | { t: 'schedule'; at: number };

/** What failed in the game's code. Server-only (section 14). */
export interface GameFault {
  fn: 'setup' | 'decision' | 'resolve' | 'view' | 'outcome' | 'facts' | 'maxSteps';
  message: string;   // the error's text, or what was wrong with the returned value
}

export interface HostResult<G extends GameTypes> { h: HostState<G>; effects: HostEffect<G>[] }

/**
 * Thrown only when a shell misuses the host: a seat that does not exist, an input for a match that
 * was never started, `'omniscient'` asked of a running match, stored data that does not fit together.
 * Nothing a player sends can cause it (section 1).
 */
export class HostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostError';
  }
}

// ---------------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------------

/**
 * A rules function threw or returned something invalid. Never leaves this file: the match is aborted,
 * and what failed goes into the `abort` effect and nowhere else (section 14).
 */
class RulesFault extends Error {
  readonly fault: GameFault;
  constructor(fn: GameFault['fn'], message: string) {
    super(message);
    this.name = 'RulesFault';
    this.fault = { fn, message };
  }
}

/** One call's working set: a private copy of the host state, the effects so far, and the time. */
interface Work<G extends GameTypes> {
  readonly def: GameDefinition<G>;
  h: HostState<G>;
  readonly effects: HostEffect<G>[];
  readonly now: number;
  replied: boolean;
  cap: number | null;   // the game's `maxSteps` for this match, once this call has asked for it
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/**
 * A copy that can be changed without touching `h`: the seats, the slots and the reply memory are
 * copied; the config, the game's state, the written ledgers, leaves and answers are shared and only
 * ever replaced.
 */
function draftOf<G extends GameTypes>(h: HostState<G>): HostState<G> {
  return {
    ...h,
    seats: h.seats.map((seat) => ({ ...seat })),
    open: h.open === null ? null : { decision: h.open.decision, openedAt: h.open.openedAt, slots: h.open.slots.map((slot) => ({ ...slot })) },
    replies: { ...h.replies },
  };
}

function isLive(h: HostState<GameTypes>): boolean {
  return h.phase === 'countdown' || h.phase === 'running';
}

/** The text of whatever a rules function threw. Never throws itself. */
function textOf(thrown: unknown): string {
  try {
    const message: unknown = typeof thrown === 'object' && thrown !== null ? (thrown as { message?: unknown }).message : undefined;
    const text = typeof message === 'string' ? message : String(thrown);
    return text === '' ? 'an error without a message' : text;
  } catch {
    return 'an error that could not be read';
  }
}

function guard<T>(fn: GameFault['fn'], run: () => T): T {
  try {
    return run();
  } catch (thrown) {
    throw new RulesFault(fn, textOf(thrown));
  }
}

/**
 * The most steps this match may resolve: the game's `maxSteps` for the seats and options of the config
 * (engine contract, section 3, rule 7). Anything but a whole number of at least 1 is a game fault.
 * It is not kept in the host state: the function is pure, so every call that needs it asks again.
 */
function stepCap<G extends GameTypes>(w: Work<G>): number {
  if (w.cap === null) {
    const { config } = w.h;
    const given: unknown = guard('maxSteps', () => w.def.maxSteps({ seats: seatSetups(config), options: config.options }));
    if (typeof given !== 'number' || !Number.isSafeInteger(given) || given < 1) {
      throw new RulesFault('maxSteps', `maxSteps returned ${textOf(given)}, not a whole number of at least 1`);
    }
    w.cap = given;
  }
  return w.cap;
}

/** A match cannot outrun `maxSteps` (section 14): a decision after the last allowed step is a game fault. */
function holdToCap<G extends GameTypes>(w: Work<G>, next: Decision | null): void {
  if (next !== null && w.h.step >= stepCap(w)) {
    throw new RulesFault('maxSteps', `a decision is still open after ${w.h.step} steps; maxSteps is ${stepCap(w)}`);
  }
}

function isHumanSeat(config: MatchConfig, seat: Seat): boolean {
  return config.seats[seat]!.occupant.kind === 'human';
}

/** Every seat with a human occupant, then the spectators (section 4, "each viewer"). */
function viewersOf(config: MatchConfig): (Seat | 'spectator')[] {
  const viewers: (Seat | 'spectator')[] = config.seats.filter((s) => s.occupant.kind === 'human').map((s) => s.seat);
  viewers.push('spectator');
  return viewers;
}

function viewOf<G extends GameTypes>(w: Work<G>, viewer: Viewer): G['view'] {
  return guard('view', () => w.def.view(w.h.state, viewer));
}

function ledgerOf(seat: SeatState): SeatLedger {
  return {
    seat: seat.seat, controller: seat.controller, bankMs: seat.bankMs, missed: seat.missed,
    missedTotal: seat.missedTotal, hasActed: seat.hasActed, incidents: seat.incidents,
  };
}

function seatInfo(seat: SeatState): SeatInfo {
  return { seat: seat.seat, controller: seat.controller, connected: seat.connected, left: seat.left?.how ?? null };
}

function decisionInfo<G extends GameTypes>(h: HostState<G>): DecisionInfo | null {
  if (h.open === null) return null;
  return {
    ...h.open.decision,
    step: h.step,
    openedAt: h.open.openedAt,
    clocks: h.open.slots.map((slot) => ({ seat: slot.seat, turnEndsAt: slot.turnEndsAt, dueAt: slot.dueAt })),
  };
}

function lockedSeats<G extends GameTypes>(h: HostState<G>): Seat[] {
  if (h.open === null || h.open.decision.resolveWhen !== 'all') return [];
  return h.open.slots.filter((slot) => slot.answer !== null).map((slot) => slot.seat);
}

function sendSeat<G extends GameTypes>(w: Work<G>, seat: SeatState): void {
  w.effects.push({ t: 'send', to: 'all', msg: { t: 'seat', seat: seatInfo(seat) } });
}

function sendLocked<G extends GameTypes>(w: Work<G>): void {
  w.effects.push({ t: 'send', to: 'all', msg: { t: 'locked', step: w.h.step, seats: lockedSeats(w.h) } });
}

/** The step message for each viewer: its events, its view, the open decision (section 6, resolving, 8). */
function sendStep<G extends GameTypes>(
  w: Work<G>, events: readonly GameEvent<G['event']>[], timedOut: Seat[], startsAt?: number,
): void {
  const decision = decisionInfo(w.h);
  for (const viewer of viewersOf(w.h.config)) {
    const mine = events
      .filter((event) => event.to === 'all' || (typeof viewer === 'number' && event.to.includes(viewer)))
      .map((event) => event.data);
    const msg: HostMessage<G> = { t: 'step', step: w.h.step, events: mine, view: viewOf(w, viewer), decision, timedOut };
    if (startsAt !== undefined) msg.startsAt = startsAt;
    w.effects.push({ t: 'send', to: viewer, msg });
  }
}

function runBot<G extends GameTypes>(w: Work<G>, seat: Seat): void {
  const { config, step } = w.h;
  const occupant = config.seats[seat]!.occupant;
  w.effects.push({
    t: 'runBot', seat, step,
    bot: occupant.kind === 'bot' ? occupant.bot : config.standInBot,
    view: viewOf(w, seat),
    rngSeed: deriveSeed(config.seed, 4, step, seat),
    budgetMs: config.settings.botBudgetMs,
  });
}

function runBots<G extends GameTypes>(w: Work<G>): void {
  for (const slot of w.h.open?.slots ?? []) if (slot.actor === 'bot' && slot.answer === null) runBot(w, slot.seat);
}

/** How many replies the host remembers for one seat (section 5). */
const REPLIES_PER_SEAT = 32;

/**
 * Answers a command and remembers the answer for a repeat of the same command (section 5): at most
 * the 32 newest of a seat, so a client cannot make a room's memory grow by sending commands.
 * The memory is one plain record; a record lists its keys in the order they were added, so the
 * oldest reply of a seat is the first of its keys. It never holds more than 32 entries per seat,
 * which keeps the copy made for every input small.
 */
function reply<G extends GameTypes>(w: Work<G>, seat: Seat, cmdId: string, answer: Reply): void {
  const { replies } = w.h;
  replies[replyKey(seat, cmdId)] = { step: w.h.step, reply: answer };
  const mine = Object.keys(replies).filter((key) => key.startsWith(`${seat}:`));
  for (let i = 0; i < mine.length - REPLIES_PER_SEAT; i++) delete replies[mine[i]!];
  w.effects.push({ t: 'reply', seat, cmdId, reply: answer });
  w.replied = true;
}

// Replies are remembered per seat: a command id is the client's choice, and a reply can carry what the
// game said about that seat's own action, so a seat that uses another seat's id gets its own answer.
// A seat number is one digit, so the prefix before the colon names exactly one seat.
function replyKey(seat: Seat, cmdId: string): string {
  return `${seat}:${cmdId}`;
}

function refuse<G extends GameTypes>(w: Work<G>, seat: Seat, cmdId: string, code: ReplyCode): void {
  reply(w, seat, cmdId, { ok: false, code });
}

/** The game's next decision, checked: an invalid one is a game fault (section 1). */
function askDecision<G extends GameTypes>(w: Work<G>): Decision | null {
  const given: unknown = guard('decision', () => w.def.decision(w.h.state));
  if (given === null) return null;
  const bad = (what: string): RulesFault => new RulesFault('decision', `decision returned ${what}`);
  if (!isRecord(given) || !Array.isArray(given['seats']) || given['seats'].length === 0) throw bad('no decision with at least one seat');
  const seats: Seat[] = [];
  for (const seat of given['seats'] as unknown[]) {
    if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat >= w.h.seats.length) throw bad('a seat that does not exist');
    if (seats.length > 0 && seat <= seats[seats.length - 1]!) throw bad('seats that are not in ascending order');
    seats.push(seat);
  }
  const resolveWhen = given['resolveWhen'];
  if (resolveWhen !== 'all' && resolveWhen !== 'any') throw bad("a `resolveWhen` that is neither 'all' nor 'any'");
  if (typeof given['revisable'] !== 'boolean') throw bad('a `revisable` that is no boolean');
  const decision: Decision = { seats, resolveWhen, revisable: given['revisable'] };
  const turnMs = given['turnMs'];
  if (turnMs !== undefined) {
    if (!isTime(turnMs) || turnMs < 1) throw bad('a `turnMs` that is not a whole number of at least 1');
    decision.turnMs = turnMs;
  }
  return decision;
}

/** Opens a decision at `now`: one slot per listed seat (section 6, opening; section 11 for `resumed`). */
function openDecision<G extends GameTypes>(w: Work<G>, decision: Decision, resumed: boolean): void {
  const { config } = w.h;
  const atLeast = resumed ? config.settings.resumeMinMs : 0;
  const slots: Slot<G['action']>[] = decision.seats.map((seat) => {
    const state = w.h.seats[seat]!;
    const actor = state.controller === 'human' ? 'player' : 'bot';
    const times =
      decision.resolveWhen === 'any' ? windowSlotTimes(w.now, windowTime(config.clock, decision, atLeast))
      : actor === 'player' ? playerSlotTimes(w.now, turnTime(config.clock, decision, state.hasActed, atLeast), state.bankMs)
      : botSlotTimes(w.now, config.settings.botBudgetMs);
    return { seat, actor, timedOut: false, turnEndsAt: times.turnEndsAt, dueAt: times.dueAt, answer: null };
  });
  w.h.open = { decision, openedAt: w.now, slots };
}

/** The end of the countdown: the first decision opens (section 4, second row). */
function beginRunning<G extends GameTypes>(w: Work<G>): void {
  w.h.phase = 'running';
  // The planned end of the countdown, not the time of the tick that noticed it: a snapshot of step 0
  // can give that back, so the cap does not move with a late tick or a restart.
  w.h.runningSince = w.h.startedAt + w.h.config.settings.countdownMs;
  const decision = askDecision(w);
  if (decision === null) {
    finishMatch(w, 'complete');
    return;
  }
  openDecision(w, decision, false);
  sendStep(w, [], []);
  runBots(w);
}

function abortMatch<G extends GameTypes>(w: Work<G>, reason: string): void {
  w.h.phase = 'aborted';
  w.h.open = null;
  w.h.end = { how: 'aborted', reason, at: w.now };
  w.effects.push({ t: 'abort', reason, at: w.now });
}

/**
 * The end by a failing rules function. What failed is in the effect only, for the server (section 14):
 * a game's error text can quote hidden state, so it is not in the host state and in nothing that is sent.
 */
function abortOnFault<G extends GameTypes>(w: Work<G>, fault: GameFault): void {
  w.h.phase = 'aborted';
  w.h.open = null;
  w.h.end = { how: 'aborted', reason: 'game-fault', at: w.now };
  w.effects.push({ t: 'abort', reason: 'game-fault', at: w.now, fault: { fn: fault.fn, message: fault.message } });
}

/**
 * The seats of a result (section 9): each ledger as written with the last step, plus the leaves.
 * What a decision that never resolved did to a seat is not in it, so the same stored match always
 * gives the same seats.
 */
function writtenSeats<G extends GameTypes>(h: HostState<G>): MatchResult<G>['seats'] {
  return h.written.map((ledger) => {
    const left = h.seats[ledger.seat]!.left;
    if (left === null) return { ...ledger, left: null };
    return { ...ledger, controller: 'bot', hasActed: ledger.hasActed || left.acted, left };
  });
}

/** The result of a match that ends now (section 9): the game's ranking, then the leaver rule, then facts. */
function resultOf<G extends GameTypes>(w: Work<G>, end: EndKind): MatchResult<G> {
  const { config, state } = w.h;
  const setups = seatSetups(config);
  const game = guard('outcome', () => w.def.outcome(state));
  const verdict = checkOutcome(game, setups);
  if (!verdict.ok) throw new RulesFault('outcome', `outcome returned an invalid outcome (${verdict.code})`);
  const leaves = w.h.seats.flatMap((seat) => (seat.left === null ? [] : [{ seat: seat.seat, step: seat.left.step }]));
  const outcome = finalPlacements(game, config.seats, leaves);
  const final = checkOutcome(outcome, setups);
  if (!final.ok) throw new RulesFault('outcome', `the final placements made from the outcome are invalid (${final.code})`);
  let facts: G['facts'][] | null = null;
  if (w.def.facts !== undefined) {
    const given: unknown = guard('facts', () => w.def.facts!(state, outcome));
    if (!Array.isArray(given) || given.length !== config.seats.length) {
      throw new RulesFault('facts', `facts did not return one entry for each of the ${config.seats.length} seats`);
    }
    facts = given as G['facts'][];
  }
  return {
    end, at: w.now, step: w.h.step, outcome, facts,
    seats: writtenSeats(w.h),
    seed: config.seed,
  };
}

function finishMatch<G extends GameTypes>(w: Work<G>, end: EndKind): void {
  const result = resultOf(w, end);
  w.h.phase = 'finished';
  w.h.open = null;
  w.h.end = { how: end, reason: result.outcome.reason, at: w.now };
  w.effects.push({ t: 'finish', result });
}

/**
 * 'all-left' or 'never-started' when every seat with a human occupant has left; otherwise null.
 * Whether a human ever acted is read from what is written: a written ledger, or a leave record
 * (a player who submitted and left before that step resolved has acted).
 */
function leftEnding<G extends GameTypes>(h: HostState<G>): 'all-left' | 'never-started' | null {
  const humans = h.seats.filter((seat) => isHumanSeat(h.config, seat.seat));
  if (humans.length === 0 || humans.some((seat) => seat.left === null)) return null;
  return humans.some((seat) => h.written[seat.seat]!.hasActed || seat.left!.acted) ? 'all-left' : 'never-started';
}

function endAs<G extends GameTypes>(w: Work<G>, ending: EndKind | 'never-started'): void {
  if (ending === 'never-started') abortMatch(w, 'never-started');
  else finishMatch(w, ending);
}

/** The stand-in takes a slot its player will not answer (sections 6 and 8). */
function takeSlot<G extends GameTypes>(w: Work<G>, slot: Slot<G['action']>): void {
  slot.actor = 'bot';
  // In a window the closing time stays.
  if (w.h.open!.decision.resolveWhen === 'all') slot.dueAt = w.now + w.h.config.settings.botBudgetMs;
}

/**
 * Leaving a seat (section 8): the leave is written at once, the table is told, the match ends if no
 * human is left, and otherwise the stand-in takes a slot the player had not answered.
 */
function leaveSeat<G extends GameTypes>(w: Work<G>, seat: SeatState, how: LeaveHow, cmdId?: string): void {
  seat.left = { how, step: w.h.step, at: w.now, acted: seat.hasActed };
  seat.controller = 'bot';
  w.effects.push({ t: 'persistLeave', record: { seat: seat.seat, ...seat.left } });
  if (cmdId !== undefined) reply(w, seat.seat, cmdId, { ok: true });
  sendSeat(w, seat);
  const ending = leftEnding(w.h);
  if (ending !== null) {
    endAs(w, ending);
    return;
  }
  const slot = w.h.open?.slots.find((s) => s.seat === seat.seat);
  if (slot !== undefined && slot.answer === null && slot.actor === 'player') {
    takeSlot(w, slot);
    runBot(w, seat.seat);
  }
}

/** Schema, then the game's `validate` on the seat's own view (section 6, checks 6 and 7). */
function checkAction<G extends GameTypes>(w: Work<G>, seat: Seat, raw: unknown):
  { ok: true; action: G['action'] } | { ok: false; reply: Reply & { ok: false } } {
  const parsed = parseWith(w.def.actionSchema, raw);
  if (!parsed.ok) return { ok: false, reply: { ok: false, code: 'INVALID_ACTION' } };
  const view = viewOf(w, seat);
  let verdict: unknown;
  try {
    verdict = w.def.validate(view, seat, parsed.value);
  } catch {
    return { ok: false, reply: { ok: false, code: 'INVALID_ACTION' } };
  }
  if (isRecord(verdict) && verdict['ok'] === true) return { ok: true, action: parsed.value };
  if (!isRecord(verdict) || verdict['ok'] !== false || typeof verdict['code'] !== 'string') {
    return { ok: false, reply: { ok: false, code: 'INVALID_ACTION' } };
  }
  const illegal: Reply & { ok: false } = { ok: false, code: 'ILLEGAL', reason: verdict['code'] };
  if (verdict['detail'] !== undefined) illegal.detail = verdict['detail'];
  return { ok: false, reply: illegal };
}

/** The default action for a bot that gave no usable answer; a pass if it is null, illegal or throws. */
function defaultAnswer<G extends GameTypes>(w: Work<G>, seat: Seat): G['action'] | null {
  const view = viewOf(w, seat);
  let given: unknown;
  try {
    given = w.def.defaultAction(view, seat);
  } catch {
    return null;
  }
  if (given === null || given === undefined) return null;
  const parsed = parseWith(w.def.actionSchema, given);
  if (!parsed.ok) return null;
  try {
    const verdict: unknown = w.def.validate(view, seat, parsed.value);
    return isRecord(verdict) && verdict['ok'] === true ? parsed.value : null;
  } catch {
    return null;
  }
}

/** After an answer to an 'all' decision: tell the table who has answered, and resolve when all have. */
function afterAnswer<G extends GameTypes>(w: Work<G>, first: boolean): void {
  if (first) sendLocked(w);
  const open = w.h.open!;
  if (open.slots.every((slot) => slot.answer !== null)) resolveStep(w, open.slots);
}

/** A player's slot of an 'all' decision at its `dueAt` (section 6, "when time runs out"). */
function timeOutPlayer<G extends GameTypes>(w: Work<G>, slot: Slot<G['action']>): void {
  const seat = w.h.seats[slot.seat]!;
  slot.timedOut = true;
  seat.bankMs = 0;
  if (!seat.hasActed) {
    leaveSeat(w, seat, 'noShow');   // a no-show: the leave hands the slot to the stand-in
    return;
  }
  seat.controller = 'autopilot';
  takeSlot(w, slot);
  sendSeat(w, seat);
  runBot(w, slot.seat);
}

/** A bot's slot of an 'all' decision at its `dueAt`: the default action, and an incident. */
function timeOutBot<G extends GameTypes>(w: Work<G>, slot: Slot<G['action']>): void {
  w.h.seats[slot.seat]!.incidents++;
  slot.answer = { by: 'default', action: defaultAnswer(w, slot.seat), cmdId: null, at: w.now };
  afterAnswer(w, true);
}

/**
 * Settles the first thing that is due, in the order of section 3: the end of the countdown; the open
 * decision by ascending seat (held bot answers, overdue slots, a closed window); seats offline for
 * too long; the match cap. Returns false when nothing is due.
 */
function settleOne<G extends GameTypes>(w: Work<G>): boolean {
  const { h, now } = w;
  const { settings } = h.config;
  if (h.phase === 'countdown') {
    if (now >= h.startedAt + settings.countdownMs) {
      beginRunning(w);
      return true;
    }
  } else if (h.open !== null) {
    const open = h.open;
    if (open.decision.resolveWhen === 'any') {
      const held = open.slots.find((slot) => slot.answer !== null && slot.answer.action !== null && slot.answer.at <= now);
      if (held !== undefined) {
        resolveStep(w, [held]);
        return true;
      }
      if (open.slots[0]!.dueAt <= now) {
        resolveStep(w, []);
        return true;
      }
    } else {
      const due = open.slots.find((slot) => slot.answer === null && slot.dueAt <= now);
      if (due !== undefined) {
        if (due.actor === 'player') timeOutPlayer(w, due);
        else timeOutBot(w, due);
        return true;
      }
    }
  }
  for (const seat of h.seats) {
    if (seat.left === null && !seat.connected && seat.offlineSince !== null && isHumanSeat(h.config, seat.seat)
      && now >= seat.offlineSince + settings.forfeitOfflineMs) {
      leaveSeat(w, seat, 'forfeited');
      return true;
    }
  }
  const cap = capAt(h.config.clock, h.runningSince);
  if (cap !== null && now >= cap) {
    finishMatch(w, 'cap');
    return true;
  }
  return false;
}

/** Settles everything that is due at or before `now`, as happening at `now`, until nothing is. */
function settle<G extends GameTypes>(w: Work<G>): void {
  while (isLive(w.h) && settleOne(w)) { /* until nothing is due */ }
}

/**
 * Resolves the open decision (section 6, "resolving"). `answered` are the slots whose answers make
 * the batch: every slot of an 'all' decision, the one winner of a window, or none when it closed.
 * If a rules function fails on the way, nothing of the step remains: the state and the effects are
 * as they were, and the fault goes on to abort the match.
 */
function resolveStep<G extends GameTypes>(w: Work<G>, answered: readonly Slot<G['action']>[]): void {
  const before = draftOf(w.h);
  const mark = w.effects.length;
  try {
    resolveOpen(w, answered);
  } catch (error) {
    if (error instanceof RulesFault) {
      w.h = before;
      w.effects.length = mark;
    }
    throw error;
  }
}

function resolveOpen<G extends GameTypes>(w: Work<G>, answered: readonly Slot<G['action']>[]): void {
  const { h } = w;
  const { config } = h;
  const open = h.open!;
  const n = h.step + 1;

  // 1. The batch, in ascending seat order (the slots already are); a pass is missing from it.
  const batch: StepRecord<G['action']>['batch'] = [];
  for (const slot of answered) {
    if (slot.answer !== null && slot.answer.action !== null) batch.push({ seat: slot.seat, action: slot.answer.action, by: slot.answer.by });
  }

  // 2 and 3. Clocks and missed decisions; a window changes neither.
  if (open.decision.resolveWhen === 'all') {
    for (const slot of open.slots) {
      const seat = h.seats[slot.seat]!;
      if (slot.answer?.by === 'player') seat.bankMs = bankAfterAnswer(seat.bankMs, slot.answer.at, slot.turnEndsAt, config.clock.incrementMs);
      if (slot.actor === 'bot' && seat.controller === 'autopilot') {
        seat.missed++;
        seat.missedTotal++;
      }
    }
  }
  const timedOut = open.slots.filter((slot) => slot.timedOut).map((slot) => slot.seat);

  // 4. The game resolves the step with the step's own random stream.
  const resolved: unknown = guard('resolve', () => applyStep(w.def, config, h.state, { step: n, batch }));
  if (!isRecord(resolved) || !('state' in resolved) || !Array.isArray(resolved['events'])) {
    throw new RulesFault('resolve', 'resolve did not return a state and a list of events');
  }
  const events = resolved['events'] as GameEvent<G['event']>[];
  for (const event of events) {
    if (!isRecord(event) || !('data' in event)) throw new RulesFault('resolve', 'resolve returned an event without `data`');
    const to: unknown = event.to;
    if (to !== 'all' && !(Array.isArray(to) && to.every((seat) => typeof seat === 'number'))) {
      throw new RulesFault('resolve', "resolve returned an event whose `to` is neither 'all' nor a list of seats");
    }
  }
  h.state = resolved['state'] as G['state'];
  h.step = n;
  h.open = null;
  for (const key of Object.keys(h.replies)) if (h.replies[key]!.step < n - 1) delete h.replies[key];

  // 5. The step is written before anything about it is sent.
  h.written = h.seats.map(ledgerOf);
  w.effects.push({ t: 'persistStep', record: { step: n, at: w.now, batch, seats: h.written } });
  if (n % config.settings.snapshotEvery === 0) w.effects.push({ t: 'snapshot', snapshot: snapshotOf(h) });

  // 6. Forfeits: on autopilot, offline, and the missed limit reached.
  const forfeited: SeatState[] = [];
  for (const seat of h.seats) {
    if (seat.controller === 'autopilot' && !seat.connected && seat.missed >= config.settings.forfeitMissed) {
      seat.left = { how: 'forfeited', step: n, at: w.now, acted: seat.hasActed };
      seat.controller = 'bot';
      w.effects.push({ t: 'persistLeave', record: { seat: seat.seat, ...seat.left } });
      forfeited.push(seat);
    }
  }

  // 7. The end of the game, the end by leaving, or the next decision. A game that still has a
  // decision after its last allowed step has failed (section 14).
  const next = askDecision(w);
  holdToCap(w, next);
  const ending = next === null ? 'complete' : leftEnding(h);
  if (next !== null && ending === null) openDecision(w, next, false);

  // 8. Each viewer's step message, then the seats that changed, then the bots or the end.
  sendStep(w, events, timedOut);
  for (const seat of forfeited) sendSeat(w, seat);
  if (ending !== null) endAs(w, ending);
  else runBots(w);
}

/** The host state as a snapshot stores it: no open decision, no remembered replies. */
function snapshotOf<G extends GameTypes>(h: HostState<G>): Snapshot<G> {
  return { step: h.step, host: { ...draftOf(h), open: null, replies: {} } };
}

/** The one `schedule` of a match that goes on: the earliest moment at which something becomes due. */
function schedule<G extends GameTypes>(w: Work<G>): void {
  const { h } = w;
  const { settings } = h.config;
  const moments: (number | null)[] = [capAt(h.config.clock, h.runningSince)];
  if (h.phase === 'countdown') moments.push(h.startedAt + settings.countdownMs);
  if (h.open !== null) {
    const window = h.open.decision.resolveWhen === 'any';
    if (window) moments.push(h.open.slots[0]!.dueAt);
    for (const slot of h.open.slots) {
      if (slot.answer === null) moments.push(slot.dueAt);
      else if (window && slot.answer.action !== null) moments.push(slot.answer.at);
    }
  }
  for (const seat of h.seats) {
    if (seat.left === null && !seat.connected && seat.offlineSince !== null && isHumanSeat(h.config, seat.seat)) {
      moments.push(seat.offlineSince + settings.forfeitOfflineMs);
    }
  }
  const at = earliest(moments);
  if (at === null) throw new HostError('The host has nothing to wait for: this host state was not made by the host.');
  w.effects.push({ t: 'schedule', at });
}

// ---------------------------------------------------------------------------------------------------
// Inputs (sections 5 to 8)
// ---------------------------------------------------------------------------------------------------

function onSubmit<G extends GameTypes>(w: Work<G>, input: Extract<HostInput, { t: 'submit' }>): void {
  const { h } = w;
  const { seat, cmdId } = input;
  if (h.phase !== 'running' || h.open === null) return refuse(w, seat, cmdId, 'NOT_RUNNING');
  if (input.step !== h.step) return refuse(w, seat, cmdId, 'STALE_STEP');
  const open = h.open;
  const slot = open.slots.find((s) => s.seat === seat);
  if (slot === undefined) return refuse(w, seat, cmdId, 'NOT_YOUR_TURN');
  if (slot.actor !== 'player') return refuse(w, seat, cmdId, 'SEAT_NOT_CONTROLLED');
  const window = open.decision.resolveWhen === 'any';
  if (slot.answer !== null && (window || !open.decision.revisable)) return refuse(w, seat, cmdId, 'ALREADY_SUBMITTED');
  const checked = checkAction(w, seat, input.action);
  if (!checked.ok) return reply(w, seat, cmdId, checked.reply);

  const first = slot.answer === null;
  slot.answer = { by: 'player', action: checked.action, cmdId, at: w.now };
  h.seats[seat]!.hasActed = true;
  reply(w, seat, cmdId, { ok: true });
  if (window) resolveStep(w, [slot]);
  else afterAnswer(w, first);
}

function onBotAction<G extends GameTypes>(w: Work<G>, input: Extract<HostInput, { t: 'botAction' }>): void {
  const { h } = w;
  if (h.phase !== 'running' || h.open === null || input.step !== h.step) return;
  const open = h.open;
  const slot = open.slots.find((s) => s.seat === input.seat);
  if (slot === undefined || slot.actor !== 'bot' || slot.answer !== null) return;
  const window = open.decision.resolveWhen === 'any';

  let by: ActedBy = 'bot';
  let action: G['action'] | null = null;
  if (input.action !== null) {
    const checked = checkAction(w, input.seat, input.action);
    if (checked.ok) {
      action = checked.action;
    } else {
      // Illegal: an incident, and the default action instead. A window uses no default action, so
      // there the bot has simply not acted.
      h.seats[input.seat]!.incidents++;
      by = 'default';
      action = window ? null : defaultAnswer(w, input.seat);
    }
  }
  if (window) {
    // Held: it counts from the reaction delay on, and stays secret. `settle` resolves it when due.
    slot.answer = { by, action, cmdId: null, at: Math.max(w.now, botCountsAt(open.openedAt, slot.dueAt - open.openedAt, h.config.settings.botReactMs)) };
    return;
  }
  slot.answer = { by, action, cmdId: null, at: w.now };
  afterAnswer(w, true);
}

function onConn<G extends GameTypes>(w: Work<G>, input: Extract<HostInput, { t: 'conn' }>): void {
  const seat = w.h.seats[input.seat]!;
  if (!isHumanSeat(w.h.config, input.seat) || seat.connected === input.up) return;
  seat.connected = input.up;
  seat.offlineSince = input.up ? null : w.now;
  sendSeat(w, seat);
}

function onResign<G extends GameTypes>(w: Work<G>, input: Extract<HostInput, { t: 'resign' }>): void {
  const seat = w.h.seats[input.seat]!;
  if (!isHumanSeat(w.h.config, input.seat) || seat.left !== null) return refuse(w, input.seat, input.cmdId, 'SEAT_NOT_CONTROLLED');
  leaveSeat(w, seat, 'resigned', input.cmdId);
}

function onReclaim<G extends GameTypes>(w: Work<G>, input: Extract<HostInput, { t: 'reclaim' }>): void {
  const seat = w.h.seats[input.seat]!;
  if (seat.controller === 'human') return reply(w, input.seat, input.cmdId, { ok: true });
  if (seat.controller !== 'autopilot' || !seat.connected) return refuse(w, input.seat, input.cmdId, 'SEAT_NOT_CONTROLLED');
  // From the next decision that opens; the open one stays with the stand-in.
  seat.controller = 'human';
  seat.missed = 0;
  reply(w, input.seat, input.cmdId, { ok: true });
  sendSeat(w, seat);
}

function handle<G extends GameTypes>(w: Work<G>, input: HostInput): void {
  switch (input.t) {
    case 'submit': return onSubmit(w, input);
    case 'botAction': return onBotAction(w, input);
    case 'conn': return onConn(w, input);
    case 'resign': return onResign(w, input);
    case 'reclaim': return onReclaim(w, input);
    case 'cancel': return abortMatch(w, input.reason);
    case 'tick': return;
  }
}

function isCommand(input: HostInput): input is Extract<HostInput, { cmdId: string }> {
  return input.t === 'submit' || input.t === 'resign' || input.t === 'reclaim';
}

function checkInput<G extends GameTypes>(h: HostState<G>, input: HostInput): void {
  const given: unknown = h;
  if (!isRecord(given) || given['v'] !== 1 || !Array.isArray(given['seats'])) throw new HostError('This match was never started: not a host state.');
  const raw: unknown = input;
  if (!isRecord(raw) || !isTime(raw['now'])) throw new HostError('Every input carries `now`, a whole number of milliseconds.');
  const kinds = ['submit', 'botAction', 'conn', 'resign', 'reclaim', 'tick', 'cancel'];
  if (typeof raw['t'] !== 'string' || !kinds.includes(raw['t'])) throw new HostError('Unknown input.');
  if ('seat' in input) {
    if (!Number.isInteger(input.seat) || input.seat < 0 || input.seat >= h.seats.length) throw new HostError(`Seat ${String(input.seat)} does not exist.`);
  }
  if (isCommand(input) && typeof input.cmdId !== 'string') throw new HostError('A command carries a command id.');
  if (input.t === 'cancel' && typeof input.reason !== 'string') throw new HostError('A cancel carries its reason.');
}

// ---------------------------------------------------------------------------------------------------
// The four functions (section 1)
// ---------------------------------------------------------------------------------------------------

/** Begin a match. The lobby (004) has already filled every seat. */
export function startHost<G extends GameTypes>(
  def: GameDefinition<G>, start: { config: MatchConfig<G['options']>; connected: Seat[]; now: number },
): HostResult<G> {
  const { config, connected, now } = start;
  const verdict = checkConfigFor(def, config, null);
  if (!verdict.ok) throw new HostError(`startHost: the config fails checkConfig (${verdict.code}).`);
  if (!isTime(now)) throw new HostError('startHost: `now` is a whole number of milliseconds.');
  if (!Array.isArray(connected)) throw new HostError('startHost: `connected` lists the seats that are connected.');
  for (const seat of connected) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= config.seats.length) throw new HostError(`startHost: seat ${String(seat)} does not exist.`);
  }

  const seats: SeatState[] = config.seats.map(({ seat, occupant }) => {
    const human = occupant.kind === 'human';
    const online = human && connected.includes(seat);
    return {
      seat, controller: human ? 'human' : 'bot', bankMs: config.clock.bankMs, missed: 0, missedTotal: 0,
      hasActed: false, incidents: 0, connected: online, offlineSince: human && !online ? now : null, left: null,
    };
  });
  const h: HostState<G> = {
    v: 1, config, phase: 'countdown', now, startedAt: now, runningSince: null, step: 0,
    state: null as G['state'], seats, written: seats.map(ledgerOf), open: null, replies: {}, end: null,
  };
  const w: Work<G> = { def, h, effects: [], now, replied: false, cap: null };
  try {
    stepCap(w);   // asked once here: a game without a usable `maxSteps` does not start
    h.state = guard('setup', () => initialState(def, config));
    w.effects.push({ t: 'snapshot', snapshot: snapshotOf(h) });
    if (config.settings.countdownMs === 0) beginRunning(w);
    else sendStep(w, [], [], now + config.settings.countdownMs);
  } catch (error) {
    if (!(error instanceof RulesFault)) throw error;
    abortOnFault(w, error.fault);
  }
  if (isLive(w.h)) schedule(w);
  return { h: w.h, effects: w.effects };
}

/** Apply one input. */
export function reduceHost<G extends GameTypes>(
  h: HostState<G>, input: HostInput, def: GameDefinition<G>,
): HostResult<G> {
  checkInput(h, input);
  if (!isLive(h)) {
    // Finished or aborted: unchanged. A command is refused, or answered as it was the first time.
    if (!isCommand(input)) return { h, effects: [] };
    const remembered = own(h.replies, replyKey(input.seat, input.cmdId));
    return { h, effects: [{ t: 'reply', seat: input.seat, cmdId: input.cmdId, reply: remembered?.reply ?? { ok: false, code: 'NOT_RUNNING' } }] };
  }

  // Time never runs backwards: an input from the past arrives at the latest time seen.
  const now = Math.max(input.now, h.now);
  const w: Work<G> = { def, h: draftOf(h), effects: [], now, replied: false, cap: null };
  w.h.now = now;
  try {
    settle(w);   // due things first
    if (isLive(w.h)) {
      const remembered = isCommand(input) ? own(w.h.replies, replyKey(input.seat, input.cmdId)) : undefined;
      if (remembered !== undefined && isCommand(input)) {
        w.effects.push({ t: 'reply', seat: input.seat, cmdId: input.cmdId, reply: remembered.reply });
        w.replied = true;
      } else {
        handle(w, input);
        settle(w);
      }
    }
  } catch (error) {
    if (!(error instanceof RulesFault)) throw error;
    abortOnFault(w, error.fault);
  }
  if (isCommand(input) && !w.replied) {
    // The match ended before the command was looked at.
    const remembered = own(w.h.replies, replyKey(input.seat, input.cmdId));
    w.effects.push({ t: 'reply', seat: input.seat, cmdId: input.cmdId, reply: remembered?.reply ?? { ok: false, code: 'NOT_RUNNING' } });
  }
  if (isLive(w.h)) schedule(w);
  return { h: w.h, effects: w.effects };
}

/** Rebuild a running match from storage after a restart (section 11). */
export function resumeHost<G extends GameTypes>(
  def: GameDefinition<G>,
  stored: { snapshot: Snapshot<G>; steps: StepRecord<G['action']>[]; leaves: LeaveRecord[]; now: number },
): HostResult<G> {
  const { snapshot, steps, leaves } = stored;
  const from: unknown = snapshot?.host;
  if (!isRecord(from) || from['v'] !== 1 || !Array.isArray(from['seats']) || snapshot.step !== from['step']) {
    throw new HostError('resumeHost: not a snapshot of a host state.');
  }
  if (!isLive(snapshot.host)) throw new HostError('resumeHost: a snapshot is never taken of a match that has ended.');
  if (!isTime(stored.now)) throw new HostError('resumeHost: `now` is a whole number of milliseconds.');

  // 1. Start from the snapshot.
  const h = draftOf(snapshot.host);
  const { config } = h;
  let latest = Math.max(stored.now, h.now);
  for (const record of steps) latest = Math.max(latest, record.at);
  const w: Work<G> = { def, h, effects: [], now: latest, replied: false, cap: null };
  h.now = latest;

  try {
    // 2. The steps after it: the state from `applyStep`, the step number and every ledger from the record.
    for (const record of steps) {
      if (record.step !== h.step + 1 || !Array.isArray(record.seats) || record.seats.length !== h.seats.length) {
        throw new HostError(`resumeHost: step record ${String(record.step)} does not follow step ${h.step}.`);
      }
      const resolved = guard('resolve', () => applyStep(def, config, h.state, { step: record.step, batch: record.batch }));
      if (!isRecord(resolved) || !('state' in resolved)) throw new RulesFault('resolve', 'resolve did not return a state and a list of events');
      h.state = resolved.state;
      h.step = record.step;
      h.seats = h.seats.map((seat, index) => {
        const ledger = record.seats[index]!;
        if (ledger.seat !== seat.seat) throw new HostError(`resumeHost: step record ${record.step} has no ledger for seat ${seat.seat}.`);
        return { ...seat, ...ledgerOf({ ...seat, ...ledger }) };
      });
      h.written = h.seats.map(ledgerOf);
      // A snapshot taken at step 0 has no `runningSince`; once a step follows it, it is the planned
      // end of that snapshot's countdown.
      if (h.runningSince === null) h.runningSince = h.startedAt + config.settings.countdownMs;
      // The cap, as in live play: no stored step may leave a decision open after the last allowed one.
      if (h.step >= stepCap(w)) holdToCap(w, askDecision(w));
    }

    // 3. The leaves. A seat leaves once; a record for a bot's seat counts for nothing.
    for (const leave of leaves) {
      const seat = h.seats[leave.seat];
      if (seat === undefined) throw new HostError(`resumeHost: a leave record names seat ${String(leave.seat)}, which does not exist.`);
      if (!isHumanSeat(config, seat.seat) || seat.left !== null) continue;
      const acted = leave.acted === true;
      seat.left = { how: leave.how, step: leave.step, at: leave.at, acted };
      seat.controller = 'bot';
      if (acted) seat.hasActed = true;
    }

    // 4. What is not stored is reset.
    h.open = null;
    h.replies = {};
    for (const seat of h.seats) {
      seat.connected = false;
      seat.offlineSince = isHumanSeat(config, seat.seat) ? latest : null;
    }

    // 5. The endings, in the order complete, all-left or never-started, cap.
    const decision = askDecision(w);
    holdToCap(w, decision);
    const cap = capAt(config.clock, h.runningSince);
    const ending = decision === null ? 'complete' : leftEnding(h) ?? (cap !== null && latest >= cap ? 'cap' : null);
    if (ending !== null) {
      endAs(w, ending);
      return { h: w.h, effects: w.effects };
    }

    // 6. Otherwise the match goes on at `now`. Nothing is sent.
    if (h.step === 0) {
      // No step was resolved: the match starts over. The host cannot tell a countdown from a first
      // decision that was already open. With no countdown the first decision opens at once.
      h.startedAt = latest;
      h.runningSince = config.settings.countdownMs === 0 ? latest : null;
    }
    if (h.runningSince === null) {
      h.phase = 'countdown';
    } else {
      h.phase = 'running';
      openDecision(w, decision!, true);
      runBots(w);
    }
  } catch (error) {
    if (!(error instanceof RulesFault)) throw error;
    w.effects.length = 0;
    abortOnFault(w, error.fault);
    return { h: w.h, effects: w.effects };
  }
  schedule(w);
  return { h: w.h, effects: w.effects };
}

/** What one viewer may see right now. Read-only; for a connection that joins or rejoins. */
export function hostSync<G extends GameTypes>(
  h: HostState<G>, def: GameDefinition<G>, viewer: Viewer,
): SyncInfo<G> {
  const given: unknown = h;
  if (!isRecord(given) || given['v'] !== 1 || !Array.isArray(given['seats'])) throw new HostError('This match was never started: not a host state.');
  if (viewer === 'omniscient') {
    if (isLive(h)) throw new HostError("'omniscient' is for a match that has ended.");
  } else if (viewer !== 'spectator' && (!Number.isInteger(viewer) || viewer < 0 || viewer >= h.seats.length)) {
    throw new HostError(`Seat ${String(viewer)} does not exist.`);
  }
  let view: G['view'];
  try {
    view = def.view(h.state, viewer);
  } catch {
    throw new HostError('hostSync: the game could not give a view of this state.');
  }
  const slot = typeof viewer === 'number' ? h.open?.slots.find((s) => s.seat === viewer) : undefined;
  return {
    phase: h.phase,
    step: h.step,
    view,
    decision: decisionInfo(h),
    startsAt: h.phase === 'countdown' ? h.startedAt + h.config.settings.countdownMs : null,
    seats: h.seats.map(seatInfo),
    locked: lockedSeats(h),
    mine: slot?.answer?.by === 'player' ? slot.answer.action : null,
    end: h.end === null ? null : { how: h.end.how, reason: h.end.reason },
  };
}

/**
 * The game state inside a host state. For a server-side tool that neither sends nor logs it (the
 * property kit, the simulator, a replay check); a shell treats `HostState` as opaque (section 12).
 */
export function hostGameState<G extends GameTypes>(h: HostState<G>): G['state'] {
  return h.state;
}
