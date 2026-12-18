// The match room (specs/004-live-play/tasks.md T017; research R3): one per match on the process
// that holds it. While the room waits it holds the lobby (packages/platform/src/lobby.ts); from the
// start it holds the match host's state (packages/engine, 002 host contract) and is the host's shell:
// it feeds the host one input at a time and carries out the effects the host returns, in list order,
// as section 12 of the host contract asks.
//
// - One queue: every input (a command, a connection opening or closing, a timer, a bot's answer) waits
//   until the effects of the one before it have been carried out.
// - Writes before what depends on them: `persistStep`, `persistLeave` and the start (the step-0
//   snapshot) are awaited before the next effect, and `match.end` is sent only once `finish` or
//   `abort` is stored. A host state is kept only once its writes have succeeded; when a write fails,
//   the room drops it, rebuilds the match from storage with `resumeHost`, sends nothing more of the
//   failed step, and gives every connection its picture again.
// - The room never reads the game state. Everything it sends is a message the host built, or the
//   host's `hostSync` for a connection that joins or asks `sync` (a spectator's comes from the held
//   messages, spectators.ts). It adds only who the connection is and who sits where.
// - A seat's message goes to the connections of that seat and nobody else; a reply goes to the
//   connection that sent the command.
// - One connection cannot stop the room: a connection whose `send` or `close` throws is logged and
//   dropped (its seat reported down if it was the last), and the others play on. No input rejects.
//
// Everything with a side effect is injected: persistence, the clock, the timer, the deferral of bot
// runs, the seed source and the log. The WebSocket gateway (T022) owns the sockets and gives the room
// `RoomConnection`s; this file does no network I/O and reads no clock of its own.

import { hostSync, reduceHost, resumeHost, startHost } from '@chosen8/engine';
import type {
  GameDefinition,
  GameTypes,
  HostEffect,
  HostInput,
  HostMessage,
  HostResult,
  HostSettings,
  HostState,
  MatchConfig,
  Reply,
  Seat,
  SyncInfo,
} from '@chosen8/engine';
import type { AnyGameEntry } from '@chosen8/games-registry';
import { reduceLobby } from '@chosen8/platform/lobby';
import type { Lobby, LobbyClosed, LobbyInput } from '@chosen8/platform/lobby';
import type { ClientMessage, ErrorInfo, MatchEnd, ServerMessage, SocketErrorCode, You } from '@chosen8/protocol';
import { carryOutBot, type RunBotEffect } from './bots.ts';
import { PENDING_GRACE_MS, type PendingStore, type PendingSubmission } from './pending.ts';

/** How long the room waits for the pending store before it goes on without it (review of PR #51, finding 1). */
export const PENDING_WAIT_MS = 1000;
import type { MatchPersistence, StoredMatch } from './persistence.ts';
import { SpectatorFeed, type SpectatorPicture } from './spectators.ts';

type G = GameTypes;

/** Close codes of the protocol (contracts/realtime-protocol.md, section 2). */
export const CLOSE_DONE = 1000;
export const CLOSE_RESTARTING = 1012;

/** One socket of one identity, as the gateway hands it to the room. */
export interface RoomConnection {
  /** Unique among the room's connections. */
  readonly id: string;
  /** The identity the connect ticket was issued to (003's public user id). */
  readonly userId: string;
  readonly handle: string;
  send(message: ServerMessage): void;
  close(code: number): void;
}

/** What the room is given. Tests give fakes of every member. */
export interface RoomDeps {
  /** The registry entry of the lobby's game and rules version. */
  readonly entry: AnyGameEntry;
  readonly persistence: MatchPersistence;
  /**
   * Accepted, unresolved submissions kept outside the process (T038). Without it a restart loses
   * them, and the clients send them again (contracts/realtime-protocol.md, section 7).
   */
  readonly pending?: PendingStore | undefined;
  /** The server's time in epoch milliseconds. */
  now(): number;
  /** Calls `fire` at or after `at` (server time); the returned function cancels it. */
  setTimer(at: number, fire: () => void): () => void;
  /** Runs `task` on a later turn of the event loop (bots, research R19). */
  defer(task: () => void): void;
  /** A new match seed: 32 bytes from a cryptographic source, as 64 lower-case hex characters. */
  newSeed(): string;
  /** Host settings for the match; the engine's defaults when left out. */
  readonly hostSettings?: HostSettings | undefined;
  /** One JSON log line. Never given a view, an action, a seed or a snapshot. */
  log(line: string): void;
  /** Told once when the room is done: its waiting room closed, its match ended, or it failed. */
  onDone?(why: 'closed' | 'ended' | 'failed'): void;
}

/** The commands a room answers; the gateway answers `ping` and handles chat itself. */
export type RoomCommand = Exclude<ClientMessage, { t: 'ping' } | { t: 'chat.send' }>;

export type RoomStatus = 'waiting' | 'live' | 'ended' | 'closed' | 'failed';

export type JoinResult =
  | { ok: true; role: You['role'] }
  | { ok: false; code: 'SPECTATORS_OFF' | 'ROOM_CLOSED' };

type Effect = HostEffect<G>;
type LobbyCommand = Extract<RoomCommand, { t: 'lobby.seat' | 'lobby.leave' | 'lobby.bot' | 'lobby.remove' | 'lobby.settings' | 'start' }>;
type HostCommand = Extract<RoomCommand, { t: 'act' | 'resign' | 'reclaim' }>;
type Answer = { ok: true } | { ok: false; info: ErrorInfo };

/** The input being handled and what its effects owe the command behind it. */
interface Turn {
  /** The connection whose command this is; replies go to it alone. */
  origin: RoomConnection | null;
  input: HostInput | null;
  answered: boolean;
  /** Set while a match starts: the lobby and seed the start write stores, and what follows it. */
  start?: { lobby: Lobby; seed: string; at: number; stored(): void };
  /** The host state the input was fed to: the decision a kept submission answers, and its deadline. */
  before?: HostState<G>;
}

/** A write of an effect that failed. */
class WriteFailed extends Error {
  readonly effect: string;

  constructor(effect: string, cause: unknown) {
    super(`The ${effect} write failed.`, { cause });
    this.name = 'WriteFailed';
    this.effect = effect;
  }
}

const OK: Answer = { ok: true };

/** Lobbies remember this many command ids per identity (contracts/realtime-protocol.md, section 3). */
const REMEMBERED_PER_IDENTITY = 32;

/** English text for a developer, by code; a client shows its own text (section 6). */
const TEXT: Record<SocketErrorCode, string> = {
  NOT_RUNNING: 'The match is not running.',
  STALE_STEP: 'That step is over.',
  NOT_YOUR_TURN: 'Your seat is not in this decision.',
  SEAT_NOT_CONTROLLED: 'You do not control a seat that may act now.',
  ALREADY_SUBMITTED: 'Your seat has answered this decision.',
  INVALID_ACTION: 'The game cannot read that action.',
  ILLEGAL: 'The game refuses that action.',
  NOT_HOST: 'Only the host of the room does this.',
  NOT_SEATED: 'You have no seat in this room.',
  SEAT_TAKEN: 'The seat is taken.',
  SEAT_INVALID: 'The room has no such seat.',
  REMOVED: 'The host removed you from this room.',
  MATCH_STARTED: 'The match has started.',
  SEATS_EMPTY: 'Every seat needs a player or a bot.',
  ROOM_INVALID: 'The room refuses this.',
  BOT_UNKNOWN: 'The game has no such bot.',
  SPECTATORS_OFF: 'Spectating is not allowed here.',
  RATE_LIMITED: 'Too many commands.',
  BAD_MESSAGE: 'The message cannot be read.',
};

function errorInfo(code: SocketErrorCode, message: string, reason?: string, detail?: unknown): ErrorInfo {
  return {
    code,
    message,
    ...(reason === undefined ? {} : { reason }),
    ...(detail === undefined ? {} : { detail }),
  };
}

function isCommandInput(input: HostInput): input is Extract<HostInput, { cmdId: string }> {
  return input.t === 'submit' || input.t === 'resign' || input.t === 'reclaim';
}

/** The moment the last `schedule` of a result names: the match's next deadline (`matches.next_deadline_at`). */
function nextDeadline(effects: readonly Effect[]): number | null {
  let at: number | null = null;
  for (const effect of effects) if (effect.t === 'schedule') at = effect.at;
  return at;
}

function isConfigRefusal(detail: unknown): detail is { config: string } {
  return typeof detail === 'object' && detail !== null && typeof (detail as { config?: unknown }).config === 'string';
}

/** The kind of an error and, for a refusal of persistence, its code; never its message. */
function errorFields(error: unknown): Record<string, string> {
  const fields: Record<string, string> = { error: error instanceof Error ? error.name : 'unknown' };
  if (error instanceof WriteFailed) {
    fields['effect'] = error.effect;
    const cause: unknown = error.cause;
    fields['cause'] = cause instanceof Error ? cause.name : 'unknown';
    const code = (cause as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) fields['code'] = code;
  }
  return fields;
}

export class MatchRoom {
  readonly matchId: string;
  readonly #deps: RoomDeps;
  readonly #def: GameDefinition<G>;
  #lobby: Lobby;
  #h: HostState<G> | null = null;
  #status: RoomStatus = 'waiting';
  /** True when the host aborted at its start (a game fault in `setup`): there is no state to sync from. */
  #startFailed = false;
  readonly #conns = new Map<string, RoomConnection>();
  #feed: SpectatorFeed | null = null;
  /** Steps stored so far. */
  #resolved = 0;
  #cancelTimer: (() => void) | null = null;
  /** Bumped when the room rebuilds or stops: a bot answer of an older generation is dropped. */
  #generation = 0;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #answers = new Map<string, Map<string, Answer>>();
  readonly #background = new Set<Promise<void>>();
  #rebuilding = false;
  /** A connection whose seat's `conn` input is being fed by `join`; it counts as connected in a rebuild. */
  #joining: RoomConnection | null = null;
  /** Set by `dispose()`, for good: no input is taken and no timer armed after it. */
  #disposed = false;
  /** The stored end as `match.end` carried it; sent after the picture of an ended match (section 5). */
  #endMessage: MatchEnd | null = null;
  /**
   * Submissions kept in the pending store for the open decision, as `seat:cmdId`: a repeated command
   * id is answered by the host as the first time and must not replace a later revision there.
   */
  readonly #kept = new Set<string>();
  /**
   * The pending submissions wait for the first decision: a match rebuilt before its first step
   * resolved counts down again (host contract, section 11), and a `submit` fed during the countdown
   * would be refused and its refusal remembered under its command id.
   */
  #refeedOnOpen = false;

  /**
   * A room for a waiting lobby, as `createLobby` made it and persistence stored it. With `'resumed'`,
   * a room for a started lobby, which `resume` then rebuilds from storage before anything else.
   */
  constructor(deps: RoomDeps, lobby: Lobby, resumed: 'resumed' | null = null) {
    const { definition } = deps.entry;
    if (definition.id !== lobby.gameId || definition.rulesVersion !== lobby.rulesVersion) {
      throw new Error('MatchRoom: the entry is not the game and rules version of the lobby.');
    }
    if (resumed === null && lobby.status !== 'waiting') throw new Error('MatchRoom: a room is made for a waiting lobby.');
    if (resumed !== null && lobby.status !== 'started') throw new Error('MatchRoom: a room is resumed for a started match.');
    this.#deps = deps;
    this.#def = definition;
    this.#lobby = lobby;
    this.matchId = lobby.matchId;
  }

  /**
   * Rebuilds a started match from storage, by the path the room's own rebuild takes (`resumeHost`
   * over the newest snapshot, the later steps and every leave; host contract, section 11): for a
   * room that failed and was dropped, and for recovery. Only for a room made with `'resumed'`, once.
   * The lobby it was made with is the room as stored (`RoomQueries.loadLobby`); `stored` is what
   * `MatchPersistence.load` gave. The room has no connection yet: each seat is reported up when its
   * first connection joins. The room's status is `failed` afterwards when the match could not be
   * rebuilt or a write of its effects failed.
   */
  resume(stored: StoredMatch): Promise<void> {
    if (this.#lobby.status !== 'started' || this.#status !== 'waiting' || this.#h !== null) {
      return Promise.reject(new Error('MatchRoom: only a room made for a started match is resumed, once.'));
    }
    return this.#resumeFrom(stored);
  }

  get status(): RoomStatus {
    return this.#status;
  }

  /** A connection opens: it gets its first picture, unasked. A seat's first connection reports it up. */
  join(conn: RoomConnection): Promise<JoinResult> {
    return this.#enqueue<JoinResult>(async () => {
      if (this.#status === 'closed') return { ok: false, code: 'ROOM_CLOSED' };
      const seat = this.#seatOf(conn.userId);
      if (!this.#conns.has(conn.id)) {
        if (this.#status !== 'waiting' && seat === null && !this.#lobby.spectatorsAllowed) return { ok: false, code: 'SPECTATORS_OFF' };
        // Reported before the connection is added, so the new connection's picture already shows it
        // and nothing of this input reaches it before that picture. Should a write of this input
        // fail, the rebuild counts the joining connection, so its seat is reported up again.
        if (this.#status === 'live' && seat !== null && this.#connectionsOf(seat) === 0) {
          this.#joining = conn;
          try {
            await this.#feedHost({ t: 'conn', now: this.#now(), seat, up: true }, null);
          } finally {
            this.#joining = null;
          }
        }
        this.#conns.set(conn.id, conn);
      }
      this.#deliverPicture(conn);
      return { ok: true, role: this.#roleOf(seat) };
    }, { ok: false, code: 'ROOM_CLOSED' });
  }

  /** A connection closed. A seat's last connection reports it down. */
  leave(conn: RoomConnection): Promise<void> {
    return this.#enqueue(async () => {
      if (!this.#conns.delete(conn.id)) return;
      const seat = this.#seatOf(conn.userId);
      if (this.#status === 'live' && seat !== null && this.#connectionsOf(seat) === 0) {
        await this.#feedHost({ t: 'conn', now: this.#now(), seat, up: false }, null);
      }
    }, undefined);
  }

  /** A command from a joined connection, parsed by the gateway with the protocol's schemas. */
  command(conn: RoomConnection, msg: RoomCommand): Promise<void> {
    return this.#enqueue(async () => {
      if (!this.#conns.has(conn.id)) return;
      switch (msg.t) {
        case 'sync':
          this.#sendAnswer(conn, msg.id, OK);
          if (this.#conns.has(conn.id)) this.#deliverPicture(conn);
          return;
        case 'act':
        case 'resign':
        case 'reclaim':
          await this.#hostCommand(conn, msg);
          return;
        default:
          await this.#lobbyCommand(conn, msg);
      }
    }, undefined);
  }

  /** The lobby's idle check (FR-006): closes a waiting room nobody changed for 30 minutes. */
  tickLobby(): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#status !== 'waiting') return;
      const now = this.#now();
      const result = reduceLobby(this.#deps.entry, this.#lobby, { t: 'tick', now });
      if (!result.ok || result.closed === null) return;
      await this.#deps.persistence.closeRoom(result.lobby, now);
      this.#lobby = result.lobby;
      this.#closeLobby(result.closed);
    }, undefined);
  }

  /** Ends a running match without a result (the host's `cancel`): for an operator or a shutdown that cannot wait. */
  cancel(reason: string): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#status === 'live') await this.#feedHost({ t: 'cancel', now: this.#now(), reason }, null);
    }, undefined);
  }

  /**
   * The connection's whole picture again, unasked: for a player's connection whose unsent data
   * passed the limit and whose messages were dropped (FR-020; the gateway, T037). Its turn in the
   * queue makes it newer than every message sent before it.
   */
  resync(conn: RoomConnection): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#conns.has(conn.id)) this.#deliverPicture(conn);
    }, undefined);
  }

  /** Resolves once every queued input and every background write has been carried out. */
  async settled(): Promise<void> {
    for (;;) {
      const queue = this.#queue;
      await queue;
      await Promise.all([...this.#background]);
      if (queue === this.#queue && this.#background.size === 0) return;
    }
  }

  /**
   * For a manager that lets the room go: stops the timer and drops bot answers still to come, for
   * good. Every later input, a queued one included, is refused, and no timer is armed again. With a
   * close code, the connections still open are closed with it: a room let go after its match ended
   * closes them with 1000, so no socket stays open on a room that answers nothing (review of PR
   * #48, finding 1).
   */
  dispose(closeWith: number | null = null): void {
    this.#disposed = true;
    this.#generation += 1;
    this.#disarm();
    if (closeWith === null) return;
    const conns = [...this.#conns.values()];
    this.#conns.clear();
    for (const conn of conns) this.#closeConn(conn, closeWith);
  }

  // ---------------------------------------------------------------------------------------------
  // The queue
  // ---------------------------------------------------------------------------------------------

  /** Queues an input. The promise never rejects: a fault fails the room and resolves to `otherwise`. */
  #enqueue<T>(task: () => Promise<T>, otherwise: T): Promise<T> {
    if (this.#disposed) return Promise.resolve(otherwise);
    const run = this.#queue
      .then(async (): Promise<T> => {
        if (this.#status === 'failed' || this.#disposed) return otherwise;
        try {
          return await task();
        } catch (error) {
          this.#fail('room_input_failed', error);
          return otherwise;
        }
      })
      // `#fail` does not throw; this is the last guard of the queue all the same.
      .catch(() => otherwise);
    this.#queue = run;
    return run;
  }

  #now(): number {
    return this.#deps.now();
  }

  #log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}): void {
    try {
      this.#deps.log(JSON.stringify({ level, msg, matchId: this.matchId, ...fields }));
    } catch {
      // A log that cannot be written is not a reason to stop a match.
    }
  }

  /** Tells the manager the room is done; a fault of the manager's is logged, never thrown into the room. */
  #done(why: 'closed' | 'ended' | 'failed'): void {
    try {
      this.#deps.onDone?.(why);
    } catch (error) {
      this.#log('error', 'room_done_failed', { reason: why, ...errorFields(error) });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Connections
  // ---------------------------------------------------------------------------------------------

  /** Sends to one connection. A connection whose `send` throws is dropped; the others go on. */
  #deliver(conn: RoomConnection, message: ServerMessage): void {
    try {
      conn.send(message);
    } catch (error) {
      this.#drop(conn, error);
    }
  }

  /**
   * The whole picture for one connection; for a match that has ended, followed by the stored
   * `match.end`, so a connection that arrives late can show the result (contracts/realtime-protocol.md,
   * section 5; ruling on PR #45).
   */
  #deliverPicture(conn: RoomConnection): void {
    this.#deliver(conn, this.#picture(conn));
    const end = this.#endMessage;
    if (this.#status === 'ended' && end !== null && this.#conns.has(conn.id)) this.#deliver(conn, { t: 'match.end', now: this.#now(), d: end });
  }

  #closeConn(conn: RoomConnection, code: number): void {
    try {
      conn.close(code);
    } catch (error) {
      this.#log('warn', 'connection_failed', { reason: 'close', ...errorFields(error) });
    }
  }

  /**
   * A connection that cannot be sent to leaves the room, as if it had closed: it is closed with
   * 1012 so its client connects again, and its seat is reported down if it was the last connection.
   * The report is queued: it may be called while the effects of another input are carried out.
   */
  #drop(conn: RoomConnection, error: unknown): void {
    if (this.#conns.get(conn.id) !== conn) return;
    this.#conns.delete(conn.id);
    this.#log('warn', 'connection_failed', { reason: 'send', ...errorFields(error) });
    this.#closeConn(conn, CLOSE_RESTARTING);
    const seat = this.#seatOf(conn.userId);
    if (this.#status !== 'live' || seat === null) return;
    void this.#enqueue(async () => {
      if (this.#status === 'live' && this.#connectionsOf(seat) === 0) await this.#feedHost({ t: 'conn', now: this.#now(), seat, up: false }, null);
    }, undefined);
  }

  /**
   * The room cannot go on: a write failed and so did the rebuild, a write of the lobby failed, or
   * the room met a fault of its own. Every connection is closed with 1012, so clients ask `connect`
   * again and reach the room as storage has it (recovery, T047).
   */
  #fail(reason: string, error: unknown): void {
    if (this.#status === 'failed') return;
    this.#status = 'failed';
    this.#generation += 1;
    this.#disarm();
    this.#answers.clear();
    this.#log('error', 'room_failed', { reason, ...errorFields(error) });
    const conns = [...this.#conns.values()];
    this.#conns.clear();
    for (const conn of conns) this.#closeConn(conn, CLOSE_RESTARTING);
    this.#done('failed');
  }

  // ---------------------------------------------------------------------------------------------
  // Who is who
  // ---------------------------------------------------------------------------------------------

  /** The seat of an identity: from the lobby while the room waits, and as the match started after. */
  #seatOf(userId: string): Seat | null {
    const seat = this.#lobby.seats.find((s) => s.occupant?.kind === 'human' && s.occupant.userId === userId);
    return seat === undefined ? null : seat.seat;
  }

  #connectionsOf(seat: Seat): number {
    let count = 0;
    for (const conn of this.#conns.values()) if (this.#seatOf(conn.userId) === seat) count += 1;
    return count;
  }

  #roleOf(seat: Seat | null): You['role'] {
    if (seat !== null) return 'player';
    return this.#status === 'waiting' || this.#status === 'closed' ? 'visitor' : 'spectator';
  }

  #you(conn: RoomConnection): You {
    const seat = this.#seatOf(conn.userId);
    return {
      userId: conn.userId,
      handle: conn.handle,
      role: this.#roleOf(seat),
      seat,
      host: this.#lobby.hostUserId === conn.userId,
      removed: this.#lobby.removedUserIds.includes(conn.userId),
    };
  }

  /** The whole picture for one connection: `lobby.state` while the room waits, `match.sync` after. */
  #picture(conn: RoomConnection): ServerMessage {
    const lobby = this.#lobby;
    if (this.#status === 'waiting' || this.#status === 'closed' || this.#h === null || this.#feed === null) {
      return {
        t: 'lobby.state',
        now: this.#now(),
        d: {
          you: this.#you(conn),
          code: lobby.code,
          gameId: lobby.gameId,
          rulesVersion: lobby.rulesVersion,
          seatCount: lobby.seatCount,
          seats: lobby.seats.map(({ seat, occupant, team }) => ({ seat, occupant, team })),
          options: lobby.options,
          clockPreset: lobby.clockPreset,
          spectatorsAllowed: lobby.spectatorsAllowed,
          closesAt: lobby.closesAt,
        },
      };
    }
    const seat = this.#seatOf(conn.userId);
    // A player's picture is the host's for that seat; a spectator's is what has been released.
    const sync: SyncInfo<G> | SpectatorPicture = seat !== null && !this.#startFailed ? hostSync(this.#h, this.#def, seat) : this.#feed.picture();
    return {
      t: 'match.sync',
      now: this.#now(),
      d: {
        you: this.#you(conn),
        gameId: lobby.gameId,
        rulesVersion: lobby.rulesVersion,
        players: lobby.seats.map(({ seat: number, occupant, team }) => ({ seat: number, occupant: occupant!, team })),
        phase: sync.phase,
        step: sync.step,
        view: sync.view,
        decision: sync.decision,
        startsAt: sync.startsAt,
        seats: sync.seats,
        locked: sync.locked,
        mine: seat === null ? null : sync.mine,
        end: sync.end,
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Answers
  // ---------------------------------------------------------------------------------------------

  #sendAnswer(conn: RoomConnection, re: string, answer: Answer): void {
    this.#deliver(conn, answer.ok ? { t: 'ack', re, now: this.#now(), d: {} } : { t: 'err', re, now: this.#now(), d: answer.info });
  }

  /**
   * Answers a lobby command and remembers the answer for a repeat of its id, per identity (not per
   * connection). Once the match has started only the seated are remembered: a spectator's lobby
   * command is refused the same way every time, and spectators are not counted.
   */
  #answerLobby(conn: RoomConnection, re: string, answer: Answer): void {
    if (this.#status !== 'waiting' && this.#seatOf(conn.userId) === null) {
      this.#sendAnswer(conn, re, answer);
      return;
    }
    let remembered = this.#answers.get(conn.userId);
    if (remembered === undefined) {
      remembered = new Map();
      this.#answers.set(conn.userId, remembered);
    }
    remembered.set(re, answer);
    if (remembered.size > REMEMBERED_PER_IDENTITY) remembered.delete(remembered.keys().next().value!);
    this.#sendAnswer(conn, re, answer);
  }

  #refuse(conn: RoomConnection, re: string, code: SocketErrorCode): void {
    this.#sendAnswer(conn, re, { ok: false, info: errorInfo(code, TEXT[code]) });
  }

  // ---------------------------------------------------------------------------------------------
  // The lobby
  // ---------------------------------------------------------------------------------------------

  #lobbyInput(conn: RoomConnection, msg: LobbyCommand, now: number): LobbyInput {
    const by = conn.userId;
    switch (msg.t) {
      case 'lobby.seat':
        return { t: 'seat', now, by, handle: conn.handle, seat: msg.d.seat };
      case 'lobby.leave':
        return { t: 'leave', now, by };
      case 'lobby.bot':
        return { t: 'bot', now, by, seat: msg.d.seat, botId: msg.d.botId };
      case 'lobby.remove':
        return { t: 'remove', now, by, userId: msg.d.userId };
      case 'lobby.settings':
        return {
          t: 'settings',
          now,
          by,
          ...(msg.d.options === undefined ? {} : { options: msg.d.options }),
          ...(msg.d.clockPreset === undefined ? {} : { clockPreset: msg.d.clockPreset }),
          ...(msg.d.spectatorsAllowed === undefined ? {} : { spectatorsAllowed: msg.d.spectatorsAllowed }),
        };
      case 'start':
        return {
          t: 'start',
          now,
          by,
          // A seed is drawn only for a start that can be accepted: a refused start never had one.
          seed: this.#lobby.hostUserId === by && this.#lobby.status === 'waiting' ? this.#deps.newSeed() : '',
          ...(this.#deps.hostSettings === undefined ? {} : { settings: this.#deps.hostSettings }),
        };
    }
  }

  async #lobbyCommand(conn: RoomConnection, msg: LobbyCommand): Promise<void> {
    const remembered = this.#answers.get(conn.userId)?.get(msg.id);
    if (remembered !== undefined) {
      this.#sendAnswer(conn, msg.id, remembered);
      return;
    }
    const now = this.#now();
    const result = reduceLobby(this.#deps.entry, this.#lobby, this.#lobbyInput(conn, msg, now));
    if (!result.ok) {
      if (result.code === 'ROOM_INVALID' && isConfigRefusal(result.detail)) {
        // The lobby keeps its own part of the config valid: this is the server's seed or host
        // settings, a fault of the server (contracts/realtime-protocol.md, section 6).
        this.#log('error', 'room_start_refused', { code: result.detail.config });
      }
      this.#answerLobby(conn, msg.id, { ok: false, info: errorInfo(result.code, result.message, undefined, result.detail) });
      return;
    }
    if (!result.changed) {
      this.#answerLobby(conn, msg.id, OK);
      return;
    }
    if (result.config !== null) {
      await this.#begin(conn, msg.id, result.lobby, result.config, now);
      return;
    }
    if (result.closed !== null) {
      await this.#deps.persistence.closeRoom(result.lobby, now);
      this.#lobby = result.lobby;
      this.#answerLobby(conn, msg.id, OK);
      this.#closeLobby(result.closed);
      return;
    }
    await this.#deps.persistence.saveLobby(result.lobby);
    this.#lobby = result.lobby;
    this.#answerLobby(conn, msg.id, OK);
    for (const other of [...this.#conns.values()]) this.#deliver(other, this.#picture(other));
  }

  #closeLobby(reason: LobbyClosed): void {
    this.#status = 'closed';
    this.#disarm();
    this.#answers.clear();
    for (const conn of [...this.#conns.values()]) {
      this.#deliver(conn, { t: 'lobby.closed', now: this.#now(), d: { reason } });
      if (this.#conns.delete(conn.id)) this.#closeConn(conn, CLOSE_DONE);
    }
    this.#conns.clear();
    this.#done('closed');
  }

  /** The lobby accepted `start`: the host begins, and the start is stored before anything is sent. */
  async #begin(conn: RoomConnection, re: string, lobby: Lobby, config: MatchConfig, now: number): Promise<void> {
    const connected = lobby.seats
      .filter((seat) => seat.occupant?.kind === 'human' && this.#connectionsOf(seat.seat) > 0)
      .map((seat) => seat.seat);
    const started: HostResult<G> = startHost(this.#def, { config, connected, now });
    this.#lobby = lobby;
    this.#status = 'live';
    // Only the seated are remembered from now on (`#answerLobby`).
    for (const userId of [...this.#answers.keys()]) if (this.#seatOf(userId) === null) this.#answers.delete(userId);
    this.#startFailed = !started.effects.some((effect) => effect.t === 'snapshot');
    this.#feed = new SpectatorFeed(
      lobby.spectatorDelaySteps,
      this.#startFailed ? this.#emptyPicture(config) : hostSync(started.h, this.#def, 'spectator'),
    );
    let answered = false;
    const stored = (): void => {
      if (answered) return;
      answered = true;
      this.#answerLobby(conn, re, OK);
      if (!lobby.spectatorsAllowed) {
        // Visitors become spectators at the start; with spectators off they have nothing to watch.
        for (const other of [...this.#conns.values()]) {
          if (this.#seatOf(other.userId) !== null) continue;
          this.#conns.delete(other.id);
          this.#closeConn(other, CLOSE_DONE);
        }
      }
    };
    // A start the game refused at once (`setup` failed) has nothing to store before the answer.
    if (this.#startFailed) stored();
    await this.#apply(started, { origin: conn, input: null, answered: false, start: { lobby, seed: config.seed, at: now, stored } });
  }

  /** What spectators see of a match whose game failed at `setup`: the seats, and nothing else. */
  #emptyPicture(config: MatchConfig): SpectatorPicture {
    return {
      phase: 'countdown',
      step: 0,
      view: null,
      decision: null,
      startsAt: null,
      seats: config.seats.map(({ seat, occupant }) => ({ seat, controller: occupant.kind === 'bot' ? 'bot' : 'human', connected: false, left: null })),
      locked: [],
      mine: null,
      end: null,
    };
  }

  /**
   * Rebuilds a started match from storage (`MatchRoom.resume`). The open decision starts again as
   * new (host contract, section 11). A match whose stored steps end it is ended here as stored, the
   * repeated `finish` writing nothing.
   *
   * The spectator feed never starts ahead of what spectators were allowed to see: with a delay of 0
   * it starts from the live picture; with a delay `d`, from the match as it stood `d` steps back
   * (`resumeHost` over the stored steps up to there; ruling on PR #46) or, when the newest snapshot
   * is later than that, from a picture with the seats only, and what is sent from now on is held at
   * the stored step. The pending submissions are fed again last (T038, T047).
   */
  #resumeFrom(stored: StoredMatch): Promise<void> {
    return this.#enqueue(async () => {
      const run = stored.run?.reveal();
      if (run === undefined) throw new Error('Nothing is stored to resume the match from.');
      if (stored.status !== 'countdown' && stored.status !== 'running') throw new Error('Only an open match is resumed.');
      const now = this.#now();
      const resumed = resumeHost(this.#def, { snapshot: run.snapshot, steps: run.steps, leaves: run.leaves, now });
      this.#resolved = run.steps.at(-1)?.step ?? run.snapshot.step;
      this.#status = 'live';
      const delay = this.#lobby.spectatorDelaySteps;
      // The match as spectators may see it after `upTo` steps: `resumeHost` over the stored steps up to there.
      const asOf = (upTo: number): SpectatorPicture =>
        hostSync(
          resumeHost(this.#def, {
            snapshot: run.snapshot,
            steps: run.steps.filter((record) => record.step <= upTo),
            leaves: run.leaves.filter((leave) => leave.step <= upTo),
            now,
          }).h,
          this.#def,
          'spectator',
        );
      let picture: SpectatorPicture;
      const held: HostMessage<G>[] = [];
      if (delay === 0) {
        picture = hostSync(resumed.h, this.#def, 'spectator');
      } else {
        const upTo = this.#resolved - delay;
        picture = upTo >= run.snapshot.step ? asOf(upTo) : this.#emptyPicture(run.snapshot.host.config);
        // The steps spectators had not been shown yet are rebuilt from storage and held again (T047),
        // each released `delay` steps after it, as the old room would have. Their events and
        // `timedOut` are not stored, so these step messages carry none; the views carry the rounds.
        for (let k = Math.max(upTo + 1, run.snapshot.step); k <= this.#resolved; k += 1) {
          if (k === 0) continue;
          const at = asOf(k);
          held.push({ t: 'step', step: k, events: [], view: at.view, decision: at.decision, timedOut: [] });
        }
      }
      this.#feed = new SpectatorFeed(delay, picture);
      for (const msg of held) this.#feed.offer(msg, msg.t === 'step' ? msg.step : this.#resolved);
      this.#feed.advance(this.#resolved);
      this.#log('info', 'room_resumed', { step: this.#resolved });
      await this.#carryOut(resumed.effects, { origin: null, input: null, answered: false });
      // `#carryOut` may have ended the match (stored steps that finish it); a failed write throws.
      this.#h = resumed.h;
      await this.#refeed();
    }, undefined);
  }

  /**
   * The pending submissions (T038) fed again to a host rebuilt from storage, in the order they were
   * accepted (research R4; FR-022), or once the first decision opens when the match counts down
   * again (`#refeedOnOpen`). The host checks each as it would a player's: an entry for
   * another decision is refused (`STALE_STEP`) and changes nothing. Its replies go to nobody; the
   * host remembers them, so a client that sends one again gets its first answer. A store that does
   * not answer within `PENDING_WAIT_MS` is given up on, as one that fails: the clients send their
   * moves again. Afterwards the key lives until the reopened decision's deadline plus the grace
   * (review of PR #51, finding 6), so a second restart still finds the entries.
   */
  async #refeed(): Promise<void> {
    const pending = this.#deps.pending;
    if (pending === undefined || this.#status !== 'live' || this.#h === null) return;
    if (this.#h.open === null) {
      this.#refeedOnOpen = true;
      return;
    }
    const read: { entries: readonly PendingSubmission[] | null } = { entries: null };
    const reading = pending.list(this.matchId).then(
      (listed) => {
        read.entries = listed.reveal();
      },
      (error: unknown) => this.#log('warn', 'pending_read_failed', errorFields(error)),
    );
    if (!(await this.#within(reading, PENDING_WAIT_MS))) {
      this.#log('warn', 'pending_read_failed', { reason: 'slow', waitedMs: PENDING_WAIT_MS });
      return;
    }
    const entries = read.entries;
    if (entries === null || this.#status !== 'live') return;
    let fed = 0;
    for (const entry of entries) {
      if (this.#status !== 'live') break;
      // The envelope is the room's to check (host contract, section 5): a seat of a player.
      const seat = this.#lobby.seats.find((s) => s.seat === entry.seat);
      if (seat === undefined || seat.occupant?.kind !== 'human') continue;
      await this.#feedHost({ t: 'submit', now: this.#now(), seat: entry.seat, step: entry.step, cmdId: entry.cmdId, action: entry.action }, null);
      this.#kept.add(`${entry.seat}:${entry.cmdId}`);
      fed += 1;
    }
    if (entries.length === 0) return;
    this.#log('info', 'pending_refed', { count: fed, step: this.#resolved });
    const decision = this.#h === null || this.#status !== 'live' ? null : hostSync(this.#h, this.#def, 'spectator').decision;
    if (decision !== null) {
      const dueAt = Math.max(this.#now(), ...decision.clocks.map((clock) => clock.dueAt));
      this.#pendingInBackground('extend', (store) => store.extend(this.matchId, dueAt + PENDING_GRACE_MS));
    }
  }

  /**
   * Waits for `work` (which never rejects) for at most `ms` on the room's clock: true when it
   * settled in time. Work that is late goes on by itself; nothing waits for it any more.
   */
  #within(work: Promise<unknown>, ms: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let done = false;
      const cancel = this.#deps.setTimer(this.#now() + ms, () => {
        if (done) return;
        done = true;
        resolve(false);
      });
      void work.then(() => {
        if (done) return;
        done = true;
        cancel();
        resolve(true);
      });
    });
  }

  // ---------------------------------------------------------------------------------------------
  // The host
  // ---------------------------------------------------------------------------------------------

  async #hostCommand(conn: RoomConnection, msg: HostCommand): Promise<void> {
    if (this.#status === 'waiting' || this.#h === null) {
      this.#refuse(conn, msg.id, 'NOT_RUNNING');
      return;
    }
    const seat = this.#seatOf(conn.userId);
    if (seat === null) {
      this.#refuse(conn, msg.id, 'SEAT_NOT_CONTROLLED');
      return;
    }
    const now = this.#now();
    if (msg.t === 'act') {
      // The protocol's schema already holds `step` to a whole number; the host throws on anything else.
      if (!Number.isInteger(msg.d.step)) {
        this.#refuse(conn, msg.id, 'BAD_MESSAGE');
        return;
      }
      await this.#feedHost({ t: 'submit', now, seat, step: msg.d.step, cmdId: msg.id, action: msg.d.action }, conn);
      return;
    }
    await this.#feedHost({ t: msg.t, now, seat, cmdId: msg.id }, conn);
  }

  async #feedHost(input: HostInput, origin: RoomConnection | null): Promise<void> {
    const h = this.#h;
    if (h === null) return;
    // A finished match still answers a command (`NOT_RUNNING`, or a remembered reply); nothing else reaches it.
    if (this.#status !== 'live' && !isCommandInput(input)) return;
    await this.#apply(reduceHost(h, input, this.#def), { origin, input, answered: false, before: h });
  }

  /** Carries out a host result; keeps its state only once its writes have succeeded. */
  async #apply(result: HostResult<G>, turn: Turn): Promise<void> {
    try {
      await this.#carryOut(result.effects, turn);
    } catch (error) {
      // The start has nothing to rebuild from, and a rebuild is tried once.
      if (!(error instanceof WriteFailed) || this.#rebuilding || turn.start !== undefined) throw error;
      this.#log('error', 'room_write_failed', errorFields(error));
      await this.#rebuild(turn);
      return;
    }
    if (this.#status !== 'failed') this.#h = result.h;
    if (this.#refeedOnOpen && this.#status === 'live' && this.#h !== null && this.#h.open !== null) {
      this.#refeedOnOpen = false;
      await this.#refeed();
    }
  }

  async #write(effect: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      throw new WriteFailed(effect, error);
    }
  }

  /** The effect executor of the host contract, section 12: in list order, each write awaited. */
  async #carryOut(effects: readonly Effect[], turn: Turn): Promise<void> {
    const { persistence } = this.#deps;
    const deadline = nextDeadline(effects);
    for (const effect of effects) {
      // A room let go (a lost lease, a shutdown) writes nothing more and sends nothing more (T048).
      if (this.#disposed) return;
      switch (effect.t) {
        case 'persistStep':
          await this.#write('persistStep', () => persistence.persistStep(this.matchId, effect.record, deadline));
          // Let go while the step was being written (a lost lease, a stop): nothing more, not even the store's clean-up.
          if (this.#disposed) return;
          this.#resolved = effect.record.step;
          this.#kept.clear();
          this.#pendingInBackground('resolved', (pending) => pending.resolved(this.matchId, effect.record.step));
          this.#toSpectators(this.#feed!.advance(this.#resolved));
          break;
        case 'persistLeave':
          await this.#write('persistLeave', () => persistence.persistLeave(this.matchId, effect.record));
          break;
        case 'snapshot': {
          const start = turn.start;
          if (start !== undefined && effect.snapshot.step === 0) {
            const snapshot = effect.snapshot;
            await this.#write('start', () => persistence.start(start.lobby, { seed: start.seed, snapshot, at: start.at, nextDeadlineAt: deadline }));
            start.stored();
          } else {
            // A checkpoint only shortens recovery; nothing waits for it (host contract, section 10).
            this.#inBackground(persistence.snapshot(this.matchId, effect.snapshot), effect.snapshot.step);
          }
          break;
        }
        case 'reply':
          if (turn.origin !== null) await this.#keepPending(turn, effect.reply);
          this.#reply(turn, effect.reply);
          break;
        case 'send':
          this.#send(effect.to, effect.msg);
          break;
        case 'runBot':
          this.#launchBot(effect);
          break;
        case 'finish': {
          const { result } = effect;
          await this.#write('finish', () => persistence.finish(this.matchId, result));
          this.#log('info', 'match_finished', { end: result.end, step: result.step });
          this.#pendingInBackground('drop', (pending) => pending.drop(this.matchId));
          this.#end({ end: result.end, step: result.step, outcome: result.outcome, seed: result.seed }, { how: result.end, reason: result.outcome.reason });
          break;
        }
        case 'abort': {
          // The fault is stored (server-only, migration 0003) and never sent or logged in full.
          const fault = effect.fault;
          const end = { reason: effect.reason, at: effect.at, ...(fault === undefined ? {} : { fault: { fn: fault.fn, message: fault.message } }) };
          await this.#write('abort', () => persistence.abort(this.matchId, end));
          // Of a game fault only the function is logged: its text can quote hidden state.
          this.#log(effect.reason === 'game-fault' ? 'error' : 'info', 'match_aborted', {
            reason: effect.reason,
            ...(effect.fault === undefined ? {} : { fn: effect.fault.fn }),
          });
          this.#pendingInBackground('drop', (pending) => pending.drop(this.matchId));
          this.#end({ end: 'aborted', reason: effect.reason }, { how: 'aborted', reason: effect.reason });
          break;
        }
        case 'schedule':
          this.#arm(effect.at);
          break;
      }
    }
  }

  /**
   * An accepted submission to the open decision is kept in the pending store before it is
   * acknowledged (T038), after the seat's earlier revisions, also the one that completes the decision:
   * should the step's write fail, the rebuilt host gets it back. Not kept: a refused one, one whose
   * decision was not the open one, and a command id the host
   * answers from memory (it would come after a later revision). The key lives until the decision's
   * latest deadline plus 10 minutes. A store that cannot be written, or does not answer within
   * `PENDING_WAIT_MS`, is logged and the match goes on: the client sends the submission again after a
   * restart (contracts/realtime-protocol.md, section 7).
   */
  async #keepPending(turn: Turn, reply: Reply): Promise<void> {
    const pending = this.#deps.pending;
    const input = turn.input;
    if (pending === undefined || input === null || input.t !== 'submit' || !reply.ok || turn.before === undefined) return;
    const key = `${input.seat}:${input.cmdId}`;
    if (this.#kept.has(key)) return;
    const decision = hostSync(turn.before, this.#def, input.seat).decision;
    if (decision === null || decision.step !== input.step) return;
    const dueAt = Math.max(input.now, ...decision.clocks.map((clock) => clock.dueAt));
    this.#kept.add(key);
    const fields = { step: input.step, seat: input.seat };
    let write: Promise<void>;
    try {
      write = pending.put(this.matchId, { seat: input.seat, step: input.step, cmdId: input.cmdId, action: input.action, at: input.now }, dueAt + PENDING_GRACE_MS);
    } catch (error) {
      write = Promise.reject(error);
    }
    const settled = write.then(
      () => undefined,
      (error: unknown) => this.#log('warn', 'pending_write_failed', { ...fields, ...errorFields(error) }),
    );
    // A Redis that hangs must not hold the room (review of PR #51, finding 1): the `ack` goes out
    // after `PENDING_WAIT_MS` whatever, as after a failed write.
    if (!(await this.#within(settled, PENDING_WAIT_MS))) this.#log('warn', 'pending_write_failed', { ...fields, reason: 'slow', waitedMs: PENDING_WAIT_MS });
  }

  /** A write of the pending store that nothing waits for; one that fails is logged. */
  #pendingInBackground(what: string, write: (pending: PendingStore) => Promise<void>): void {
    const pending = this.#deps.pending;
    if (pending === undefined) return;
    let started: Promise<void>;
    try {
      started = write(pending);
    } catch (error) {
      started = Promise.reject(error);
    }
    const tracked: Promise<void> = started
      .then(
        () => undefined,
        (error: unknown) => this.#log('warn', 'pending_write_failed', { reason: what, ...errorFields(error) }),
      )
      .finally(() => this.#background.delete(tracked));
    this.#background.add(tracked);
  }

  #reply(turn: Turn, reply: Reply): void {
    const conn = turn.origin;
    const input = turn.input;
    if (conn === null || input === null || !isCommandInput(input)) return;
    turn.answered = true;
    this.#sendAnswer(conn, input.cmdId, reply.ok ? OK : { ok: false, info: errorInfo(reply.code, TEXT[reply.code], reply.reason, reply.detail) });
  }

  #wire(msg: HostMessage<G>): ServerMessage {
    const now = this.#now();
    switch (msg.t) {
      case 'step':
        return {
          t: 'match.step',
          now,
          d: {
            step: msg.step,
            events: msg.events,
            view: msg.view,
            decision: msg.decision,
            timedOut: msg.timedOut,
            ...(msg.startsAt === undefined ? {} : { startsAt: msg.startsAt }),
          },
        };
      case 'locked':
        return { t: 'match.locked', now, d: { step: msg.step, seats: msg.seats } };
      case 'seat':
        return { t: 'match.seat', now, d: msg.seat };
    }
  }

  /** A host message to its audience: a seat's connections, every player, and spectators through the feed. */
  #send(to: Seat | 'spectator' | 'all', msg: HostMessage<G>): void {
    if (to !== 'spectator') {
      const wire = this.#wire(msg);
      for (const conn of [...this.#conns.values()]) {
        const seat = this.#seatOf(conn.userId);
        if (seat !== null && (to === 'all' || to === seat)) this.#deliver(conn, wire);
      }
    }
    if (to === 'spectator' || to === 'all') this.#toSpectators(this.#feed!.offer(msg, this.#resolved));
  }

  #toSpectators(released: readonly HostMessage<G>[]): void {
    for (const msg of released) {
      const wire = this.#wire(msg);
      for (const conn of [...this.#conns.values()]) if (this.#seatOf(conn.userId) === null) this.#deliver(conn, wire);
    }
  }

  #launchBot(effect: RunBotEffect): void {
    const generation = this.#generation;
    const runner = { now: () => this.#now(), defer: (task: () => void) => this.#deps.defer(task), log: (line: string) => this.#deps.log(line) };
    void carryOutBot(this.#deps.entry, effect, runner, this.matchId).then((answer) => {
      if (answer === null || generation !== this.#generation) return;
      void this.#enqueue(async () => {
        if (generation !== this.#generation) return;
        await this.#feedHost({ t: 'botAction', now: answer.at, seat: effect.seat, step: effect.step, action: answer.action }, null);
      }, undefined);
    });
  }

  #arm(at: number): void {
    this.#disarm();
    if (this.#disposed || this.#status === 'failed') return;
    const generation = this.#generation;
    this.#cancelTimer = this.#deps.setTimer(at, () => {
      void this.#enqueue(async () => {
        if (generation !== this.#generation) return;
        await this.#feedHost({ t: 'tick', now: this.#now() }, null);
      }, undefined);
    });
  }

  #disarm(): void {
    const cancel = this.#cancelTimer;
    this.#cancelTimer = null;
    try {
      cancel?.();
    } catch (error) {
      // The generation check still drops a tick of a timer that could not be cancelled.
      this.#log('warn', 'timer_cancel_failed', errorFields(error));
    }
  }

  #inBackground(write: Promise<void>, step: number): void {
    const tracked: Promise<void> = write.then(
      () => undefined,
      (error: unknown) => this.#log('warn', 'snapshot_failed', { step, ...errorFields(error) }),
    ).finally(() => this.#background.delete(tracked));
    this.#background.add(tracked);
  }

  /** The end is stored: held spectator messages go out, then `match.end` to everyone. */
  #end(message: MatchEnd, end: NonNullable<SpectatorPicture['end']>): void {
    this.#status = 'ended';
    this.#endMessage = message;
    this.#disarm();
    this.#answers.clear();
    this.#toSpectators(this.#feed!.end(end));
    const now = this.#now();
    for (const conn of [...this.#conns.values()]) this.#deliver(conn, { t: 'match.end', now, d: message });
    this.#done('ended');
  }

  /**
   * A write failed (host contract, section 12, item 3): the host state of that input is dropped
   * and the match is rebuilt from storage with `resumeHost`. Nothing more of the failed step is
   * sent. Seats with a connection (and a seat whose connection is joining) are reported up again,
   * every connection gets its picture, and a command that had not been answered, or a `cancel`, is
   * fed to the rebuilt host again.
   *
   * Storage decides whether the match is over. A write can be stored with its answer lost: a match
   * stored as `aborted` (a cancel or a game fault, which `resumeHost` does not repeat) is ended
   * here as stored, and one stored as `finished` is ended by the `finish` that `resumeHost` repeats.
   * Either way the end is written once: the repeated write changes nothing.
   */
  async #rebuild(turn: Turn): Promise<void> {
    this.#rebuilding = true;
    try {
      this.#generation += 1;
      this.#disarm();
      const stored = await this.#deps.persistence.load(this.matchId);
      const run = stored?.run?.reveal();
      if (stored === null || run === undefined) throw new Error('Nothing is stored to rebuild the match from.');
      let resumed = resumeHost(this.#def, { snapshot: run.snapshot, steps: run.steps, leaves: run.leaves, now: this.#now() });
      this.#resolved = run.steps.at(-1)?.step ?? run.snapshot.step;
      this.#log('info', 'room_rebuilt', { step: this.#resolved });
      const live = resumed.h.phase === 'countdown' || resumed.h.phase === 'running';
      if (live && stored.status === 'aborted') {
        // Ended in storage: the rebuilt host is ended the same way, and nothing of it is carried out but the end.
        resumed = reduceHost(resumed.h, { t: 'cancel', now: this.#now(), reason: stored.endReason ?? 'aborted' }, this.#def);
      } else if (live && stored.status === 'finished') {
        throw new Error('The match is stored as finished, and its steps do not finish it.');
      }
      await this.#carryOut(resumed.effects, { origin: null, input: null, answered: false });
      this.#h = resumed.h;
      if (this.#status === 'live') {
        this.#feed!.rewind(this.#resolved, hostSync(resumed.h, this.#def, 'spectator'), new Set(run.leaves.map((leave) => leave.seat)));
        const online = new Set<Seat>();
        for (const conn of [...this.#conns.values(), ...(this.#joining === null ? [] : [this.#joining])]) {
          const seat = this.#seatOf(conn.userId);
          if (seat !== null) online.add(seat);
        }
        for (const seat of [...online].sort((a, b) => a - b)) await this.#feedHost({ t: 'conn', now: this.#now(), seat, up: true }, null);
        // What had been accepted for the open decision is fed again from the pending store (T038).
        this.#kept.clear();
        await this.#refeed();
      }
      for (const conn of [...this.#conns.values()]) this.#deliver(conn, this.#picture(conn));
      const pending = turn.input;
      if (pending !== null && ((isCommandInput(pending) && !turn.answered) || pending.t === 'cancel')) {
        await this.#feedHost({ ...pending, now: this.#now() }, turn.origin);
      }
    } finally {
      this.#rebuilding = false;
    }
  }
}
