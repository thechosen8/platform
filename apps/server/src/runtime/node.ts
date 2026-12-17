import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve as serveNode } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import type { Hono } from 'hono';
import { defineWebSocketHelper, type UpgradeWebSocket, type WSContext } from 'hono/ws';
import type { RuntimeAdapter, ServerHandle, SocketLimits, UpgradeOptions } from './adapter.ts';

/**
 * Node.js runtime adapter using `@hono/node-server` and `@hono/node-ws`.
 *
 * `@hono/node-ws` makes its `ws` server without options; the limits and the choice of subprotocol
 * are set on that server's options, which `ws` reads at every upgrade. The subprotocol is the one
 * the route asked for (`UpgradeOptions.protocol`), only when the client offered it; `ws` would
 * otherwise answer with the client's first offer, and a client that offered its ticket first would
 * get it back in a header.
 */
export function createNodeAdapter(limits?: SocketLimits): RuntimeAdapter {
  let boundApp: Hono | undefined;

  const appProxy = {
    request(...args: Parameters<Hono['request']>) {
      if (!boundApp) {
        throw new Error('Node RuntimeAdapter.serve(app, port) must be called before handling WebSocket upgrades.');
      }
      return boundApp.request(...args);
    },
  } as Hono;

  const { upgradeWebSocket: nodeUpgrade, injectWebSocket, wss } = createNodeWebSocket({ app: appProxy });

  /** The subprotocol each upgrading request was given by its route. */
  const wanted = new WeakMap<IncomingMessage, string>();
  const options = wss.options as {
    maxPayload?: number;
    perMessageDeflate?: boolean | object;
    handleProtocols?: ((protocols: Set<string>, request: IncomingMessage) => string | false) | null;
  };
  options.handleProtocols = (protocols, request) => {
    const want = wanted.get(request);
    return want !== undefined && protocols.has(want) ? want : false;
  };
  if (limits !== undefined) {
    options.maxPayload = limits.maxPayloadBytes;
    // `ws` turns `true` into `{}` only in its constructor.
    options.perMessageDeflate = limits.perMessageDeflate ? {} : false;
  }

  const upgradeWebSocket = defineWebSocketHelper<unknown, UpgradeOptions>((c, events, upgrade) => {
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return undefined;
    const incoming = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming;
    if (incoming !== undefined && upgrade?.protocol !== undefined) wanted.set(incoming, upgrade.protocol);
    return (nodeUpgrade as unknown as UpgradeWebSocket)(c, events);
  });

  return {
    name: 'node',
    upgradeWebSocket,
    bufferedAmount(ws: WSContext): number {
      const raw = ws.raw as { bufferedAmount?: number } | undefined;
      return typeof raw?.bufferedAmount === 'number' ? raw.bufferedAmount : 0;
    },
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
