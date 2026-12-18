// A scripted player that comes back by itself (T045): when its socket closes without being asked to,
// it asks `connect` again until the server answers (every 150 ms while the server is away), opens a
// new socket, and, as contracts/realtime-protocol.md section 7 asks of a client, sends again with
// the same ids every command that had no answer, and an acknowledged `act` whose step the new
// `match.sync` shows with `mine: null` (the server restarted in between and lost it). A test can
// turn the sending again off to see what the server kept by itself.

import type { ServerMessage } from '@chosen8/protocol';
import { ScriptedClient } from './client.ts';
import type { LiveServer, Player } from './server.ts';

type Sync = Extract<ServerMessage, { t: 'match.sync' }>;

interface Sent {
  readonly id: string;
  readonly t: string;
  readonly d: unknown;
  answer: 'ack' | 'err' | null;
}

export interface ReconnectingOptions {
  /** Send again what had no answer, and an acknowledged `act` the server lost. On unless false. */
  readonly resend?: boolean;
}

/** How a reconnect asks `connect`, and where it opens the socket (another node's port, as a proxy would). */
export interface Route {
  connect(player: Player, matchId: string): Promise<Response>;
  socketUrl(url: string): string;
}

export class ReconnectingPlayer {
  readonly player: Player;
  readonly matchId: string;
  /** Every socket it has had, the newest last. */
  readonly clients: ScriptedClient[] = [];
  /** Ids sent again after a reconnect, in order. */
  readonly resent: string[] = [];
  /** How the next reconnect goes; through the test server unless a test changes it. */
  route: Route;
  readonly #resend: boolean;
  readonly #sent = new Map<string, Sent>();
  #stopped = false;
  #counter = 0;

  private constructor(server: LiveServer, player: Player, matchId: string, options: ReconnectingOptions) {
    this.player = player;
    this.matchId = matchId;
    this.#resend = options.resend ?? true;
    this.route = { connect: (who, id) => server.connect(who, id), socketUrl: (url) => url };
  }

  static async open(server: LiveServer, player: Player, matchId: string, options: ReconnectingOptions = {}): Promise<ReconnectingPlayer> {
    const reconnecting = new ReconnectingPlayer(server, player, matchId, options);
    reconnecting.#watch(await ScriptedClient.open(server, player, matchId));
    return reconnecting;
  }

  /** Wraps a socket already open, so that it comes back by itself from now on. */
  static adopt(server: LiveServer, client: ScriptedClient, matchId: string, options: ReconnectingOptions = {}): ReconnectingPlayer {
    const reconnecting = new ReconnectingPlayer(server, client.player, matchId, options);
    reconnecting.#watch(client);
    return reconnecting;
  }

  get current(): ScriptedClient {
    return this.clients.at(-1)!;
  }

  /** Sends a command on the current socket and keeps it until it is answered. */
  send(t: string, d: unknown = {}, id?: string): string {
    this.#counter += 1;
    const commandId = id ?? `${this.player.userId.slice(0, 8)}-r${this.#counter}`;
    this.#sent.set(commandId, { id: commandId, t, d, answer: null });
    this.current.send(t, d, commandId);
    return commandId;
  }

  /** Sends a command and waits for its answer, on whichever socket it comes. */
  async request(t: string, d: unknown = {}, id?: string): Promise<'ack' | 'err'> {
    const commandId = this.send(t, d, id);
    await this.waitUntil(() => this.#sent.get(commandId)!.answer !== null, `an answer to ${commandId}`);
    return this.#sent.get(commandId)!.answer!;
  }

  /** Every answer to a command id over every socket. */
  answersTo(id: string): Extract<ServerMessage, { t: 'ack' | 'err' }>[] {
    return this.clients.flatMap((client) => client.answersTo(id).filter((answer): answer is Extract<ServerMessage, { t: 'ack' | 'err' }> => answer.t !== 'pong'));
  }

  /** Waits until the player has had `n` sockets and the newest one has its picture. */
  async waitForSocket(n: number, timeoutMs = 30_000): Promise<ScriptedClient> {
    await this.waitUntil(() => this.clients.length >= n, `socket ${n}`, timeoutMs);
    const client = this.clients[n - 1]!;
    await client.waitUntil(() => client.frames.some((frame) => frame.t === 'match.sync' || frame.t === 'lobby.state'), 'its picture', timeoutMs);
    return client;
  }

  async waitUntil(test: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!test()) {
      if (Date.now() > deadline) throw new Error(`${this.player.handle}: timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Stops coming back; the socket stays as it is. */
  stopComingBack(): void {
    this.#stopped = true;
  }

  /** Stops coming back and closes the socket. */
  async close(): Promise<void> {
    this.#stopped = true;
    const client = this.current;
    if (client.closeCode === null) client.close();
    await client.closed;
  }

  #watch(client: ScriptedClient): void {
    this.clients.push(client);
    let resentFor: number | null = null;
    client.listeners.push((message) => {
      if ((message.t === 'ack' || message.t === 'err') && message.re !== undefined) {
        const sent = this.#sent.get(message.re);
        if (sent !== undefined && sent.answer === null) sent.answer = message.t;
      }
      if (message.t === 'match.sync') {
        if (this.clients.length > 1 && resentFor === null) {
          resentFor = message.d.step;
          this.#afterReconnect(client, message);
        }
      }
    });
    void client.closed.then(() => {
      if (!this.#stopped) void this.#reconnect();
    });
  }

  #afterReconnect(client: ScriptedClient, sync: Sync): void {
    if (!this.#resend) return;
    for (const sent of this.#sent.values()) {
      const lost = sent.answer === 'ack' && sent.t === 'act' && sync.d.phase === 'running' && sync.d.mine === null && (sent.d as { step: number }).step === sync.d.step;
      if (sent.answer === null || lost) {
        this.resent.push(sent.id);
        if (lost) sent.answer = null;
        client.send(sent.t, sent.d, sent.id);
      }
    }
  }

  async #reconnect(): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (!this.#stopped && Date.now() < deadline) {
      try {
        const response = await this.route.connect(this.player, this.matchId);
        if (response.status === 200) {
          const answer = (await response.json()) as { url: string; ticket: string };
          if (this.#stopped) return;
          this.#watch(await ScriptedClient.openTicket(this.player, this.route.socketUrl(answer.url), answer.ticket));
          return;
        }
        await response.body?.cancel();
      } catch {
        // The server is away: try again.
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}
