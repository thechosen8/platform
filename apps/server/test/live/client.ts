// A scripted client for the live tests (specs/004-live-play/tasks.md T010): it asks `connect`, opens
// the socket with the ticket, sends commands with ids, keeps every frame it receives and waits for a
// message by type or by any test. Every frame is checked against the protocol's `ServerMessage`; a
// frame that fails is kept in `invalid`, which the tests expect to stay empty.

import { ServerMessage, SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX, type ConnectResponse } from '@chosen8/protocol';
import { expect } from 'vitest';
import type { LiveServer, Player } from './server.ts';

type Message = ServerMessage;
type Answer = Extract<Message, { t: 'ack' | 'err' | 'pong' }>;

export interface ClientOptions {
  /** How the session goes to `connect`. */
  readonly via?: 'cookie' | 'bearer';
}

let clientCounter = 0;

export class ScriptedClient {
  readonly player: Player;
  readonly name: string;
  readonly socket: WebSocket;
  readonly url: string;
  readonly ticket: string;
  /** Every message received, in order, as parsed. */
  readonly frames: Message[] = [];
  /** The text of every frame received. */
  readonly raw: string[] = [];
  /** Frames that the protocol's schema refused. */
  readonly invalid: string[] = [];
  /** Every command id sent, with how often. */
  readonly sent = new Map<string, number>();
  readonly closed: Promise<{ code: number }>;
  /** Called with each valid message as it arrives, before anything else sees it. */
  readonly listeners: Array<(message: Message) => void> = [];
  #counter = 0;
  #waiters: Array<() => void> = [];
  #closeCode: number | null = null;

  private constructor(player: Player, name: string, url: string, ticket: string, socket: WebSocket) {
    this.player = player;
    this.name = name;
    this.url = url;
    this.ticket = ticket;
    this.socket = socket;
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', (event) => {
        this.#closeCode = event.code;
        resolve({ code: event.code });
        this.#wake();
      });
    });
    socket.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : '';
      this.raw.push(text);
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        this.invalid.push(text);
        return;
      }
      const parsed = ServerMessage.safeParse(value);
      if (parsed.success) {
        for (const listener of this.listeners) listener(parsed.data);
        this.frames.push(parsed.data);
      } else {
        this.invalid.push(text);
      }
      this.#wake();
    });
  }

  /** Asks `connect` and opens the socket; resolves once it is open. */
  static async open(server: LiveServer, player: Player, matchId: string, options: ClientOptions = {}): Promise<ScriptedClient> {
    const response = await server.connect(player, matchId, options.via ?? 'cookie');
    expect(response.status, await response.clone().text()).toBe(200);
    const answer = (await response.json()) as ConnectResponse;
    return ScriptedClient.openTicket(player, answer.url, answer.ticket);
  }

  /** Opens a socket with a ticket already in hand. */
  static async openTicket(player: Player, url: string, ticket: string): Promise<ScriptedClient> {
    clientCounter += 1;
    const socket = new WebSocket(url, [SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`]);
    const client = new ScriptedClient(player, `c${clientCounter}`, url, ticket, socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the socket did not open')), 10_000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('the socket failed to open'));
      });
    });
    expect(socket.protocol).toBe(SUBPROTOCOL);
    return client;
  }

  get closeCode(): number | null {
    return this.#closeCode;
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  /** Sends a frame as given (any text). */
  sendRaw(data: string | ArrayBuffer | Uint8Array): void {
    this.socket.send(data);
  }

  /** Sends a command; returns its id. */
  send(t: string, d: unknown = {}, id?: string): string {
    this.#counter += 1;
    const commandId = id ?? `${this.name}-${this.#counter}`;
    this.sent.set(commandId, (this.sent.get(commandId) ?? 0) + 1);
    this.socket.send(JSON.stringify({ id: commandId, t, d }));
    return commandId;
  }

  /** The answers (`ack`, `err`, `pong`) received for a command id. */
  answersTo(id: string): Answer[] {
    return this.frames.filter((frame): frame is Answer => (frame.t === 'ack' || frame.t === 'err' || frame.t === 'pong') && frame.re === id);
  }

  /** Sends a command and waits for its `n`-th answer (the first unless said). */
  async request(t: string, d: unknown = {}, id?: string): Promise<Answer> {
    const commandId = this.send(t, d, id);
    const count = this.sent.get(commandId)!;
    await this.waitUntil(() => this.answersTo(commandId).length >= count, `an answer to ${t} ${commandId}`);
    return this.answersTo(commandId)[count - 1]!;
  }

  /** Waits until `test` holds of what has been received. */
  async waitUntil(test: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!test()) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`${this.name}: timed out waiting for ${what}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, 250));
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** The first message at index `from` or later that passes `test`, waiting for it. */
  async waitFor<T extends Message['t']>(
    t: T,
    test: (message: Extract<Message, { t: T }>) => boolean = () => true,
    options: { from?: number; timeoutMs?: number } = {},
  ): Promise<Extract<Message, { t: T }>> {
    const from = options.from ?? 0;
    let found: Extract<Message, { t: T }> | undefined;
    await this.waitUntil(
      () => {
        found = this.frames.slice(from).find((frame): frame is Extract<Message, { t: T }> => frame.t === t && test(frame as Extract<Message, { t: T }>));
        return found !== undefined;
      },
      `a ${t}`,
      options.timeoutMs,
    );
    return found!;
  }

  /** Every message of one type received so far. */
  all<T extends Message['t']>(t: T): Extract<Message, { t: T }>[] {
    return this.frames.filter((frame): frame is Extract<Message, { t: T }> => frame.t === t);
  }

  /** The newest picture (`lobby.state` or `match.sync`). */
  latest<T extends 'lobby.state' | 'match.sync'>(t: T): Extract<Message, { t: T }> | undefined {
    return this.all(t).at(-1);
  }

  /** The seat this connection holds, as its newest picture says. */
  seat(): number | null {
    const pictures = this.frames.filter((frame) => frame.t === 'lobby.state' || frame.t === 'match.sync');
    const newest = pictures.at(-1);
    return newest === undefined ? null : (newest as Extract<Message, { t: 'lobby.state' }>).d.you.seat;
  }

  close(code = 1000): void {
    this.socket.close(code);
  }
}

/**
 * Plays the reference game for one client until `match.end`: on every decision that includes its
 * seat, bids its lowest card. Resolves with the end. `skip` names the steps it lets pass without a bid.
 */
export async function autoplay(client: ScriptedClient, options: { skip?: (step: number) => boolean; timeoutMs?: number } = {}): Promise<Extract<ServerMessage, { t: 'match.end' }>> {
  const seat = client.seat();
  if (seat === null) throw new Error(`${client.name} holds no seat`);
  const acted = new Set<number>();
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  let seen = 0;
  for (;;) {
    const end = client.frames.find((frame): frame is Extract<ServerMessage, { t: 'match.end' }> => frame.t === 'match.end');
    if (end !== undefined) return end;
    if (client.closeCode !== null) throw new Error(`${client.name} was closed with ${client.closeCode}`);
    for (; seen < client.frames.length; seen += 1) {
      const frame = client.frames[seen]!;
      const step = frame.t === 'match.step' ? frame.d : frame.t === 'match.sync' ? frame.d : null;
      if (step === null || step.decision === null || !step.decision.seats.includes(seat)) continue;
      if (frame.t === 'match.step' && frame.d.startsAt !== undefined) continue;
      const number = step.decision.step;
      if (acted.has(number) || options.skip?.(number) === true) continue;
      const hand = (step.view as { hand: number[] | null }).hand;
      if (hand === null || hand.length === 0) continue;
      acted.add(number);
      client.send('act', { step: number, action: { bid: hand[0] } });
    }
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`${client.name}: the match did not end in time`);
    await client.waitUntil(() => client.frames.length > seen || client.closeCode !== null, 'the next message', left);
  }
}
