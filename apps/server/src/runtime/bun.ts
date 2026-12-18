/// <reference types="bun" />
import type { Hono } from 'hono';
import { getBunServer, websocket } from 'hono/bun';
import { defineWebSocketHelper, type WSContext, type WSEvents } from 'hono/ws';
import type { RuntimeAdapter, ServerHandle, SocketLimits, UpgradeOptions } from './adapter.ts';

/** What Hono's Bun handlers keep on each socket (`hono/bun`, `websocket`). */
interface SocketData {
  events: WSEvents;
  url: URL;
  protocol: string;
}

/** The subprotocols a request offers, in its order. */
function offered(header: string | undefined): string[] {
  return (header ?? '').split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/**
 * Bun runtime adapter. This is the only file in the repository permitted to
 * reference the `Bun` global (FR-010).
 *
 * The upgrade is Hono's Bun upgrade with one difference: the response names the subprotocol the
 * route asked for (`UpgradeOptions.protocol`) when the client offered it, and none otherwise. Bun's
 * own upgrade echoes the client's first offer, and a client that offered its ticket first would get
 * it back in a header. Bun writes no `Sec-WebSocket-Protocol` header when the header given is
 * empty, so the header is always given: a route without a `protocol` echoes nothing either (review
 * of PR #48, finding 5).
 */
export function createBunAdapter(limits?: SocketLimits): RuntimeAdapter {
  const upgradeWebSocket = defineWebSocketHelper<unknown, UpgradeOptions>((c, events, options) => {
    const server = getBunServer<Bun.Server<SocketData>>(c);
    if (!server) throw new TypeError('env has to include the 2nd argument of fetch.');
    const want = options?.protocol;
    const protocol = want !== undefined && offered(c.req.header('sec-websocket-protocol')).includes(want) ? want : '';
    const upgraded = server.upgrade(c.req.raw, {
      data: { events, url: new URL(c.req.url), protocol },
      headers: { 'Sec-WebSocket-Protocol': protocol },
    });
    if (upgraded) return new Response(null);
    return undefined;
  });

  return {
    name: 'bun',
    upgradeWebSocket,
    bufferedAmount(ws: WSContext): number {
      const raw = ws.raw as { getBufferedAmount?: () => number } | undefined;
      return typeof raw?.getBufferedAmount === 'function' ? raw.getBufferedAmount() : 0;
    },
    async serve(app: Hono, port: number, host?: string): Promise<ServerHandle> {
      const server = Bun.serve({
        port,
        ...(host !== undefined ? { hostname: host } : {}),
        fetch: app.fetch,
        websocket: {
          ...websocket,
          ...(limits === undefined ? {} : { maxPayloadLength: limits.maxPayloadBytes, perMessageDeflate: limits.perMessageDeflate }),
          // Bun pings a quiet socket shortly before this and closes one that does not answer.
          ...(limits?.idleTimeoutMs === undefined ? {} : { idleTimeout: Math.min(960, Math.max(8, Math.ceil(limits.idleTimeoutMs / 1000))) }),
        },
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
