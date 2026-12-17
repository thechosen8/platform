// A small table for scripting the host in tests: it keeps the host state and the time, feeds inputs
// with times given in milliseconds after the open decision opened (as host contract section 13 writes
// its cases), and keeps every effect. It does nothing a shell would not do, with one exception that
// `start` documents.

import type { GameDefinition, MatchConfig, Seat } from '../src/contract.ts';
import { reduceHost, startHost } from '../src/match-core.ts';
import type {
  HostEffect, HostInput, HostMessage, HostState, LeaveRecord, Reply, SeatState, Slot, Snapshot, StepRecord,
} from '../src/match-core.ts';
import { fixtureConfig, tally } from './fixture-game.ts';
import type { FixtureOver, Tally, TallyAction, TallyOptions } from './fixture-game.ts';

export const T0 = 1_800_000_000_000;

export type Effect = HostEffect<Tally>;
export type EffectOf<K extends Effect['t']> = Extract<Effect, { t: K }>;
export type Message = HostMessage<Tally>;
export type MessageOf<K extends Message['t']> = Extract<Message, { t: K }>;

export function of<K extends Effect['t']>(effects: readonly Effect[], t: K): EffectOf<K>[] {
  return effects.filter((e): e is EffectOf<K> => e.t === t);
}

/** The messages of one kind among the effects, with their audience. */
export function sent<K extends Message['t']>(effects: readonly Effect[], t: K): { to: Seat | 'spectator' | 'all'; msg: MessageOf<K> }[] {
  const out: { to: Seat | 'spectator' | 'all'; msg: MessageOf<K> }[] = [];
  for (const e of effects) if (e.t === 'send' && e.msg.t === t) out.push({ to: e.to, msg: e.msg as MessageOf<K> });
  return out;
}

export function replyTo(effects: readonly Effect[], seat: Seat): Reply | undefined {
  return of(effects, 'reply').find((e) => e.seat === seat)?.reply;
}

export function kinds(effects: readonly Effect[]): string[] {
  return effects.map((e) => (e.t === 'send' ? `send:${e.msg.t}` : e.t));
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

export interface StartOver extends FixtureOver {
  acted?: boolean;      // default true: both humans "have acted before" (section 13)
  connected?: Seat[];   // default: every human seat
  now?: number;
  def?: GameDefinition<Tally>;   // default: the fixture game; a test of a failing rules function gives a changed copy
}

export class Table {
  h: HostState<Tally>;
  now: number;
  readonly config: MatchConfig<TallyOptions>;
  readonly def: GameDefinition<Tally>;
  readonly first: Effect[];                 // what startHost returned
  readonly all: Effect[] = [];              // every effect so far, in order
  readonly steps: StepRecord<TallyAction>[] = [];
  readonly leaves: LeaveRecord[] = [];
  readonly snapshots: Snapshot<Tally>[] = [];
  private nextCmd = 1;

  /**
   * Starts the fixture match. With `acted` (the default) the humans are marked as having acted
   * before, which section 13 assumes for its cases. That mark is the one thing set by hand here: a
   * real match earns it with a first submission, which would also move the banks the cases count on.
   */
  constructor(over: StartOver = {}) {
    this.config = fixtureConfig(over);
    this.def = over.def ?? tally;
    this.now = over.now ?? T0;
    const humans = this.config.seats.filter((s) => s.occupant.kind === 'human').map((s) => s.seat);
    const started = startHost(this.def, { config: this.config, connected: over.connected ?? humans, now: this.now });
    this.h = started.h;
    if (over.acted !== false) {
      const mark = <T extends { seat: Seat; hasActed: boolean }>(s: T): T => (humans.includes(s.seat) ? { ...s, hasActed: true } : s);
      this.h = { ...this.h, seats: this.h.seats.map(mark), written: this.h.written.map(mark) };
    }
    this.first = started.effects;
    this.keep(started.effects);
  }

  private keep(effects: Effect[]): void {
    for (const e of effects) {
      this.all.push(e);
      if (e.t === 'persistStep') this.steps.push(e.record);
      if (e.t === 'persistLeave') this.leaves.push(e.record);
      if (e.t === 'snapshot') this.snapshots.push(e.snapshot);
    }
  }

  /** When the open decision opened; the cases count their times from here. */
  get opened(): number {
    if (this.h.open === null) throw new Error('no decision is open');
    return this.h.open.openedAt;
  }

  at(ms: number): number {
    return this.h.open === null ? this.h.now + ms : this.h.open.openedAt + ms;
  }

  feed(input: HostInput): Effect[] {
    deepFreeze(this.h);
    const result = reduceHost(this.h, deepFreeze(input), this.def);
    this.h = result.h;
    this.now = result.h.now;
    this.keep(result.effects);
    return result.effects;
  }

  cmd(): string {
    return `cmd-${this.nextCmd++}`;
  }

  submit(seat: Seat, ms: number, n = 2, over: { cmdId?: string; step?: number; tag?: string; action?: unknown } = {}): Effect[] {
    const action = 'action' in over ? over.action : { n, tag: over.tag ?? `s${seat}-${this.nextCmd}` };
    return this.feed({ t: 'submit', now: this.at(ms), seat, step: over.step ?? this.h.step, cmdId: over.cmdId ?? this.cmd(), action });
  }

  bot(seat: Seat, ms: number, action: unknown = { n: 1, tag: 'bot' }, step?: number): Effect[] {
    return this.feed({ t: 'botAction', now: this.at(ms), seat, step: step ?? this.h.step, action });
  }

  tick(ms: number): Effect[] {
    return this.feed({ t: 'tick', now: this.at(ms) });
  }

  conn(seat: Seat, up: boolean, ms: number): Effect[] {
    return this.feed({ t: 'conn', now: this.at(ms), seat, up });
  }

  resign(seat: Seat, ms = 0): Effect[] {
    return this.feed({ t: 'resign', now: this.at(ms), seat, cmdId: this.cmd() });
  }

  reclaim(seat: Seat, ms: number): Effect[] {
    return this.feed({ t: 'reclaim', now: this.at(ms), seat, cmdId: this.cmd() });
  }

  seat(seat: Seat): SeatState {
    return this.h.seats[seat]!;
  }

  slot(seat: Seat): Slot<TallyAction> {
    const slot = this.h.open?.slots.find((s) => s.seat === seat);
    if (slot === undefined) throw new Error(`seat ${seat} has no slot`);
    return slot;
  }

  /** Answers every open slot at `ms`: players submit, bots answer. Returns all effects of doing so. */
  finishStep(ms = 0): Effect[] {
    const step = this.h.step;
    const out: Effect[] = [];
    const time = this.at(ms);
    for (const slot of this.h.open?.slots ?? []) {
      if (this.h.step !== step || this.h.phase !== 'running') break;
      const current = this.h.open!.slots.find((s) => s.seat === slot.seat)!;
      if (current.answer !== null) continue;
      if (current.actor === 'player') {
        out.push(...this.feed({ t: 'submit', now: time, seat: slot.seat, step, cmdId: this.cmd(), action: { n: 2, tag: `s${slot.seat}-step${step}` } }));
      } else {
        out.push(...this.feed({ t: 'botAction', now: time, seat: slot.seat, step, action: { n: 1, tag: `b${slot.seat}-step${step}` } }));
      }
    }
    return out;
  }

  /** Plays whole steps until `count` steps are resolved. */
  playTo(count: number): void {
    while (this.h.step < count) {
      if (this.h.phase !== 'running') throw new Error(`the match ended at step ${this.h.step}`);
      this.finishStep(0);
    }
  }

  ledger(step: number, seat: Seat): StepRecord<TallyAction>['seats'][number] {
    return this.steps.find((s) => s.step === step)!.seats[seat]!;
  }
}

/** The fixture with seats 1 and 2 already answered, so that only seat 0 is awaited. */
export function awaitingSeat0(over: StartOver = {}): Table {
  const table = new Table(over);
  table.submit(1, 1000);
  table.bot(2, 1000);
  return table;
}
