// The client's connection to one match (contracts/realtime-protocol.md, version 1), as a small store
// the pages read: the connection's state, who the connection is (`you`), the lobby or the match
// picture, the chat lines of its channel, and one function for each command.
//
// What it holds is only what the server sent this connection: the lobby, or the host's picture built
// for this viewer. It never works out anything about another seat.
//
// - A connection starts with `POST /api/matches/:id/connect`, which gives the socket's address and a
//   single-use ticket; the socket is opened with two subprotocols, `chosen8.match.v1` and
//   `ticket.<ticket>` (section 2). Every attempt asks for a new ticket.
// - Every command gets an id and is answered once, by an `ack` or an `err` naming it in `re`; a `ping`
//   by its `pong` (section 3). The promise a command returns settles on that answer.
// - Order is by step: a `match.step` that is neither the next step nor the held step again is not
//   applied; the client sends `sync` and takes the `match.sync` that follows (section 7).
// - When the socket drops, the client connects again after 0.5 s, doubling to 10 s, each delay varied
//   by ±50% and never longer than 10 s, and sends every unanswered command again with its id. An `act`
//   that was acknowledged is sent again, with its id, when a `match.sync` shows `mine: null` for the
//   same step: the server restarted in between (section 7; spec FR-018, FR-019).
// - `ping` goes out when the socket opens and every 20 s; each `pong` gives the clock estimate one
//   sample (clock.ts).
//
// The socket, `fetch`, the clock and the random source are handed in, so the tests drive all of it
// with fakes; in a browser the defaults are the real ones.
import { ClientMessage, ConnectResponse, QUICK_PHRASES, SUBPROTOCOL, ServerMessage, TICKET_SUBPROTOCOL_PREFIX } from '@chosen8/protocol';
import type { ChatChannel, ErrorInfo, LobbyState, MatchEnd, MatchSync, QuickPhrase, SocketErrorCode, You } from '@chosen8/protocol';
import { PING_INTERVAL_MS, createClockEstimate } from './clock.ts';
import type { ClockEstimate } from './clock.ts';

// ---------------------------------------------------------------------------------------------------
// What is handed in
// ---------------------------------------------------------------------------------------------------

/** The part of a browser's `WebSocket` the connection uses. */
export interface SocketLike {
  /** The subprotocol the server selected; empty while connecting or when it selected none. */
  readonly protocol?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface FetchResponseLike {
  readonly status: number;
  json(): Promise<unknown>;
}

export interface ConnectRequest {
  method: 'POST';
  credentials: 'include';
  headers: Record<string, string>;
}

export interface ConnectionOptions {
  matchId: string;
  /** Where `connect` is asked: this, then `/api/matches/<id>/connect`. Empty for the page's own origin. */
  apiBase?: string;
  /** A session token, for a client without the cookie (003 FR-032). It goes to `connect` only, never to the socket. */
  token?: string;
  fetch?: (url: string, init: ConnectRequest) => Promise<FetchResponseLike>;
  openSocket?: (url: string, protocols: string[]) => SocketLike;
  /** The device's clock in epoch milliseconds. */
  now?: () => number;
  /** A number in [0, 1): varies the reconnect delays. */
  random?: () => number;
  /** A new command id, 1 to 64 characters, never one given before. */
  makeId?: () => string;
}

// ---------------------------------------------------------------------------------------------------
// What the pages read
// ---------------------------------------------------------------------------------------------------

/**
 * `idle` before `start()`; `connecting` until the first socket is open; `open`; `reconnecting` after a
 * socket was lost, until the next one is open; `closed` when there is nothing more to connect to.
 */
export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

/** Why a connection is `closed`. */
export type ClosedReason =
  | 'stopped'            // the page called `stop()`
  | 'lobby-closed'       // `lobby.closed`: the room closed without a match
  | 'match-ended'        // `match.end` arrived and the server closed the socket
  | 'match-over'         // `connect` answered 409 MATCH_OVER: the page reads the replay
  | 'spectators-off'     // `connect` answered 403 SPECTATORS_OFF
  | 'not-found'          // `connect` answered 404
  | 'unauthenticated'    // `connect` answered 401: there is no session
  | 'refused';           // `connect` answered another 403 (an origin outside the list)

/** The host's picture for this viewer, with what the last step added to it. */
export interface MatchPicture extends MatchSync {
  /** The game's events of the last `match.step`, for this viewer; empty after a `match.sync`. */
  events: unknown[];
  /** Seats the last `match.step` named as timed out. */
  timedOut: number[];
}

export interface ChatLine {
  channel: ChatChannel;
  from: { seat: number | null; handle: string };
  phrase: QuickPhrase;
  at: number;
}

export interface MatchConnectionState {
  status: ConnectionStatus;
  closed: ClosedReason | null;
  /** Why the room closed, after `lobby.closed`. */
  lobbyClosed: 'empty' | 'idle' | null;
  you: You | null;
  /** The waiting room, until the match starts. */
  lobby: LobbyState | null;
  /** The match, once it has started. */
  match: MatchPicture | null;
  /** What `match.end` carried. */
  result: MatchEnd | null;
  /** The lines of this connection's channel, oldest first; at most `CHAT_LINES`. */
  chat: ChatLine[];
  /** The device's time until which the server asked this sender to slow down in chat; null otherwise. */
  slowDownUntil: number | null;
  /** Server time minus the device's time, in milliseconds (clock.ts). */
  offsetMs: number;
}

/** A code only the client gives: the command was not sent, or its connection ended before an answer. */
export type LocalCode = 'DISCONNECTED';

export type CommandResult =
  | { ok: true }
  | { ok: false; code: SocketErrorCode | LocalCode; local: boolean; error?: ErrorInfo };

export interface MatchConnection {
  /** The Svelte store contract: `run` is called now and after every change; the result unsubscribes. */
  subscribe(run: (state: MatchConnectionState) => void): () => void;
  get(): MatchConnectionState;
  /** Begins connecting. A second call changes nothing. */
  start(): void;
  /** Closes the socket for good and settles every waiting command. */
  stop(): void;
  /** The server's time now, by the clock estimate. */
  serverNow(): number;
  /** Milliseconds until a deadline on the server's clock. */
  remaining(dueAt: number): number;
  /** Asks for the whole picture again. */
  sync(): Promise<CommandResult>;
  seat(seat: number): Promise<CommandResult>;
  leave(): Promise<CommandResult>;
  /** `botId`: a key of the game's bots, or `null` to clear a bot seat. */
  bot(seat: number, botId: string | null): Promise<CommandResult>;
  remove(userId: string): Promise<CommandResult>;
  settings(change: { options?: unknown; clockPreset?: string; spectatorsAllowed?: boolean }): Promise<CommandResult>;
  startMatch(): Promise<CommandResult>;
  /** Submits this seat's action for the open decision. A connection without a seat sends nothing. */
  act(action: unknown): Promise<CommandResult>;
  resign(): Promise<CommandResult>;
  reclaim(): Promise<CommandResult>;
  /** Sends a quick phrase, by its id, to this connection's channel. */
  chat(phrase: QuickPhrase): Promise<CommandResult>;
}

// ---------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------

/** The first reconnect delay before its variation (section 7). */
export const RECONNECT_FIRST_MS = 500;
/** No reconnect delay is longer, variation included (spec FR-019). */
export const RECONNECT_MAX_MS = 10_000;
/** Chat lines kept; older ones are dropped. Nothing is stored anywhere (spec, assumptions). */
export const CHAT_LINES = 50;
/** How long the "slow down" notice stays when the server names no time. */
const SLOW_DOWN_DEFAULT_MS = 1_500;

/**
 * The delay before reconnect attempt `attempt` (0 for the first): 0.5 s doubling to 10 s, varied by
 * ±50% with `random` in [0, 1), and never longer than 10 s.
 */
export function reconnectDelay(attempt: number, random: number): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_FIRST_MS * 2 ** Math.min(Math.max(0, attempt), 16));
  const varied = base * (0.5 + Math.min(Math.max(random, 0), 1));
  return Math.round(Math.min(RECONNECT_MAX_MS, varied));
}

const INITIAL: MatchConnectionState = {
  status: 'idle',
  closed: null,
  lobbyClosed: null,
  you: null,
  lobby: null,
  match: null,
  result: null,
  chat: [],
  slowDownUntil: null,
  offsetMs: 0,
};

type Frame = ClientMessage;
/** A client message without its id: the `d` of each `t` stays tied to it. */
type Body = { [T in Frame['t']]: { t: T; d: Extract<Frame, { t: T }>['d'] } }[Frame['t']];

interface Waiting {
  frame: Frame;
  settle: (result: CommandResult) => void;
}

function defaultMakeId(): () => string {
  const bytes = new Uint8Array(6);
  const source = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  if (typeof source?.getRandomValues === 'function') source.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  const prefix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  let count = 0;
  return () => `${prefix}-${++count}`;
}

function defaultFetch(url: string, init: ConnectRequest): Promise<FetchResponseLike> {
  return (globalThis as unknown as { fetch: (url: string, init: ConnectRequest) => Promise<FetchResponseLike> }).fetch(url, init);
}

function defaultOpenSocket(url: string, protocols: string[]): SocketLike {
  const Socket = (globalThis as unknown as { WebSocket: new (url: string, protocols: string[]) => SocketLike }).WebSocket;
  return new Socket(url, protocols);
}

function retryAfterOf(error: ErrorInfo): number | null {
  const detail = error.detail;
  if (typeof detail !== 'object' || detail === null) return null;
  const value = (detail as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

// ---------------------------------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------------------------------

export function createMatchConnection(options: ConnectionOptions): MatchConnection {
  const fetchConnect = options.fetch ?? defaultFetch;
  const openSocket = options.openSocket ?? defaultOpenSocket;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? (() => Math.random());
  const makeId = options.makeId ?? defaultMakeId();
  const connectUrl = `${options.apiBase ?? ''}/api/matches/${encodeURIComponent(options.matchId)}/connect`;
  const clock: ClockEstimate = createClockEstimate();

  let state: MatchConnectionState = INITIAL;
  const subscribers = new Set<(state: MatchConnectionState) => void>();

  let socket: SocketLike | null = null;
  let socketOpen = false;
  let started = false;
  let stopped = false;
  /** Set once nothing may be connected to again: by `lobby.closed`, `match.end` or a final answer of `connect`. */
  let final: ClosedReason | null = null;
  /** Counts connection attempts, so that the answer of an abandoned one is ignored. */
  let generation = 0;
  let everOpen = false;
  /** Reconnect attempts since a connection last showed a picture. */
  let attempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setTimeout> | null = null;

  /** Commands without an answer, in the order they were given. */
  const waiting = new Map<string, Waiting>();
  /** `ping`s without a `pong`, by id. */
  const pings = new Set<string>();
  /** The id of a `sync` that has no answer yet, so that a second one is not sent beside it. */
  let syncId: string | null = null;
  /** This seat's last `act`: kept to send it again if a restarted server lost it. */
  let lastAct: { id: string; step: number; action: unknown; acked: boolean } | null = null;

  function set(change: Partial<MatchConnectionState>): void {
    state = { ...state, ...change };
    for (const run of [...subscribers]) run(state);
  }

  // --- sending ---

  function transmit(frame: Frame): void {
    if (socket !== null && socketOpen) socket.send(JSON.stringify(frame));
  }

  /** Gives a command its id, keeps it until it is answered and sends it if the socket is open. */
  function issue(body: Body): { id: string | null; done: Promise<CommandResult> } {
    const built = ClientMessage.safeParse({ id: makeId(), ...body });
    if (!built.success) return { id: null, done: Promise.resolve({ ok: false, code: 'BAD_MESSAGE', local: true }) };
    if (stopped || final !== null) return { id: null, done: Promise.resolve({ ok: false, code: 'DISCONNECTED', local: true }) };
    const frame = built.data;
    const done = new Promise<CommandResult>((settle) => {
      waiting.set(frame.id, { frame, settle });
    });
    transmit(frame);
    return { id: frame.id, done };
  }

  function command(body: Body): Promise<CommandResult> {
    return issue(body).done;
  }

  function refuse(code: SocketErrorCode): Promise<CommandResult> {
    return Promise.resolve({ ok: false, code, local: true });
  }

  function settle(id: string, result: CommandResult): void {
    const entry = waiting.get(id);
    if (entry === undefined) return;
    waiting.delete(id);
    if (syncId === id) syncId = null;
    entry.settle(result);
  }

  function askSync(): Promise<CommandResult> {
    if (syncId !== null) return Promise.resolve({ ok: true });
    const asked = issue({ t: 'sync', d: {} });
    syncId = asked.id;
    return asked.done;
  }

  function sendPing(): void {
    const frame: Frame = { id: makeId(), t: 'ping', d: { t0: now() } };
    pings.add(frame.id);
    transmit(frame);
  }

  function schedulePing(): void {
    pingTimer = setTimeout(() => {
      pingTimer = null;
      if (socket === null || !socketOpen) return;
      // The last ping has no pong after a whole interval: the socket is dead, whatever it says.
      if (pings.size > 0) {
        dropSocket();
        scheduleReconnect();
        return;
      }
      sendPing();
      schedulePing();
    }, PING_INTERVAL_MS);
  }

  // --- the socket's life ---

  function clearTimers(): void {
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    if (pingTimer !== null) clearTimeout(pingTimer);
    reconnectTimer = null;
    pingTimer = null;
  }

  /** Lets go of the current socket without waiting for it to say that it closed. */
  function dropSocket(code?: number): void {
    const old = socket;
    socket = null;
    socketOpen = false;
    if (pingTimer !== null) clearTimeout(pingTimer);
    pingTimer = null;
    pings.clear();
    // A `sync` is not sent again: the server sends the picture by itself after the next upgrade.
    if (syncId !== null) settle(syncId, { ok: false, code: 'DISCONNECTED', local: true });
    if (old === null) return;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    try {
      old.close(code);
    } catch {
      // Already closed.
    }
  }

  function finish(reason: ClosedReason): void {
    final = reason;
    generation++;
    clearTimers();
    dropSocket(1000);
    for (const id of [...waiting.keys()]) settle(id, { ok: false, code: 'DISCONNECTED', local: true });
    lastAct = null;
    set({ status: 'closed', closed: reason });
  }

  function scheduleReconnect(): void {
    if (stopped || final !== null || reconnectTimer !== null) return;
    set({ status: everOpen ? 'reconnecting' : 'connecting' });
    const delay = reconnectDelay(attempts, random());
    attempts++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  async function connect(): Promise<void> {
    if (stopped || final !== null) return;
    const mine = ++generation;
    set({ status: everOpen ? 'reconnecting' : 'connecting' });

    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;
    let answer: FetchResponseLike;
    let body: unknown = null;
    try {
      answer = await fetchConnect(connectUrl, { method: 'POST', credentials: 'include', headers });
      try {
        body = await answer.json();
      } catch {
        body = null;
      }
    } catch {
      if (mine === generation) scheduleReconnect();
      return;
    }
    if (mine !== generation || stopped || final !== null) return;

    if (answer.status !== 200) {
      const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
      if (answer.status === 401) finish('unauthenticated');
      else if (answer.status === 403) finish(code === 'SPECTATORS_OFF' ? 'spectators-off' : 'refused');
      else if (answer.status === 404) finish('not-found');
      else if (answer.status === 409) finish('match-over');
      else scheduleReconnect();   // a limit or a fault of the server: try again later
      return;
    }
    const ticket = ConnectResponse.safeParse(body);
    if (!ticket.success) {
      scheduleReconnect();
      return;
    }

    let opened: SocketLike;
    try {
      opened = openSocket(ticket.data.url, [SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket.data.ticket}`]);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = opened;
    socketOpen = false;
    opened.onopen = () => {
      if (socket !== opened) return;
      if (typeof opened.protocol === 'string' && opened.protocol !== '' && opened.protocol !== SUBPROTOCOL) {
        dropSocket();
        scheduleReconnect();
        return;
      }
      socketOpen = true;
      everOpen = true;
      set({ status: 'open' });
      // Everything without an answer goes out again, with the ids it had (section 7).
      for (const entry of waiting.values()) transmit(entry.frame);
      sendPing();
      schedulePing();
    };
    opened.onmessage = (event) => {
      if (socket === opened) receive(event.data);
    };
    opened.onclose = () => {
      if (socket !== opened) return;
      dropSocket();
      if (final !== null) return;
      if (state.result !== null) finish('match-ended');
      else if (state.lobbyClosed !== null) finish('lobby-closed');
      else scheduleReconnect();
    };
    opened.onerror = () => {
      // A browser reports nothing more here; `onclose` follows and decides.
    };
  }

  // --- receiving ---

  function receive(data: unknown): void {
    if (typeof data !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    // A frame that is not a message of version 1 (a `t` of a later version, a payload that fails its
    // schema) is ignored, as section 5 asks of a reader.
    const parsed = ServerMessage.safeParse(json);
    if (!parsed.success) return;
    const message = parsed.data;
    if (clock.sampleCount() === 0) {
      clock.hint(message.now, now());
      if (state.offsetMs !== clock.offset()) set({ offsetMs: clock.offset() });
    }

    switch (message.t) {
      case 'ack':
        acknowledged(message.re);
        return;
      case 'err':
        if (message.re !== undefined) refused(message.re, message.d);
        return;
      case 'pong':
        if (!pings.delete(message.re)) return;
        clock.addSample({ t0: message.d.t0, t1: now(), serverNow: message.now });
        set({ offsetMs: clock.offset() });
        return;
      case 'lobby.state':
        attempts = 0;
        set({ lobby: message.d, you: message.d.you, match: null });
        return;
      case 'lobby.closed':
        set({ lobbyClosed: message.d.reason });
        return;
      case 'match.sync':
        attempts = 0;
        takeSync(message.d);
        return;
      case 'match.step':
        takeStep(message.d);
        return;
      case 'match.locked': {
        const held = state.match;
        if (held === null || message.d.step < held.step) return;
        if (message.d.step > held.step) {
          void askSync();
          return;
        }
        set({ match: { ...held, locked: message.d.seats } });
        // Another connection of this seat answered (a second tab): `sync` gives this one `mine` (section 5).
        const seat = state.you?.role === 'player' ? state.you.seat : null;
        if (seat !== null && message.d.seats.includes(seat) && held.mine === null && lastAct?.step !== held.step) void askSync();
        return;
      }
      case 'match.seat': {
        const held = state.match;
        if (held === null) return;
        const seats = held.seats.some((entry) => entry.seat === message.d.seat)
          ? held.seats.map((entry) => (entry.seat === message.d.seat ? message.d : entry))
          : [...held.seats, message.d];
        set({ match: { ...held, seats } });
        return;
      }
      case 'match.end': {
        const held = state.match;
        const ended = message.d;
        lastAct = null;
        if (held === null) {
          set({ result: ended });
          return;
        }
        const reason = ended.end === 'aborted' ? ended.reason : reasonOf(ended.outcome);
        set({
          result: ended,
          match: { ...held, phase: ended.end === 'aborted' ? 'aborted' : 'finished', decision: null, startsAt: null, end: { how: ended.end, reason } },
        });
        return;
      }
      case 'chat.msg':
        set({ chat: [...state.chat, message.d].slice(-CHAT_LINES) });
        return;
    }
  }

  function reasonOf(outcome: unknown): string {
    const reason = typeof outcome === 'object' && outcome !== null ? (outcome as { reason?: unknown }).reason : undefined;
    return typeof reason === 'string' ? reason : '';
  }

  function acknowledged(id: string): void {
    if (lastAct?.id === id) {
      lastAct.acked = true;
      const held = state.match;
      // The server now holds this as the seat's submission; `sync` would say the same in `mine`.
      if (held !== null && held.step === lastAct.step) set({ match: { ...held, mine: lastAct.action } });
    }
    settle(id, { ok: true });
  }

  function refused(id: string, error: ErrorInfo): void {
    if (lastAct?.id === id) lastAct = null;
    const entry = waiting.get(id);
    if (entry?.frame.t === 'chat.send' && error.code === 'RATE_LIMITED') {
      set({ slowDownUntil: now() + (retryAfterOf(error) ?? SLOW_DOWN_DEFAULT_MS) });
    }
    settle(id, { ok: false, code: error.code, local: false, error });
  }

  function takeSync(picture: MatchSync): void {
    const held = state.match;
    const sameStep = held !== null && held.step === picture.step;
    set({
      you: picture.you,
      lobby: null,
      match: { ...picture, events: [], timedOut: sameStep ? held.timedOut : [] },
    });
    if (lastAct === null) return;
    if (lastAct.step !== picture.step) {
      lastAct = null;
      return;
    }
    // Acknowledged, and the server no longer holds it: it restarted in between. The same id again,
    // so a server that does still hold it answers as it did the first time (section 7).
    if (lastAct.acked && picture.mine === null && picture.phase === 'running' && !waiting.has(lastAct.id)) {
      const frame: Frame = { id: lastAct.id, t: 'act', d: { step: lastAct.step, action: lastAct.action } };
      waiting.set(frame.id, { frame, settle: () => undefined });
      transmit(frame);
    }
  }

  function takeStep(step: Extract<ServerMessage, { t: 'match.step' }>['d']): void {
    const held = state.match;
    // Nothing held (the match began while this connection sat in the lobby), a step skipped, or an
    // older one: ask for the whole picture and take what `match.sync` says.
    if (held === null || (step.step !== held.step && step.step !== held.step + 1)) {
      void askSync();
      return;
    }
    if (held.phase === 'finished' || held.phase === 'aborted') return;
    const advanced = step.step === held.step + 1;
    if (advanced && lastAct !== null) lastAct = null;
    set({
      lobby: null,
      match: {
        ...held,
        phase: step.startsAt !== undefined ? 'countdown' : 'running',
        step: step.step,
        view: step.view,
        decision: step.decision,
        startsAt: step.startsAt ?? null,
        events: step.events,
        timedOut: step.timedOut,
        locked: advanced ? [] : held.locked,
        mine: advanced ? null : held.mine,
      },
    });
  }

  // --- what the pages call ---

  function seatOfPlayer(): number | null {
    return state.you?.role === 'player' ? state.you.seat : null;
  }

  return {
    subscribe(run) {
      subscribers.add(run);
      run(state);
      return () => {
        subscribers.delete(run);
      };
    },
    get: () => state,
    start() {
      if (started || stopped) return;
      started = true;
      void connect();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (final === null) finish('stopped');
      else clearTimers();
    },
    serverNow: () => clock.serverTime(now()),
    remaining: (dueAt) => clock.remaining(dueAt, now()),

    sync: askSync,
    seat: (seat) => command({ t: 'lobby.seat', d: { seat } }),
    leave: () => command({ t: 'lobby.leave', d: {} }),
    bot: (seat, botId) => command({ t: 'lobby.bot', d: { seat, botId } }),
    remove: (userId) => command({ t: 'lobby.remove', d: { userId } }),
    settings: (change) => command({ t: 'lobby.settings', d: change }),
    startMatch: () => command({ t: 'start', d: {} }),

    act(action) {
      const held = state.match;
      // A spectator, a visitor and a connection with no picture hold no seat to act for: nothing is sent.
      if (seatOfPlayer() === null || held === null) return refuse('SEAT_NOT_CONTROLLED');
      if (held.phase !== 'running') return refuse('NOT_RUNNING');
      const step = held.step;
      const asked = issue({ t: 'act', d: { step, action } });
      if (asked.id !== null) lastAct = { id: asked.id, step, action, acked: false };
      return asked.done;
    },
    resign() {
      if (seatOfPlayer() === null || state.match === null) return refuse('SEAT_NOT_CONTROLLED');
      return command({ t: 'resign', d: {} });
    },
    reclaim() {
      if (seatOfPlayer() === null || state.match === null) return refuse('SEAT_NOT_CONTROLLED');
      return command({ t: 'reclaim', d: {} });
    },
    chat(phrase) {
      // Chat carries the id of a quick phrase and nothing else (section 8).
      if (!(QUICK_PHRASES as readonly string[]).includes(phrase)) return refuse('BAD_MESSAGE');
      const role = state.you?.role;
      if (role !== 'player' && role !== 'spectator') return refuse('NOT_SEATED');
      return command({ t: 'chat.send', d: { channel: role === 'player' ? 'players' : 'spectators', phrase } });
    },
  };
}
