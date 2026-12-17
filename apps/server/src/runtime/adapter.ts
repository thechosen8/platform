import type { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';

export type RuntimeName = 'bun' | 'node';

export interface ServerHandle {
  readonly port: number;
  close(): Promise<void>;
}

export interface RuntimeAdapter {
  readonly name: RuntimeName;
  /** Start listening; resolves when the port is bound. */
  serve(app: Hono, port: number, host?: string): Promise<ServerHandle>;
  /** Hono middleware that upgrades a request to a WebSocket (used by 004). */
  readonly upgradeWebSocket: UpgradeWebSocket;
}
