// The match socket (specs/004-live-play/tasks.md T022, T042; contracts/realtime-protocol.md sections
// 2 to 8; research R1, R14).
//
// The upgrade (`matchSocket`), at `/ws/m/{node}/{matchId}` through 001's runtime adapter:
// - `404` for another node's path; `403` for an `Origin` outside `ALLOWED_ORIGINS` (a request with
//   no `Origin`, a native client, is let through on its ticket alone); `400` when the client does not
//   offer `chosen8.match.v1`; `401` for no ticket, an unknown, used or expired one, or one for
//   another match; `404` for a match this node does not hold. The origin and the subprotocol are
//   checked before the ticket, so a refused request does not spend it. `429` when the ticket's
//   identity already holds 5 sockets to the match (review of PR #48, finding 3).
// - Authentication is the ticket and only the ticket: no cookie and no bearer token is read here.
//   The ticket is never logged, and the answer names `chosen8.match.v1`, never the ticket.
//
// Each socket (`GatewaySession`) only reads frames and forwards them:
// - Text frames of JSON only. A frame over 16 KB closes the socket with 1009 (the runtime enforces
//   it too). A binary frame, text that is not JSON, or JSON without a usable `id` gets `err
//   BAD_MESSAGE` without `re`; the third such frame within a minute closes the socket with 1008.
// - Every frame with a usable `id` is a command and gets exactly one answer with `re`. At most 20
//   commands a second per socket; beyond that `err RATE_LIMITED` with `detail.retryAfterMs`. A
//   command that fails the protocol's schemas gets `err BAD_MESSAGE`.
// - `ping` is answered here with `pong` and its `t0`. `chat.send` before the start is answered
//   `NOT_RUNNING` (ruling on PR #45); the chat itself is T059. Every other command goes to the room,
//   which runs the lobby and the match host and answers it (ruling on PR #46).
// - The room's messages are sent as they come. Once a match has started, a socket whose unsent data
//   passes 1 MB has fallen behind (FR-020; T037): a spectator's is closed with 1013 (it comes back
//   later); a player's gets nothing more of the match (its answers still go out) until its unsent
//   data is down to 16 KB, and then one `match.sync` in place of everything it missed. Other sockets
//   are not affected.
// - Liveness (T037; section 7): a socket that has sent no frame for 40 s is closed with 1008 (the
//   client sends `ping` every 20 s), and the room hears that the connection left, so a client that
//   vanished does not keep its seat connected. Below that, each runtime closes a socket that answers
//   no protocol ping for 60 s (the adapter's idle timeout).
// - A socket lives no longer than the session its ticket was issued to (review of PR #48, finding
//   2). When 003's routes end sessions of an account (sign-out, signing other devices out, a
//   password change or reset, a guest's upgrade) they tell `OpenSockets`, which reads that
//   account's sessions with a socket again in one query and closes those of the sessions that are
//   gone with 1008. A command that comes after the session's end, as it stood at `connect`, has the session
//   read again first: still there, it goes on; gone or expired, the socket is closed with 1008.
//   Sessions ended on another node reach this one through Redis (match/session-bus.ts, T048);
//   after the bus was away, every socket's session is read again (`recheckSessions`).

import { MAX_FRAME_BYTES, readClientFrame, SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX } from '@chosen8/protocol';
import type { ClientMessage, ErrorInfo, ServerMessage, SocketErrorCode } from '@chosen8/protocol';
import type { Context } from 'hono';
import type { WSContext, WSEvents } from 'hono/ws';
import type { LiveOptions } from '../live.ts';
import type { ObtainResult } from '../match/manager.ts';
import type { JoinResult, RoomCommand, RoomConnection, RoomStatus } from '../match/room.ts';
import type { TicketHolder, TicketStore } from '../match/tickets.ts';

/** Close codes (section 2). */
export const CLOSE_DONE = 1000;
export const CLOSE_POLICY = 1008;
export const CLOSE_TOO_LARGE = 1009;
export const CLOSE_RESTARTING = 1012;
export const CLOSE_TRY_LATER = 1013;

/** Commands per second per socket (section 7). */
export const COMMANDS_PER_SECOND = 20;
/** Frames without a command to answer that a socket may send within a minute; one more closes it. */
export const BAD_FRAMES_PER_MINUTE = 2;
/** A socket with more unsent data than this has fallen behind (FR-020). */
export const MAX_BUFFERED_BYTES = 1024 * 1024;
/** A player's socket that fell behind is given its picture again once its unsent data is down to this. */
export const DRAINED_BYTES = 16 * 1024;
/** How often a socket that fell behind is looked at. */
const DRAIN_POLL_MS = 100;
/** A socket silent this long is closed (section 7). */
export const LIVENESS_MS = 40_000;
/** Sockets one identity may hold open to one match; one more upgrade is refused with 429. */
export const MAX_SOCKETS_PER_MATCH = 5;
/** An upgrade that has not opened within this no longer holds its place. */
const OPENING_MS = 10_000;
/** The most frames a socket may send while its session is being read again; one more closes it. */
const MAX_HELD_FRAMES = 64;
/** The longest match id a log line carries (the route's own limit). */
const LOGGED_MATCH_ID_MAX = 64;

/** When a session stops signing anyone in, in epoch milliseconds, or null when it is gone. */
export type SessionLookup = (sessionId: string) => Promise<number | null>;
/** The same for several sessions in one read: the ones that still exist, by id. */
export type SessionsLookup = (sessionIds: readonly string[]) => Promise<Map<string, number>>;

/** What a session needs of its socket. The adapter's `WSContext` gives it; tests give a fake. */
export interface SocketLike {
  send(text: string): void;
  close(code: number): void;
  /** Bytes queued and not yet written to the network. */
  bufferedAmount(): number;
}

/** What a session needs of its room (room.ts `MatchRoom`). */
export interface SessionRoom {
  readonly status: RoomStatus;
  join(conn: RoomConnection): Promise<JoinResult>;
  leave(conn: RoomConnection): Promise<void>;
  command(conn: RoomConnection, msg: RoomCommand): Promise<void>;
  /** Sends the connection its whole picture again, after everything queued before (FR-020). */
  resync(conn: RoomConnection): Promise<void>;
}

/** The chat of a match (T059). Until it is built, chat after the start is refused here. */
export type ChatHandler = (session: GatewaySession, msg: Extract<ClientMessage, { t: 'chat.send' }>) => void;

export interface SessionOptions {
  readonly id: string;
  readonly holder: TicketHolder;
  readonly room: SessionRoom;
  readonly socket: SocketLike;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly chat?: ChatHandler | undefined;
  /** Reads the session again once its end has passed; without it, the socket closes then. */
  readonly sessionLookup?: SessionLookup | undefined;
  /** A socket silent this long is closed; `LIVENESS_MS` unless a test server gives another. */
  readonly livenessMs?: number | undefined;
}

const TEXT: Partial<Record<SocketErrorCode, string>> = {
  BAD_MESSAGE: 'The message cannot be read.',
  RATE_LIMITED: 'Too many commands.',
  NOT_RUNNING: 'The match is not running.',
};

function byteLength(data: string | ArrayBufferLike | Blob): number {
  if (typeof data === 'string') return Buffer.byteLength(data, 'utf8');
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data.size;
  return (data as ArrayBufferLike).byteLength;
}

/**
 * One socket of one identity in one room: the room's `RoomConnection`. It parses every inbound frame
 * with the protocol's schemas and forwards the commands; it never answers a room's command itself.
 */
export class GatewaySession implements RoomConnection {
  readonly id: string;
  readonly userId: string;
  readonly handle: string;
  readonly #options: SessionOptions;
  /** Times of the last commands, oldest first, at most `COMMANDS_PER_SECOND`. */
  readonly #commands: number[] = [];
  /** Times of the frames answered without `re`, within the last minute. */
  readonly #badFrames: number[] = [];
  /** Whether the connection holds a seat, as its last picture said. */
  #seated = false;
  #closed = false;
  /** When the session ends, as last read; a command after it has the session read again. */
  #sessionEndsAt: number;
  /** Frames that came while the session was being read again, in order; null when it is not. */
  #held: Array<string | ArrayBufferLike | Blob> | null = null;
  /** When the client last sent a frame. */
  #lastFrameAt: number;
  #liveness: ReturnType<typeof setTimeout> | null = null;
  /**
   * A player's socket that fell behind: `draining` while its unsent data goes down, `resyncing`
   * once the room has been asked for its picture. Match messages are dropped in both.
   */
  #lag: 'none' | 'draining' | 'resyncing' = 'none';
  #drain: ReturnType<typeof setInterval> | null = null;

  constructor(options: SessionOptions) {
    this.#options = options;
    this.id = options.id;
    this.userId = options.holder.userId;
    this.handle = options.holder.handle;
    this.#sessionEndsAt = options.holder.sessionEndsAt;
    this.#lastFrameAt = options.now();
  }

  /** The session the socket's ticket was issued to. */
  get sessionId(): string {
    return this.#options.holder.sessionId;
  }

  /** The session was read again and still stands until `endsAt`. */
  sessionStands(endsAt: number): void {
    this.#sessionEndsAt = endsAt;
  }

  /** The session the socket was opened with has ended: the socket goes with it. */
  sessionEnded(): void {
    if (this.#closed) return;
    this.#log('info', 'socket_closed', { reason: 'session_ended' });
    this.close(CLOSE_POLICY);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** The socket is open: the room sends the first picture unasked. */
  open(): void {
    this.#armLiveness(this.#options.livenessMs ?? LIVENESS_MS);
    void this.#options.room.join(this).then((joined) => {
      if (joined.ok) return;
      // With spectators off a connection without a seat is turned away; its next `connect` says why.
      // A room that failed asks its clients to come back; one that closed has nothing more to say.
      this.close(joined.code === 'ROOM_CLOSED' && this.#options.room.status === 'failed' ? CLOSE_RESTARTING : CLOSE_DONE);
    });
  }

  /** The socket closed, from either side. */
  ended(): void {
    if (!this.#closed) this.#closed = true;
    this.#stopTimers();
    void this.#options.room.leave(this);
  }

  /** One inbound frame. */
  frame(data: string | ArrayBufferLike | Blob): void {
    if (this.#closed) return;
    this.#lastFrameAt = this.#options.now();
    if (this.#held !== null) {
      if (this.#held.length >= MAX_HELD_FRAMES) {
        this.#log('info', 'socket_closed', { reason: 'held_frames' });
        this.close(CLOSE_POLICY);
        return;
      }
      this.#held.push(data);
      return;
    }
    if (this.#options.now() >= this.#sessionEndsAt) {
      this.#held = [data];
      void this.#readSessionAgain();
      return;
    }
    this.#read(data);
  }

  /** The session's end has passed as last read: it is read again before the held frames go on. */
  async #readSessionAgain(): Promise<void> {
    const lookup = this.#options.sessionLookup;
    let endsAt: number | null = null;
    let failed = false;
    if (lookup !== undefined) {
      try {
        endsAt = await lookup(this.sessionId);
      } catch {
        failed = true;
      }
    }
    if (this.#closed) return;
    if (failed) {
      // Nothing is let through on a session that cannot be read; the client comes back later.
      this.#log('warn', 'socket_closed', { reason: 'session_unreadable' });
      this.close(CLOSE_TRY_LATER);
      return;
    }
    if (endsAt === null || endsAt <= this.#options.now()) {
      this.sessionEnded();
      return;
    }
    this.#sessionEndsAt = endsAt;
    const held = this.#held ?? [];
    this.#held = null;
    for (const data of held) {
      if (this.#closed) return;
      this.#read(data);
    }
  }

  #read(data: string | ArrayBufferLike | Blob): void {
    if (byteLength(data) > MAX_FRAME_BYTES) {
      this.#log('info', 'socket_closed', { reason: 'too_large' });
      this.close(CLOSE_TOO_LARGE);
      return;
    }
    if (typeof data !== 'string') {
      this.#badFrame();
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      this.#badFrame();
      return;
    }
    const read = readClientFrame(value);
    const id = read.ok ? read.message.id : read.id;
    if (id === undefined) {
      this.#badFrame();
      return;
    }
    const now = this.#options.now();
    const wait = this.#takeCommand(now);
    if (wait > 0) {
      this.#err(id, 'RATE_LIMITED', { retryAfterMs: wait });
      return;
    }
    if (!read.ok) {
      this.#err(id, 'BAD_MESSAGE');
      return;
    }
    this.#dispatch(read.message);
  }

  // RoomConnection

  send(message: ServerMessage): void {
    if (this.#closed) return;
    if (message.t === 'lobby.state' || message.t === 'match.sync') this.#seated = message.d.you.seat !== null;
    if (this.#lag !== 'none') {
      // Behind: answers still go out (every command gets its one answer); the match does not,
      // until the picture the room was asked for, which takes the place of what was dropped.
      const answer = message.t === 'ack' || message.t === 'err' || message.t === 'pong';
      const picture = this.#lag === 'resyncing' && message.t === 'match.sync';
      if (!answer && !picture) return;
      if (picture) {
        this.#lag = 'none';
        this.#log('info', 'socket_resynced');
      }
    }
    this.#options.socket.send(JSON.stringify(message));
    const status = this.#options.room.status;
    if (status === 'waiting' || status === 'closed' || this.#lag !== 'none') return;
    if (this.#options.socket.bufferedAmount() <= MAX_BUFFERED_BYTES) return;
    if (!this.#seated) {
      // A spectator that cannot keep up comes back later (section 7); it misses nothing it cannot sync.
      this.#log('info', 'socket_closed', { reason: 'behind' });
      this.close(CLOSE_TRY_LATER);
      return;
    }
    // A player is not closed: what is queued goes out, the rest is replaced by one picture (FR-020).
    this.#lag = 'draining';
    this.#log('info', 'socket_behind');
    this.#drain = setInterval(() => this.#checkDrained(), DRAIN_POLL_MS);
    this.#drain.unref?.();
  }

  /** A player's socket that fell behind: once its unsent data is down, the room sends its picture. */
  #checkDrained(): void {
    if (this.#closed || this.#lag !== 'draining') {
      this.#stopDrain();
      return;
    }
    if (this.#options.socket.bufferedAmount() > DRAINED_BYTES) return;
    this.#stopDrain();
    this.#lag = 'resyncing';
    void this.#options.room.resync(this);
  }

  #stopDrain(): void {
    if (this.#drain !== null) clearInterval(this.#drain);
    this.#drain = null;
  }

  /** Closes the socket once it has been silent for `ms`. */
  #armLiveness(ms: number): void {
    const check = (): void => {
      this.#liveness = null;
      if (this.#closed) return;
      const silent = this.#options.now() - this.#lastFrameAt;
      if (silent >= ms) {
        this.#log('info', 'socket_closed', { reason: 'silent' });
        this.close(CLOSE_POLICY);
        return;
      }
      this.#liveness = setTimeout(check, ms - silent);
      this.#liveness.unref?.();
    };
    this.#liveness = setTimeout(check, ms);
    this.#liveness.unref?.();
  }

  #stopTimers(): void {
    if (this.#liveness !== null) clearTimeout(this.#liveness);
    this.#liveness = null;
    this.#stopDrain();
  }

  close(code: number): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopTimers();
    try {
      this.#options.socket.close(code);
    } finally {
      // The room forgets a connection it closed itself; one closed here leaves it now.
      void this.#options.room.leave(this);
    }
  }

  // ---------------------------------------------------------------------------------------------

  #log(level: 'info' | 'warn', msg: string, fields: Record<string, unknown> = {}): void {
    try {
      this.#options.log(JSON.stringify({ level, msg, matchId: this.#options.holder.matchId.slice(0, LOGGED_MATCH_ID_MAX), ...fields }));
    } catch {
      // A log that cannot be written closes nothing.
    }
  }

  #write(message: ServerMessage): void {
    if (this.#closed) return;
    this.#options.socket.send(JSON.stringify(message));
  }

  #err(re: string | undefined, code: SocketErrorCode, detail?: unknown): void {
    const info: ErrorInfo = { code, message: TEXT[code] ?? 'Refused.', ...(detail === undefined ? {} : { detail }) };
    this.#write(re === undefined ? { t: 'err', now: this.#options.now(), d: info } : { t: 'err', re, now: this.#options.now(), d: info });
  }

  /** A frame with no command to answer: `BAD_MESSAGE` without `re`; the third within a minute closes the socket. */
  #badFrame(): void {
    const now = this.#options.now();
    while (this.#badFrames.length > 0 && this.#badFrames[0]! <= now - 60_000) this.#badFrames.shift();
    this.#badFrames.push(now);
    this.#err(undefined, 'BAD_MESSAGE');
    if (this.#badFrames.length > BAD_FRAMES_PER_MINUTE) {
      this.#log('info', 'socket_closed', { reason: 'bad_frames' });
      this.close(CLOSE_POLICY);
    }
  }

  /** Counts a command; answers how long to wait (0: go ahead). */
  #takeCommand(now: number): number {
    const window = this.#commands;
    while (window.length > 0 && window[0]! <= now - 1000) window.shift();
    if (window.length >= COMMANDS_PER_SECOND) return Math.max(1, window[0]! + 1000 - now);
    window.push(now);
    return 0;
  }

  #dispatch(message: ClientMessage): void {
    switch (message.t) {
      case 'ping':
        this.#write({ t: 'pong', re: message.id, now: this.#options.now(), d: { t0: message.d.t0 } });
        return;
      case 'chat.send': {
        const status = this.#options.room.status;
        if (status !== 'live' || this.#options.chat === undefined) {
          // Before the start there is no chat in version 1 (section 8); after the end there is none either.
          if (status !== 'live') this.#err(message.id, 'NOT_RUNNING');
          else this.#err(message.id, 'BAD_MESSAGE');
          return;
        }
        this.#options.chat(this, message);
        return;
      }
      default:
        void this.#options.room.command(this, message);
    }
  }
}

// -------------------------------------------------------------------------------------------------
// The upgrade
// -------------------------------------------------------------------------------------------------

/** The subprotocols a request offers, in its order. */
function offeredProtocols(header: string | undefined): string[] {
  return (header ?? '').split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

let sessionCounter = 0;

/** One upgrade's place among an identity's sockets to a match, from the ticket until the close. */
interface Slot {
  readonly userId: string;
  readonly matchId: string;
  readonly sessionId: string;
  session: GatewaySession | null;
  /** The session ended before the socket opened. */
  ended: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * The match sockets of this process, by identity and session: at most `MAX_SOCKETS_PER_MATCH` per
 * identity per match, and closed when their session ends (review of PR #48, findings 2 and 3).
 */
export class OpenSockets {
  readonly #slots = new Set<Slot>();
  readonly #lookup: SessionLookup;
  readonly #lookupMany: SessionsLookup;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #emptied: Array<() => void> = [];
  /** Set by `closeAll`: a socket that opens afterwards is closed with this at once. */
  #closing: number | null = null;

  constructor(options: {
    readonly lookup: SessionLookup;
    readonly lookupMany: SessionsLookup;
    readonly now?: (() => number) | undefined;
    readonly log: (line: string) => void;
  }) {
    this.#lookup = options.lookup;
    this.#lookupMany = options.lookupMany;
    this.#now = options.now ?? Date.now;
    this.#log = options.log;
  }

  get lookup(): SessionLookup {
    return this.#lookup;
  }

  /** Sockets of the identity to the match, open or opening. */
  count(userId: string, matchId: string): number {
    let n = 0;
    for (const slot of this.#slots) if (slot.userId === userId && slot.matchId === matchId) n += 1;
    return n;
  }

  /** A place for the holder's upgrade, or null when the identity holds as many as it may. */
  reserve(holder: TicketHolder): Slot | null {
    if (this.count(holder.userId, holder.matchId) >= MAX_SOCKETS_PER_MATCH) return null;
    const slot: Slot = { userId: holder.userId, matchId: holder.matchId, sessionId: holder.sessionId, session: null, ended: false, timer: null };
    // An upgrade the runtime refused never opens; its place is given back.
    slot.timer = setTimeout(() => {
      if (slot.session === null) this.#slots.delete(slot);
    }, OPENING_MS);
    slot.timer.unref?.();
    this.#slots.add(slot);
    return slot;
  }

  /** The socket opened. One whose session ended meanwhile is closed at once. */
  opened(slot: Slot, session: GatewaySession): void {
    if (slot.timer !== null) clearTimeout(slot.timer);
    slot.timer = null;
    slot.session = session;
    this.#slots.add(slot);
    if (slot.ended) session.sessionEnded();
    else if (this.#closing !== null) session.close(this.#closing);
  }

  /** The socket closed. */
  release(slot: Slot): void {
    if (slot.timer !== null) clearTimeout(slot.timer);
    slot.timer = null;
    this.#slots.delete(slot);
    if (this.#slots.size === 0) for (const wake of this.#emptied.splice(0)) wake();
  }

  /** Sockets open or opening. */
  get size(): number {
    return this.#slots.size;
  }

  /**
   * A graceful shutdown (T046): every socket is closed with `code` (1012: the server is restarting),
   * one still opening as soon as it opens. Resolves when every socket has closed, or after
   * `waitMs`, so the close frames go out before the process stops.
   */
  async closeAll(code: number, waitMs: number): Promise<void> {
    this.#closing = code;
    for (const slot of this.#slots) slot.session?.close(code);
    if (this.#slots.size === 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs);
      this.#emptied.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Sessions of the account ended. Its sessions with a socket here are read again, all in one
   * read, and the sockets of those that are gone or expired are closed with 1008. When they cannot
   * be read, the sockets are left to their own check at their next command.
   */
  async sessionsEnded(userId: string): Promise<void> {
    await this.#recheck((slot) => slot.userId === userId);
  }

  /**
   * Reads the session of every socket again, in one query, and closes those whose session has
   * ended: after the session bus was away, when an ended-session message may have been lost
   * (session-bus.ts; review of PR #51, finding 5).
   */
  async recheckSessions(): Promise<void> {
    await this.#recheck(() => true);
  }

  async #recheck(which: (slot: Slot) => boolean): Promise<void> {
    const bySession = new Map<string, Slot[]>();
    for (const slot of this.#slots) {
      if (!which(slot)) continue;
      const list = bySession.get(slot.sessionId) ?? [];
      list.push(slot);
      bySession.set(slot.sessionId, list);
    }
    if (bySession.size === 0) return;
    let ends: Map<string, number>;
    try {
      ends = await this.#lookupMany([...bySession.keys()]);
    } catch {
      try {
        this.#log(JSON.stringify({ level: 'warn', msg: 'session_unreadable' }));
      } catch {
        // Nothing more to do: the sockets check again at their next command.
      }
      return;
    }
    const now = this.#now();
    for (const [sessionId, slots] of bySession) {
      const endsAt = ends.get(sessionId);
      for (const slot of slots) {
        if (endsAt === undefined || endsAt <= now) {
          slot.ended = true;
          slot.session?.sessionEnded();
        } else {
          slot.session?.sessionStands(endsAt);
        }
      }
    }
  }
}

/** What the upgrade needs; `LiveOptions` gives it in the server. */
export type GatewayOptions = Pick<LiveOptions, 'tickets' | 'allowedOrigins' | 'sockets' | 'now'> & {
  readonly nodeId: string;
  /** This process's match sockets: the per-match cap and the sessions' ends. */
  readonly open: OpenSockets;
  readonly obtain: (matchId: string) => Promise<ObtainResult>;
  readonly log: (line: string) => void;
  readonly chat?: ChatHandler | undefined;
  /** A socket silent this long is closed; `LIVENESS_MS` unless a test server gives another. */
  readonly livenessMs?: number | undefined;
};

/** The handler of `GET /ws/m/:node/:matchId`. */
export function matchSocket(options: GatewayOptions) {
  const allowed = new Set(options.allowedOrigins);
  const now = (): number => (options.now ?? Date.now)();
  const tickets: TicketStore = options.tickets;

  const refuse = (c: Context, status: 400 | 401 | 403 | 404 | 426 | 429 | 503, reason: string, matchId: string): Response => {
    try {
      // The match id is the path's, as long as a client made it; the log keeps its start only.
      options.log(JSON.stringify({ level: 'info', msg: 'socket_refused', status, reason, matchId: matchId.slice(0, LOGGED_MATCH_ID_MAX) }));
    } catch {
      // A log that cannot be written refuses nothing more.
    }
    return c.body(null, status);
  };

  return async (c: Context): Promise<Response> => {
    const matchId = c.req.param('matchId') ?? '';
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return refuse(c, 426, 'not_websocket', matchId);
    if (c.req.param('node') !== options.nodeId) return refuse(c, 404, 'node', matchId);
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowed.has(origin)) return refuse(c, 403, 'origin', matchId);
    const offered = offeredProtocols(c.req.header('sec-websocket-protocol'));
    if (!offered.includes(SUBPROTOCOL)) return refuse(c, 400, 'subprotocol', matchId);
    const offeredTickets = offered.filter((entry) => entry.startsWith(TICKET_SUBPROTOCOL_PREFIX));
    if (offeredTickets.length !== 1) return refuse(c, 401, 'ticket', matchId);
    let holder: TicketHolder | null;
    try {
      holder = await tickets.redeem(offeredTickets[0]!.slice(TICKET_SUBPROTOCOL_PREFIX.length), matchId);
    } catch {
      return refuse(c, 503, 'tickets_unavailable', matchId);
    }
    if (holder === null) return refuse(c, 401, 'ticket', matchId);
    const obtained = await options.obtain(matchId);
    if (!obtained.ok) return refuse(c, obtained.reason === 'unavailable' ? 503 : 404, 'room', matchId);
    const room = obtained.room;
    const who = holder;
    // The place is taken before the upgrade and after every await, so upgrades at once count too.
    const slot = options.open.reserve(who);
    if (slot === null) {
      c.header('Retry-After', '1');
      return refuse(c, 429, 'sockets', matchId);
    }

    let session: GatewaySession | null = null;
    const events: WSEvents = {
      onOpen: (_event, ws: WSContext) => {
        sessionCounter += 1;
        session = new GatewaySession({
          id: `s${sessionCounter}`,
          holder: who,
          room,
          now,
          log: options.log,
          chat: options.chat,
          sessionLookup: options.open.lookup,
          livenessMs: options.livenessMs,
          socket: {
            send: (text) => ws.send(text),
            close: (code) => ws.close(code),
            bufferedAmount: () => options.sockets.bufferedAmount(ws),
          },
        });
        options.open.opened(slot, session);
        if (!session.closed) session.open();
      },
      onMessage: (event) => {
        session?.frame(event.data);
      },
      onClose: () => {
        options.open.release(slot);
        session?.ended();
      },
      onError: () => {
        // The close that follows is what counts.
      },
    };
    let response: Response;
    try {
      response = await options.sockets.upgradeWebSocket(c, events, { protocol: SUBPROTOCOL });
    } catch (error) {
      options.open.release(slot);
      throw error;
    }
    return response;
  };
}
