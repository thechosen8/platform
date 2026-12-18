// What the live-play routes and the match socket are given (feature 004). Built by start.ts from the
// server's settings; tests of the app alone leave it out, and the routes then answer `UNAVAILABLE`.

import type { AnyGameEntry } from '@chosen8/games-registry';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import type { RoomDirectory } from './match/directory.ts';
import type { RoomManager } from './match/manager.ts';
import type { RoomQueries } from './match/queries.ts';
import type { TicketStore } from './match/tickets.ts';
import type { RuntimeAdapter } from './runtime/adapter.ts';
import type { OpenSockets } from './ws/match-gateway.ts';

export interface LiveOptions {
  readonly manager: RoomManager;
  readonly queries: RoomQueries;
  readonly tickets: TicketStore;
  readonly directory: RoomDirectory;
  readonly rateLimiter: RateLimiter;
  /** The registered entries rooms are made from (the registry's `games`, or a test server's). */
  readonly entries: readonly AnyGameEntry[];
  /** `ROOM_TOOL_GAMES`: rooms may also be made for entries registered for tools (research R15). */
  readonly toolGames: boolean;
  /** The site's public origin, the first of `ALLOWED_ORIGINS`: room links and socket addresses start with it. */
  readonly webOrigin: string;
  /** `ALLOWED_ORIGINS`, for the socket's origin check. */
  readonly allowedOrigins: readonly string[];
  /** The runtime's upgrade and backpressure reading (001's adapter). */
  readonly sockets: Pick<RuntimeAdapter, 'upgradeWebSocket' | 'bufferedAmount'>;
  /** The server's time; `Date.now` unless a test gives another. */
  readonly now?: (() => number) | undefined;
  /** This process's match sockets; made by the app when left out. The server's start keeps it, to close them on shutdown (T046). */
  readonly open?: OpenSockets | undefined;
  /** Tells the other nodes that sessions of an account ended (session-bus.ts, T048). */
  readonly announceSessionsEnded?: ((userId: string) => void) | undefined;
  /** A match socket silent this long is closed; 40 s unless a test server gives another. */
  readonly livenessMs?: number | undefined;
}
