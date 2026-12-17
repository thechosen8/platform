// The match socket (specs/004-live-play/tasks.md T022, T042; contracts/realtime-protocol.md sections
// 2 to 8; research R1, R14).
//
// The upgrade (`matchSocket`), at `/ws/m/{node}/{matchId}` through 001's runtime adapter:
// - `404` for another node's path; `403` for an `Origin` outside `ALLOWED_ORIGINS` (a request with
//   no `Origin`, a native client, is let through on its ticket alone); `400` when the client does not
//   offer `chosen8.match.v1`; `401` for no ticket, an unknown, used or expired one, or one for
//   another match; `404` for a match this node does not hold. The origin and the subprotocol are
//   checked before the ticket, so a refused request does not spend it.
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
// - The room's messages are sent as they come. A spectator's socket whose unsent data passes 1 MB
//   is closed with 1013 (FR-020); a player's is T037's.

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
/** A spectator's socket with more unsent data than this is closed with 1013 (FR-020). */
export const MAX_BUFFERED_BYTES = 1024 * 1024;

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

  constructor(options: SessionOptions) {
    this.#options = options;
    this.id = options.id;
    this.userId = options.holder.userId;
    this.handle = options.holder.handle;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** The socket is open: the room sends the first picture unasked. */
  open(): void {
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
    void this.#options.room.leave(this);
  }

  /** One inbound frame. */
  frame(data: string | ArrayBufferLike | Blob): void {
    if (this.#closed) return;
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
    this.#options.socket.send(JSON.stringify(message));
    const status = this.#options.room.status;
    if (!this.#seated && status !== 'waiting' && status !== 'closed' && this.#options.socket.bufferedAmount() > MAX_BUFFERED_BYTES) {
      // A spectator that cannot keep up comes back later (section 7); it misses nothing it cannot sync.
      this.#log('info', 'socket_closed', { reason: 'behind' });
      this.close(CLOSE_TRY_LATER);
    }
  }

  close(code: number): void {
    if (this.#closed) return;
    this.#closed = true;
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
      this.#options.log(JSON.stringify({ level, msg, matchId: this.#options.holder.matchId, ...fields }));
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

/** What the upgrade needs; `LiveOptions` gives it in the server. */
export type GatewayOptions = Pick<LiveOptions, 'tickets' | 'allowedOrigins' | 'sockets' | 'now'> & {
  readonly nodeId: string;
  readonly obtain: (matchId: string) => Promise<ObtainResult>;
  readonly log: (line: string) => void;
  readonly chat?: ChatHandler | undefined;
};

/** The handler of `GET /ws/m/:node/:matchId`. */
export function matchSocket(options: GatewayOptions) {
  const allowed = new Set(options.allowedOrigins);
  const now = (): number => (options.now ?? Date.now)();
  const tickets: TicketStore = options.tickets;

  const refuse = (c: Context, status: 400 | 401 | 403 | 404 | 426 | 503, reason: string, matchId: string): Response => {
    try {
      options.log(JSON.stringify({ level: 'info', msg: 'socket_refused', status, reason, matchId }));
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
          socket: {
            send: (text) => ws.send(text),
            close: (code) => ws.close(code),
            bufferedAmount: () => options.sockets.bufferedAmount(ws),
          },
        });
        session.open();
      },
      onMessage: (event) => {
        session?.frame(event.data);
      },
      onClose: () => {
        session?.ended();
      },
      onError: () => {
        // The close that follows is what counts.
      },
    };
    return options.sockets.upgradeWebSocket(c, events, { protocol: SUBPROTOCOL });
  };
}
