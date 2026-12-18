import type { Hono } from 'hono';
import type { UpgradeWebSocket, WSContext } from 'hono/ws';

export type RuntimeName = 'bun' | 'node';

export interface ServerHandle {
  readonly port: number;
  close(): Promise<void>;
}

/** What one upgrade asks of the runtime beyond Hono's events. */
export interface UpgradeOptions {
  /**
   * The subprotocol the server answers with. It is selected only when the client offered it; the
   * runtime never picks another one of the client's offers (which could echo a ticket in a header).
   */
  readonly protocol?: string;
}

/** Limits every socket of the process gets (004: the match socket). */
export interface SocketLimits {
  /** A larger inbound message closes the socket with 1009. */
  readonly maxPayloadBytes: number;
  /** permessage-deflate, when the client offers it. */
  readonly perMessageDeflate: boolean;
  /**
   * A socket that answers no protocol ping and sends nothing for this long is closed, so a client
   * that vanished without a close does not stay connected (004 T037; ruling on PR #48). Bun takes
   * whole seconds, at least 8; Node pings every half of it and ends a socket that did not answer.
   */
  readonly idleTimeoutMs?: number;
}

export interface RuntimeAdapter {
  readonly name: RuntimeName;
  /** Start listening; resolves when the port is bound. */
  serve(app: Hono, port: number, host?: string): Promise<ServerHandle>;
  /** Hono middleware that upgrades a request to a WebSocket (used by 004). */
  readonly upgradeWebSocket: UpgradeWebSocket<unknown, UpgradeOptions>;
  /** Bytes queued on a socket and not yet written to the network (backpressure, 004 FR-020). */
  bufferedAmount(ws: WSContext): number;
}
