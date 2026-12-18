// The live-play test server (specs/004-live-play/tasks.md T010): the real server process on
// `TEST_RUNTIME`, over a scratch PostgreSQL database and the test run's Redis, started from
// test/live/entry.ts with short host settings and a fast pace for the reference game. Every identity
// is a made-up guest; every value is made up.

import type { HostSettings } from '@chosen8/engine';
import type { CreateRoomResponse } from '@chosen8/protocol';
import { Redis } from 'ioredis';
import { expect } from 'vitest';
import type { RuntimeName } from '../../src/runtime/adapter.ts';
import type { SpawnedServer } from '../helpers/spawn-server.ts';
import {
  freshAddress,
  OTHER_CLIENT_ORIGIN,
  selectedRuntimes,
  skipAccountsTests,
  startAccountsServer,
  type AccountsServer,
} from '../helpers/accounts-server.ts';

export { selectedRuntimes, OTHER_CLIENT_ORIGIN };

/** Skipped without PostgreSQL and Redis, except in CI, where a missing one is an error. */
export const skipLiveTests = skipAccountsTests;

/** The pace the test server adds to the reference game (entry.ts). */
export const FAST = 'test-fast';

export interface Player {
  readonly userId: string;
  readonly handle: string;
  /** `name=value` of the session cookie. */
  readonly cookie: string;
  /** The signed session token, for a client without the cookie. */
  readonly bearer: string;
  /** The client address this identity's requests come from. */
  readonly address: string;
}

export interface LiveServerOptions {
  /** Over the test entry's short settings. */
  readonly hostSettings?: Partial<HostSettings>;
  /** The `test-fast` pace: turn time and bank. */
  readonly turnMs?: number;
  readonly bankMs?: number;
  /** How long the test persistence waits before storing a step or a leave. */
  readonly persistDelayMs?: number;
  /** Anything else for the server's environment (`ROOM_TOOL_GAMES` is `1` unless given). */
  readonly env?: Record<string, string | undefined>;
}

export interface RoomRequest {
  gameId?: string;
  options?: unknown;
  seatCount?: number;
  clockPreset?: string;
  spectatorsAllowed?: boolean;
}

export interface LiveServer {
  readonly accounts: AccountsServer;
  readonly runtime: RuntimeName;
  readonly url: string;
  readonly webOrigin: string;
  /** A Redis client of the test's own, for looking at (and ageing) what the server keeps there. */
  readonly redis: Redis;
  /** A new guest with a profile. */
  player(): Promise<Player>;
  /** `POST /api/rooms` as `player`; the reference game, sealed, 4 seats, the fast pace unless given. */
  createRoom(player: Player, request?: RoomRequest, headers?: Record<string, string>): Promise<Response>;
  /** `createRoom`, expecting `201`. */
  newRoom(player: Player, request?: RoomRequest): Promise<CreateRoomResponse>;
  /** `GET /api/rooms/:code` as `player`. */
  lookup(player: Player, code: string, headers?: Record<string, string>): Promise<Response>;
  /** `POST /api/matches/:id/connect` with the cookie, or with the bearer token from another allowed origin. */
  connect(player: Player, matchId: string, via?: 'cookie' | 'bearer'): Promise<Response>;
  /** Everything the server process has written. */
  output(): string;
  /** The server process now running (a restart replaces it). */
  readonly process: SpawnedServer;
  /**
   * Kills the server process without asking (as a crash does) and starts it again on the same port,
   * over the same database and Redis, with `env` over its settings (T045). Resolves once it answers
   * and has logged the end of its boot recovery.
   */
  restart(env?: Record<string, string | undefined>): Promise<SpawnedServer>;
  /** Starts the server again after its process stopped, on the same port, with `env` over its settings. */
  startAgain(env?: Record<string, string | undefined>): Promise<SpawnedServer>;
  /** Another server process over the same database and Redis, on a port of its own (another node). */
  sibling(env: Record<string, string | undefined>): Promise<SpawnedServer>;
  stop(): Promise<void>;
}

export const SEALED = { variant: 'sealed', teams: false } as const;
export const SEQUENTIAL = { variant: 'sequential', teams: false } as const;

export async function startLiveServer(runtime: RuntimeName, options: LiveServerOptions = {}): Promise<LiveServer> {
  const env: Record<string, string | undefined> = {
    ROOM_TOOL_GAMES: '1',
    TEST_HOST_SETTINGS: JSON.stringify(options.hostSettings ?? {}),
    TEST_TURN_MS: String(options.turnMs ?? 3000),
    TEST_BANK_MS: String(options.bankMs ?? 0),
    TEST_PERSIST_DELAY_MS: String(options.persistDelayMs ?? 0),
    // The entry takes `SIGTERM` on its input, for a test on Windows that asks it to stop (T046).
    TEST_SIGNAL_STDIN: '1',
    ...options.env,
  };
  const accounts = await startAccountsServer(runtime, env, { entry: 'test/live/entry.ts', stdin: 'pipe' });
  const redisUrl = process.env['REDIS_URL'];
  if (redisUrl === undefined) throw new Error('REDIS_URL must be set for the live tests');
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  const url = accounts.server.url;

  const player = async (): Promise<Player> => {
    const address = freshAddress();
    const guest = await accounts.newGuest(address);
    const me = await fetch(`${url}/api/me`, { headers: { cookie: guest.cookie, 'x-forwarded-for': address } });
    expect(me.status).toBe(200);
    const { handle } = (await me.json()) as { handle: string };
    return { userId: guest.userId, handle, cookie: guest.cookie, bearer: guest.bearer, address };
  };

  const createRoom: LiveServer['createRoom'] = (who, request = {}, headers = {}) =>
    fetch(`${url}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: accounts.webOrigin, cookie: who.cookie, 'x-forwarded-for': who.address, ...headers },
      body: JSON.stringify({ gameId: 'refbid', options: SEALED, seatCount: 4, clockPreset: FAST, ...request }),
    });

  // The server listens once its boot recovery is done, or after 3 s whatever is left (start.ts): a
  // test that looks at what the recovery did waits for its line.
  const recovered = async (child: SpawnedServer): Promise<SpawnedServer> => {
    const deadline = Date.now() + 20_000;
    while (!/"msg":"recovery_(done|failed)"/.test(child.getStdout())) {
      if (Date.now() > deadline) throw new Error('the server did not finish its boot recovery');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return child;
  };

  return {
    accounts,
    runtime,
    url,
    webOrigin: accounts.webOrigin,
    redis,
    player,
    createRoom,
    async newRoom(who, request) {
      const response = await createRoom(who, request);
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json()) as CreateRoomResponse;
    },
    lookup: (who, code, headers = {}) =>
      fetch(`${url}/api/rooms/${encodeURIComponent(code)}`, { headers: { cookie: who.cookie, 'x-forwarded-for': who.address, ...headers } }),
    connect: (who, matchId, via = 'cookie') =>
      fetch(`${url}/api/matches/${encodeURIComponent(matchId)}/connect`, {
        method: 'POST',
        headers:
          via === 'cookie'
            ? { origin: accounts.webOrigin, cookie: who.cookie, 'x-forwarded-for': who.address }
            : { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${who.bearer}`, 'x-forwarded-for': who.address },
      }),
    output: () => accounts.output(),
    get process() {
      return accounts.server;
    },
    async restart(more = {}) {
      await accounts.server.kill();
      const next = await accounts.spawn(more, accounts.server.port, { stdin: 'pipe' });
      accounts.use(next);
      return recovered(next);
    },
    async startAgain(more = {}) {
      const next = await accounts.spawn(more, accounts.server.port, { stdin: 'pipe' });
      accounts.use(next);
      return recovered(next);
    },
    sibling: async (more) => recovered(await accounts.spawn(more, undefined, { stdin: 'pipe' })),
    async stop() {
      redis.disconnect();
      await accounts.stop();
    },
  };
}
