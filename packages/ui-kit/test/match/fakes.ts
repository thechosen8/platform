// A fake socket, a fake `connect` route and valid messages of protocol version 1, for the tests of the
// client connection. Nothing here opens a real socket or sends a request.
import { SUBPROTOCOL } from '@chosen8/protocol';
import type { ClientMessage, LobbyState, MatchSync, ServerMessage, You } from '@chosen8/protocol';
import { vi } from 'vitest';
import { createMatchConnection } from '../../src/match/socket.ts';
import type { ConnectRequest, ConnectionOptions, FetchResponseLike, MatchConnection, SocketLike } from '../../src/match/socket.ts';

export const MATCH_ID = '01JFIXTUREMATCH0000000000A';
export const SERVER_NOW = 1_800_000_000_000;

/** A ticket of the right shape: 43 base64url characters. Each one made here is different. */
export function ticket(n: number): string {
  return `fixture-ticket-${String(n).padStart(4, '0')}`.padEnd(43, 'A');
}

/** A server message as a test writes it: `now` may be left out. */
export type Pushed = ServerMessage extends infer M ? (M extends { now: number } ? Omit<M, 'now'> & { now?: number } : never) : never;

export class FakeSocket implements SocketLike {
  protocol = '';
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  /** Every frame the client sent on this socket, parsed. */
  readonly sent: ClientMessage[] = [];
  closedByClient: number | 'no code' | null = null;
  readonly url: string;
  readonly protocols: string[];

  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }

  close(code?: number): void {
    this.closedByClient = code ?? 'no code';
  }

  /** The server accepts the upgrade and selects the protocol. */
  accept(protocol: string = SUBPROTOCOL): void {
    this.protocol = protocol;
    this.onopen?.({});
  }

  /** The server sends a message. */
  push(message: Pushed): void {
    this.onmessage?.({ data: JSON.stringify({ now: SERVER_NOW, ...message }) });
  }

  /** The server sends anything at all. */
  pushRaw(data: unknown): void {
    this.onmessage?.({ data });
  }

  /** The socket closes, by the server or the network. */
  drop(code = 1006): void {
    this.onclose?.({ code });
  }

  /** The frames of one type the client sent here. */
  of<T extends ClientMessage['t']>(t: T): Extract<ClientMessage, { t: T }>[] {
    return this.sent.filter((frame): frame is Extract<ClientMessage, { t: T }> => frame.t === t);
  }

  /** Answers the client's command with `ack`. */
  ack(id: string): void {
    this.push({ t: 'ack', re: id, d: {} });
  }
}

export interface Harness {
  connection: MatchConnection;
  /** Every socket the client opened, oldest first. */
  sockets: FakeSocket[];
  /** Every `connect` request the client made. */
  requests: { url: string; init: ConnectRequest }[];
  /** What `connect` answers next; when empty, 200 with a new ticket. */
  answers: (FetchResponseLike | Error)[];
  /** The device's clock. */
  clock: { now: number };
  /** What the random source gives next; the last value is given again and again. */
  randoms: number[];
  /** The newest socket. */
  socket(): FakeSocket;
  /** Lets the `connect` request and what follows it run. */
  settle(): Promise<void>;
  /** `start()`, then the first socket accepted. */
  open(): Promise<FakeSocket>;
}

export function harness(options: Partial<ConnectionOptions> = {}): Harness {
  const sockets: FakeSocket[] = [];
  const requests: { url: string; init: ConnectRequest }[] = [];
  const answers: (FetchResponseLike | Error)[] = [];
  const clock = { now: SERVER_NOW };
  const randoms = [0.5];
  let tickets = 0;
  let ids = 0;
  const connection = createMatchConnection({
    matchId: MATCH_ID,
    fetch: (url, init) => {
      requests.push({ url, init });
      const next = answers.shift();
      if (next instanceof Error) return Promise.reject(next);
      if (next !== undefined) return Promise.resolve(next);
      const body = { url: `wss://play.example.test/ws/m/a/${MATCH_ID}`, ticket: ticket(++tickets), expiresAt: SERVER_NOW + 30_000 };
      return Promise.resolve({ status: 200, json: () => Promise.resolve(body) });
    },
    openSocket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    now: () => clock.now,
    random: () => (randoms.length > 1 ? randoms.shift()! : randoms[0]!),
    makeId: () => `c${++ids}`,
    ...options,
  });
  const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0).then(() => undefined);
  return {
    connection, sockets, requests, answers, clock, randoms, settle,
    socket: () => sockets.at(-1)!,
    async open() {
      connection.start();
      await settle();
      const socket = sockets.at(-1)!;
      socket.accept();
      return socket;
    },
  };
}

/** A refusal of `connect` in the body of 003's HTTP contract. */
export function refusal(status: number, code: string): FetchResponseLike {
  return { status, json: () => Promise.resolve({ code, message: 'fixture' }) };
}

export const HOST: You = { userId: 'user_fixture_ada', handle: 'ada', role: 'player', seat: 0, host: true, removed: false };
export const SPECTATOR: You = { userId: 'user_fixture_wren', handle: 'wren', role: 'spectator', seat: null, host: false, removed: false };

export function lobbyState(change: Partial<LobbyState> = {}): LobbyState {
  return {
    you: HOST,
    code: 'K7M2QX',
    gameId: 'refbid',
    rulesVersion: 1,
    seatCount: 3,
    seats: [
      { seat: 0, occupant: { kind: 'human', userId: 'user_fixture_ada', handle: 'ada' }, team: null },
      { seat: 1, occupant: { kind: 'bot', botId: 'heuristic', label: 'Careful bidder' }, team: null },
      { seat: 2, occupant: null, team: null },
    ],
    options: { variant: 'sealed', teams: false },
    clockPreset: 'standard',
    spectatorsAllowed: true,
    closesAt: SERVER_NOW + 30 * 60_000,
    ...change,
  };
}

/** A running match of three seats at `step`, seen from seat 0, with every seat asked. The view is a stand-in. */
export function matchSync(change: Partial<MatchSync> = {}): MatchSync {
  const step = change.step ?? 0;
  return {
    you: HOST,
    gameId: 'refbid',
    rulesVersion: 1,
    players: [
      { seat: 0, occupant: { kind: 'human', userId: 'user_fixture_ada', handle: 'ada' }, team: null },
      { seat: 1, occupant: { kind: 'bot', botId: 'heuristic', label: 'Careful bidder' }, team: null },
      { seat: 2, occupant: { kind: 'human', userId: 'user_fixture_bryn', handle: 'bryn' }, team: null },
    ],
    phase: 'running',
    step,
    view: { fixture: 'view', step },
    decision: decision(step),
    startsAt: null,
    seats: [
      { seat: 0, controller: 'human', connected: true, left: null },
      { seat: 1, controller: 'bot', connected: true, left: null },
      { seat: 2, controller: 'human', connected: true, left: null },
    ],
    locked: [],
    mine: null,
    end: null,
    ...change,
  };
}

export function decision(step: number) {
  return {
    seats: [0, 1, 2],
    resolveWhen: 'all' as const,
    revisable: true,
    step,
    openedAt: SERVER_NOW,
    clocks: [0, 1, 2].map((seat) => ({ seat, turnEndsAt: SERVER_NOW + 30_000, dueAt: SERVER_NOW + 90_000 })),
  };
}

export function matchStep(step: number, change: Partial<Extract<ServerMessage, { t: 'match.step' }>['d']> = {}) {
  return { t: 'match.step' as const, d: { step, events: [{ fixture: 'event', step }], view: { fixture: 'view', step }, decision: decision(step), timedOut: [], ...change } };
}
