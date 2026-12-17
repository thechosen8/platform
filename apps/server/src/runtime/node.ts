import type { AddressInfo } from 'node:net';
import { serve as serveNode } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import type { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';
import type { RuntimeAdapter, ServerHandle } from './adapter.ts';

/**
 * Node.js runtime adapter using `@hono/node-server` and `@hono/node-ws`.
 */
export function createNodeAdapter(): RuntimeAdapter {
  let boundApp: Hono | undefined;

  const appProxy = {
    request(...args: Parameters<Hono['request']>) {
      if (!boundApp) {
        throw new Error('Node RuntimeAdapter.serve(app, port) must be called before handling WebSocket upgrades.');
      }
      return boundApp.request(...args);
    },
  } as Hono;

  const { upgradeWebSocket, injectWebSocket, wss } = createNodeWebSocket({ app: appProxy });

  return {
    name: 'node',
    upgradeWebSocket: upgradeWebSocket as unknown as UpgradeWebSocket,
    serve(app: Hono, port: number, host?: string): Promise<ServerHandle> {
      boundApp = app;

      return new Promise<ServerHandle>((resolve, reject) => {
        const server = serveNode(
          {
            fetch: app.fetch,
            port,
            ...(host !== undefined ? { hostname: host } : {}),
          },
          (info: AddressInfo) => {
            injectWebSocket(server);
            resolve({
              port: info.port,
              close(): Promise<void> {
                return new Promise<void>((resolveClose, rejectClose) => {
                  for (const client of wss.clients) {
                    client.terminate();
                  }

                  wss.close(() => {
                    server.close((err) => {
                      if (err) {
                        rejectClose(err);
                      } else {
                        resolveClose();
                      }
                    });
                    if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
                      server.closeAllConnections();
                    }
                  });
                });
              },
            });
          },
        );

        server.once('error', (err) => {
          reject(err);
        });
      });
    },
  };
}
