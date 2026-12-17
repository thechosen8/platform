/// <reference types="bun" />
import type { Hono } from 'hono';
import { upgradeWebSocket, websocket } from 'hono/bun';
import type { RuntimeAdapter, ServerHandle } from './adapter.ts';

/**
 * Bun runtime adapter. This is the only file in the repository permitted to
 * reference the `Bun` global (FR-010).
 */
export function createBunAdapter(): RuntimeAdapter {
  return {
    name: 'bun',
    upgradeWebSocket,
    async serve(app: Hono, port: number, host?: string): Promise<ServerHandle> {
      const server = Bun.serve({
        port,
        ...(host !== undefined ? { hostname: host } : {}),
        fetch: app.fetch,
        websocket,
      });

      return {
        port: server.port ?? port,
        async close(): Promise<void> {
          await server.stop(true);
        },
      };
    },
  };
}
