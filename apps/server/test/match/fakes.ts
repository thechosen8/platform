// Fakes for the room's tests: persistence, connections, a clock with timers, and the deferral of bot
// runs. Every write and every message goes into one shared log, so a test can check their order.

import { DEFAULT_HOST_SETTINGS } from '@chosen8/engine';
import type { GameFault, GameTypes, HostSettings, LeaveRecord, MatchResult, Snapshot, StepRecord } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { createLobby, type Lobby } from '@chosen8/platform/lobby';
import type { ServerMessage } from '@chosen8/protocol';
import type { PendingStore, PendingSubmission } from '../../src/match/pending.ts';
import { ServerOnly, type MatchPersistence, type StoredMatch } from '../../src/match/persistence.ts';
import { MatchRoom, type RoomCommand, type RoomConnection, type RoomDeps } from '../../src/match/room.ts';

export const T0 = 1_900_000_000_000;
export const SEED = 'a11ce5eed0000000a11ce5eed0000000a11ce5eed0000000a11ce5eed0000000';

export type Event =
  | { k: 'write'; what: WriteKind; step?: number; seat?: number }
  | { k: 'send'; conn: string; msg: ServerMessage }
  | { k: 'close'; conn: string; code: number };

export type WriteKind =
  | 'createRoom'
  | 'saveLobby'
  | 'closeRoom'
  | 'start'
  | 'persistStep'
  | 'persistLeave'
  | 'snapshot'
  | 'finish'
  | 'abort'
  | 'load'
  | 'pendingPut'
  | 'pendingResolved'
  | 'pendingExtend'
  | 'pendingDrop';

interface Gate {
  promise: Promise<void>;
  open(): void;
}

function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Persistence in memory, with writes that can be held back or made to fail. */
export class FakePersistence implements MatchPersistence {
  readonly calls: { what: WriteKind; args: unknown[] }[] = [];
  lobby: Lobby | null = null;
  seed: string | null = null;
  snapshots: Snapshot<GameTypes>[] = [];
  steps: StepRecord<unknown>[] = [];
  leaves: LeaveRecord[] = [];
  results: MatchResult<GameTypes>[] = [];
  aborts: { reason: string; at: number; fault?: GameFault }[] = [];
  status: 'waiting' | 'countdown' | 'running' | 'finished' | 'aborted' | 'closed' = 'waiting';
  endReason: string | null = null;
  endedAt: number | null = null;
  readonly #gates = new Map<WriteKind, Gate[]>();
  readonly #failures = new Map<WriteKind, number>();
  readonly #losses = new Map<WriteKind, number>();
  readonly #events: Event[];

  constructor(events: Event[]) {
    this.#events = events;
  }

  /** The next write of this kind waits until the returned function is called. */
  hold(what: WriteKind): () => void {
    const g = gate();
    const list = this.#gates.get(what) ?? [];
    list.push(g);
    this.#gates.set(what, list);
    return g.open;
  }

  /** The next `times` writes of this kind fail. */
  failNext(what: WriteKind, times = 1): void {
    this.#failures.set(what, (this.#failures.get(what) ?? 0) + times);
  }

  /** The next `times` writes of this kind are stored, and then their answer is lost: the call throws. */
  loseAnswer(what: WriteKind, times = 1): void {
    this.#losses.set(what, (this.#losses.get(what) ?? 0) + times);
  }

  count(what: WriteKind): number {
    return this.calls.filter((call) => call.what === what).length;
  }

  async #enter(what: WriteKind, args: unknown[]): Promise<void> {
    this.calls.push({ what, args: clone(args) });
    const held = this.#gates.get(what)?.shift();
    if (held !== undefined) await held.promise;
    const failing = this.#failures.get(what) ?? 0;
    if (failing > 0) {
      this.#failures.set(what, failing - 1);
      throw new Error(`fake ${what} failure`);
    }
  }

  #done(what: WriteKind, extra: { step?: number; seat?: number } = {}): void {
    this.#events.push({ k: 'write', what, ...extra });
    const losing = this.#losses.get(what) ?? 0;
    if (losing > 0) {
      this.#losses.set(what, losing - 1);
      throw new Error(`fake ${what} answer lost`);
    }
  }

  async createRoom(lobby: Lobby) {
    await this.#enter('createRoom', [lobby]);
    this.lobby = clone(lobby);
    this.#done('createRoom');
    return { ok: true as const };
  }

  async saveLobby(lobby: Lobby) {
    await this.#enter('saveLobby', [lobby]);
    this.lobby = clone(lobby);
    this.#done('saveLobby');
  }

  async closeRoom(lobby: Lobby, at: number) {
    await this.#enter('closeRoom', [lobby, at]);
    this.lobby = clone(lobby);
    this.status = 'closed';
    this.#done('closeRoom');
    return { written: true };
  }

  async start(lobby: Lobby, start: { seed: string; snapshot: Snapshot<GameTypes>; at: number; nextDeadlineAt: number | null }) {
    await this.#enter('start', [lobby, { ...start, snapshot: '[snapshot]' }]);
    this.lobby = clone(lobby);
    this.seed = start.seed;
    this.snapshots.push(clone(start.snapshot));
    this.status = 'countdown';
    this.#done('start', { step: 0 });
  }

  async persistStep(matchId: string, record: StepRecord<unknown>, nextDeadlineAt: number | null) {
    await this.#enter('persistStep', [matchId, record, nextDeadlineAt]);
    const last = this.steps.at(-1)?.step ?? 0;
    // As the real one: a step must follow the last stored one, of a match that is still open.
    if (record.step !== last + 1 || this.status === 'finished' || this.status === 'aborted') {
      throw Object.assign(new Error(`fake: step ${record.step} after ${last}`), { code: 'STEP_OUT_OF_ORDER' });
    }
    this.steps.push(clone(record));
    this.status = 'running';
    this.#done('persistStep', { step: record.step });
  }

  async persistLeave(matchId: string, record: LeaveRecord) {
    await this.#enter('persistLeave', [matchId, record]);
    if (this.leaves.some((leave) => leave.seat === record.seat)) return { written: false };
    this.leaves.push(clone(record));
    this.#done('persistLeave', { seat: record.seat });
    return { written: true };
  }

  async snapshot(matchId: string, snapshot: Snapshot<GameTypes>) {
    await this.#enter('snapshot', [matchId, snapshot.step]);
    this.snapshots.push(clone(snapshot));
    this.#done('snapshot', { step: snapshot.step });
  }

  async finish(matchId: string, result: MatchResult<GameTypes>) {
    await this.#enter('finish', [matchId, result]);
    if (this.status === 'finished' || this.status === 'aborted') return { written: false };
    this.results.push(clone(result));
    this.status = 'finished';
    this.endReason = result.end;
    this.endedAt = result.at;
    this.#done('finish', { step: result.step });
    return { written: true };
  }

  async abort(matchId: string, end: { reason: string; at: number; fault?: GameFault }) {
    await this.#enter('abort', [matchId, end]);
    if (this.status === 'finished' || this.status === 'aborted') return { written: false };
    this.aborts.push(clone(end));
    this.status = 'aborted';
    this.endReason = end.reason;
    this.endedAt = end.at;
    this.#done('abort');
    return { written: true };
  }

  async load(matchId: string): Promise<StoredMatch | null> {
    await this.#enter('load', [matchId]);
    const lobby = this.lobby;
    if (lobby === null) return null;
    const newest = [...this.snapshots].sort((a, b) => b.step - a.step)[0];
    return {
      matchId,
      gameId: lobby.gameId,
      rulesVersion: lobby.rulesVersion,
      status: this.status === 'closed' ? 'aborted' : this.status,
      spectatorDelaySteps: lobby.spectatorDelaySteps,
      clockPreset: lobby.clockPreset,
      step: this.steps.at(-1)?.step ?? 0,
      endReason: this.endReason,
      endedAt: this.endedAt,
      run: newest === undefined ? null : new ServerOnly(clone({
        snapshot: newest,
        steps: this.steps.filter((record) => record.step > newest.step),
        leaves: this.leaves,
      })),
    };
  }
}

/** The pending store in memory (T038): every entry in the order accepted, with the expiry of the last write. */
export class FakePendingStore implements PendingStore {
  /** Every kept entry, in the order accepted (every revision of a seat, like the real store). */
  readonly entries: PendingSubmission[] = [];
  expiresAt: number | null = null;
  readonly calls: { what: 'put' | 'extend' | 'resolved' | 'list' | 'drop'; args: unknown[] }[] = [];
  /** When set, every call fails. */
  failing = false;
  /** When set, every call is taken and never answered (a Redis that hangs). */
  hanging = false;
  readonly #events: Event[];
  #gate: Promise<void> | null = null;

  constructor(events: Event[]) {
    this.#events = events;
  }

  /** The newest entry of a seat. */
  of(seat: number): PendingSubmission | undefined {
    return this.entries.filter((entry) => entry.seat === seat).at(-1);
  }

  /** Puts wait, from now, until the returned function is called. */
  hold(): () => void {
    let open!: () => void;
    this.#gate = new Promise<void>((resolve) => (open = resolve));
    return () => {
      this.#gate = null;
      open();
    };
  }

  async #enter(what: 'put' | 'extend' | 'resolved' | 'list' | 'drop', args: unknown[]): Promise<void> {
    this.calls.push({ what, args: clone(args) });
    if (this.failing) throw new Error(`fake pending ${what} failure`);
    if (this.hanging) await new Promise<never>(() => {});
  }

  async put(_matchId: string, submission: PendingSubmission, expiresAt: number): Promise<void> {
    const gate = this.#gate;
    await this.#enter('put', [submission, expiresAt]);
    if (gate !== null) await gate;
    this.entries.push(clone(submission));
    this.expiresAt = expiresAt;
    this.#events.push({ k: 'write', what: 'pendingPut', step: submission.step, seat: submission.seat });
  }

  async extend(_matchId: string, expiresAt: number): Promise<void> {
    await this.#enter('extend', [expiresAt]);
    if (this.entries.length > 0) this.expiresAt = expiresAt;
    this.#events.push({ k: 'write', what: 'pendingExtend' });
  }

  async resolved(_matchId: string, resolved: number): Promise<void> {
    await this.#enter('resolved', [resolved]);
    const kept = this.entries.filter((entry) => entry.step >= resolved);
    this.entries.splice(0, this.entries.length, ...kept);
    this.#events.push({ k: 'write', what: 'pendingResolved', step: resolved });
  }

  async list(): Promise<ServerOnly<PendingSubmission[]>> {
    await this.#enter('list', []);
    return new ServerOnly(this.entries.map((entry) => clone(entry)));
  }

  async drop(): Promise<void> {
    await this.#enter('drop', []);
    this.entries.splice(0);
    this.#events.push({ k: 'write', what: 'pendingDrop' });
  }
}

/** A connection that keeps what it was sent. */
export class FakeConnection implements RoomConnection {
  readonly inbox: ServerMessage[] = [];
  closed: number | null = null;
  /** When set, `send` throws, as a socket that broke may. */
  failSend = false;
  /** When set, `close` throws. */
  failClose = false;
  readonly #events: Event[];
  readonly id: string;
  readonly userId: string;
  readonly handle: string;

  constructor(events: Event[], id: string, userId: string, handle: string) {
    this.#events = events;
    this.id = id;
    this.userId = userId;
    this.handle = handle;
  }

  send(message: ServerMessage): void {
    if (this.closed !== null) throw new Error(`send on closed connection ${this.id}`);
    if (this.failSend) throw new Error(`fake send failure on ${this.id}`);
    // What a socket would carry: the JSON text, read back.
    const wire = JSON.parse(JSON.stringify(message)) as ServerMessage;
    this.inbox.push(wire);
    this.#events.push({ k: 'send', conn: this.id, msg: wire });
  }

  close(code: number): void {
    if (this.failClose) throw new Error(`fake close failure on ${this.id}`);
    this.closed = code;
    this.#events.push({ k: 'close', conn: this.id, code });
  }

  of<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }>[] {
    return this.inbox.filter((msg): msg is Extract<ServerMessage, { t: T }> => msg.t === t);
  }

  last<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }> | undefined {
    return this.of(t).at(-1);
  }

  answerTo(re: string): ServerMessage[] {
    return this.inbox.filter((msg) => (msg.t === 'ack' || msg.t === 'err') && msg.re === re);
  }
}

export interface HarnessOptions {
  seatCount?: number;
  entry?: AnyGameEntry;
  settings?: Partial<HostSettings>;
  spectatorDelaySteps?: number;
  spectatorsAllowed?: boolean;
  variant?: 'sealed' | 'sequential';
  newSeed?: () => string;
  /** Leaves `hostSettings` out of the room's deps, so the engine's defaults apply (a 5 s countdown). */
  engineDefaults?: boolean;
  /** Gives the room a pending store (T038). */
  pending?: boolean;
}

/** A room over the fakes, with u0 as its host on seat 0. */
export function harness(options: HarnessOptions = {}) {
  const events: Event[] = [];
  const persistence = new FakePersistence(events);
  const pending = options.pending === true ? new FakePendingStore(events) : undefined;
  const lines: string[] = [];
  let now = T0;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; fire: () => void }>();
  let timersSet = 0;
  let maxActiveTimers = 0;
  const deferred: (() => void)[] = [];
  const entry = options.entry ?? (refbidV1 as AnyGameEntry);
  const made = createLobby(entry, {
    matchId: '01FIXTUREROOMTEST000000001',
    code: 'RWTEST',
    host: { userId: 'u0', handle: 'player-zero' },
    options: { variant: options.variant ?? 'sealed', teams: false },
    seatCount: options.seatCount ?? 3,
    clockPreset: 'standard',
    ...(options.spectatorsAllowed === undefined ? {} : { spectatorsAllowed: options.spectatorsAllowed }),
    now,
  });
  if (!made.ok) throw new Error('fixture lobby refused');
  const lobby: Lobby = { ...made.lobby, spectatorDelaySteps: options.spectatorDelaySteps ?? 0 };
  persistence.lobby = clone(lobby);
  const deps: RoomDeps = {
    entry,
    persistence,
    ...(pending === undefined ? {} : { pending }),
    now: () => now,
    setTimer: (at, fire) => {
      const id = (nextTimer += 1);
      timers.set(id, { at, fire });
      timersSet += 1;
      maxActiveTimers = Math.max(maxActiveTimers, timers.size);
      return () => {
        timers.delete(id);
      };
    },
    defer: (task) => {
      deferred.push(task);
    },
    newSeed: options.newSeed ?? (() => SEED),
    ...(options.engineDefaults === true ? {} : { hostSettings: { ...DEFAULT_HOST_SETTINGS, countdownMs: 0, ...options.settings } }),
    log: (line) => {
      lines.push(line);
    },
  };
  const room = new MatchRoom(deps, lobby);
  let commandId = 0;

  const h = {
    room,
    persistence,
    pending,
    events,
    lines,
    deps,
    timers,
    get now() {
      return now;
    },
    get timersSet() {
      return timersSet;
    },
    get maxActiveTimers() {
      return maxActiveTimers;
    },
    get deferredCount() {
      return deferred.length;
    },
    conn(id: string, userId: string, handle = `handle-${userId}`): FakeConnection {
      return new FakeConnection(events, id, userId, handle);
    },
    async join(conn: FakeConnection) {
      const result = await room.join(conn);
      return result;
    },
    /** Sends a command; returns its id. Does not wait for it. */
    send(conn: FakeConnection, t: RoomCommand['t'], d: unknown = {}, id?: string): { id: string; done: Promise<void> } {
      const cmdId = id ?? `c${(commandId += 1)}`;
      const done = room.command(conn, { id: cmdId, t, d } as RoomCommand);
      return { id: cmdId, done };
    },
    async command(conn: FakeConnection, t: RoomCommand['t'], d: unknown = {}, id?: string): Promise<string> {
      const sent = h.send(conn, t, d, id);
      await sent.done;
      return sent.id;
    },
    /** Runs every deferred bot and every input it queues, until nothing is left. */
    async flush() {
      for (let round = 0; round < 100; round += 1) {
        while (deferred.length > 0) deferred.shift()!();
        await new Promise((resolve) => setImmediate(resolve));
        await room.settled();
        if (deferred.length === 0) return;
      }
      throw new Error('flush did not settle');
    },
    /** Moves the clock and fires the timers that are due. */
    async advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now && timers.has(id)) {
          timers.delete(id);
          timer.fire();
        }
      }
      await h.flush();
    },
    setNow(value: number) {
      now = value;
    },
  };
  return h;
}

export type Harness = ReturnType<typeof harness>;

/** u0 (host, seat 0) and u1 (seat 1) joined, a heuristic bot on seat 2, each with one connection. */
export async function seatedRoom(options: HarnessOptions & { bot?: string } = {}) {
  const h = harness(options);
  const a = h.conn('a', 'u0', 'player-zero');
  const b = h.conn('b', 'u1', 'player-one');
  await h.join(a);
  await h.join(b);
  await h.command(b, 'lobby.seat', { seat: 1 });
  await h.command(a, 'lobby.bot', { seat: 2, botId: options.bot ?? 'heuristic' });
  return { h, a, b };
}

/** The lowest card in a seat's newest view. */
export function lowestCard(conn: FakeConnection): number {
  const pictures = conn.inbox.filter((msg) => msg.t === 'match.step' || msg.t === 'match.sync');
  const view = (pictures.at(-1)!.d as { view: { hand: number[] } }).view;
  return Math.min(...view.hand);
}

/** The step of the decision a connection was last told is open, or null. */
export function openStep(conn: FakeConnection): number | null {
  const pictures = conn.inbox.filter((msg) => msg.t === 'match.step' || msg.t === 'match.sync');
  const d = pictures.at(-1)?.d as { step: number; decision: unknown } | undefined;
  return d === undefined || d.decision === null ? null : d.step;
}
