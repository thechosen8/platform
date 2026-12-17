import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import type { SessionIdentity } from '@chosen8/platform/auth';
import { RateLimitUnavailableError, type LimitName, type RateLimiter, type RefundableTake, type TakeResult } from '@chosen8/platform/ratelimit';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { LiveOptions } from '../../src/live.ts';
import type { RoomManager } from '../../src/match/manager.ts';
import type { MatchRoom } from '../../src/match/room.ts';
import type { RoomQueries } from '../../src/match/queries.ts';
import type { TicketHolder, TicketStore } from '../../src/match/tickets.ts';
import type { RoomDirectory } from '../../src/match/directory.ts';
import type { AppEnv } from '../../src/middleware/session.ts';
import { matchRoutes } from '../../src/routes/matches.ts';
import { roomRoutes } from '../../src/routes/rooms.ts';
import { MAX_SOCKETS_PER_MATCH, OpenSockets } from '../../src/ws/match-gateway.ts';

// Review of PR #48, findings 2 to 4: the room and connect routes over a fake limiter, fake storage
// and a fake manager. Identities, addresses and tickets are made up.

const T0 = 1_900_000_000_000;
const MATCH = '01FIXTUREROUTES0000000001';
const SESSION: SessionIdentity = {
  sessionId: 'session-fixture-1',
  userId: 'user-fixture-1',
  isGuest: false,
  emailVerified: true,
  email: 'one@fixture.example',
  userCreatedAt: new Date(T0 - 86_400_000),
  sessionCreatedAt: new Date(T0 - 60_000),
};
const ADDRESS = '2001:db8::1';

type Takes = ReadonlyArray<readonly [LimitName, string]>;

/** A limiter that records what is taken and answers as told. */
class FakeLimiter {
  readonly taken: Takes[] = [];
  givenBack = 0;
  mode: 'allow' | 'refuse' | 'down' = 'allow';

  #answer(takes: Takes): TakeResult {
    this.taken.push(takes);
    if (this.mode === 'down') throw new RateLimitUnavailableError();
    return this.mode === 'allow' ? { allowed: true, remaining: 1, retryAfterMs: 0 } : { allowed: false, remaining: 0, retryAfterMs: 12_500 };
  }

  readonly limiter = {
    limits: {} as RateLimiter['limits'],
    take: async (limit: LimitName, subject: string) => this.#answer([[limit, subject]]),
    takeAll: async (takes: Takes) => this.#answer(takes),
    takeRefundable: async (takes: Takes): Promise<RefundableTake> => ({
      ...this.#answer(takes),
      giveBack: async () => {
        this.givenBack += 1;
      },
    }),
  } as unknown as RateLimiter;
}

function setup(options: { create?: RoomManager['create']; sessionEndsAt?: number | null; address?: string | null; open?: OpenSockets } = {}) {
  const limits = new FakeLimiter();
  const issued: TicketHolder[] = [];
  const lines: string[] = [];
  const queries = {
    handleOf: async () => 'fixture-one',
    access: async () => ({ status: 'waiting', seated: false, spectatorsAllowed: false }),
    sessionEndsAt: async () => (options.sessionEndsAt === undefined ? T0 + 3_600_000 : options.sessionEndsAt),
  } as unknown as RoomQueries;
  const manager = {
    nodeId: 'a',
    create: options.create ?? (() => Promise.reject(new Error('not used'))),
    obtain: async () => ({ ok: true, room: {} as MatchRoom }),
  } as unknown as RoomManager;
  const tickets: TicketStore = {
    issue: async (holder) => {
      issued.push(holder);
      return { ticket: 'T'.repeat(43), expiresAt: T0 + 30_000 };
    },
    redeem: () => Promise.reject(new Error('not used')),
  };
  const live: LiveOptions = {
    manager,
    queries,
    tickets,
    directory: { socketUrl: (matchId: string, node: string) => `wss://web.fixture.example/ws/m/${node}/${matchId}` } as unknown as RoomDirectory,
    rateLimiter: limits.limiter,
    entries: [refbidV1 as AnyGameEntry],
    // The reference game is registered for tools (research R15).
    toolGames: true,
    webOrigin: 'https://web.fixture.example',
    allowedOrigins: ['https://web.fixture.example'],
    sockets: { upgradeWebSocket: (() => undefined) as unknown as LiveOptions['sockets']['upgradeWebSocket'], bufferedAmount: () => 0 },
    now: () => T0,
  };
  const log = (line: string) => lines.push(line);
  const app = new Hono<AppEnv>()
    .use('*', async (c, next) => {
      c.set('session', SESSION);
      c.set('clientAddress', options.address === undefined ? ADDRESS : options.address);
      await next();
    })
    .route('/api/rooms', roomRoutes(live, log))
    .route('/api/matches', matchRoutes(live, log, options.open));
  return { app, limits, issued, lines };
}

const makeRoom = (app: Hono<AppEnv>) =>
  app.request('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gameId: 'refbid', options: { variant: 'sealed', teams: false }, seatCount: 4, clockPreset: 'standard' }),
  });

const connect = (app: Hono<AppEnv>) => app.request(`/api/matches/${MATCH}/connect`, { method: 'POST' });

describe('making a room when it cannot be held (finding 4)', () => {
  it('answers 503 UNAVAILABLE and gives the room token back when the lease or the row cannot be had', async () => {
    const t = setup({ create: () => Promise.reject(new Error('redis down')) });
    const response = await makeRoom(t.app);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe('UNAVAILABLE');
    expect(t.limits.taken).toEqual([[['roomCreation', `user:${SESSION.userId}`]]]);
    expect(t.limits.givenBack).toBe(1);
    expect(t.lines.join('\n')).toContain('"msg":"room_create_failed"');
    expect(t.lines.join('\n')).not.toContain('redis down');
  });

  it('keeps the token of a room that was made', async () => {
    const t = setup({ create: async () => ({ ok: true, room: {} as MatchRoom }) });
    expect((await makeRoom(t.app)).status).toBe(201);
    expect(t.limits.givenBack).toBe(0);
  });
});

describe('connect (findings 2 and 3)', () => {
  it('counts every call per identity and per client address, before the match is read', async () => {
    const t = setup();
    expect((await connect(t.app)).status).toBe(200);
    expect((await t.app.request(`/api/matches/${'x'.repeat(65)}/connect`, { method: 'POST' })).status).toBe(404);
    const both = [['matchConnect', `user:${SESSION.userId}`], ['matchConnect', `ip:${ADDRESS}`]];
    expect(t.limits.taken).toEqual([both, both]);
  });

  it('answers 429 RATE_LIMITED with Retry-After past the limit, and issues no ticket', async () => {
    const t = setup();
    t.limits.mode = 'refuse';
    const response = await connect(t.app);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('13');
    expect(((await response.json()) as { code: string }).code).toBe('RATE_LIMITED');
    expect(t.issued).toEqual([]);
  });

  it('fails closed with 503 UNAVAILABLE when the limiter cannot count', async () => {
    const t = setup();
    t.limits.mode = 'down';
    const response = await connect(t.app);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe('UNAVAILABLE');
    expect(t.issued).toEqual([]);
  });

  it('refuses a request without a client address', async () => {
    const t = setup({ address: null });
    const response = await connect(t.app);
    expect(((await response.json()) as { code: string }).code).toBe('CLIENT_ADDRESS_MISSING');
    expect(t.limits.taken).toEqual([]);
    expect(t.issued).toEqual([]);
  });

  it('binds the ticket to the session and its end, and issues none for a session that is gone', async () => {
    const t = setup();
    expect((await connect(t.app)).status).toBe(200);
    expect(t.issued).toEqual([{ userId: SESSION.userId, handle: 'fixture-one', matchId: MATCH, sessionId: SESSION.sessionId, sessionEndsAt: T0 + 3_600_000 }]);

    const gone = setup({ sessionEndsAt: null });
    const response = await connect(gone.app);
    expect(response.status).toBe(401);
    expect(gone.issued).toEqual([]);
  });

  it(`answers 429 with Retry-After to an identity that already has ${MAX_SOCKETS_PER_MATCH} sockets to the match`, async () => {
    const open = new OpenSockets({ lookup: async () => T0 + 3_600_000, lookupMany: async () => new Map(), now: () => T0, log: () => undefined });
    const holder: TicketHolder = { userId: SESSION.userId, handle: 'fixture-one', matchId: MATCH, sessionId: SESSION.sessionId, sessionEndsAt: T0 + 3_600_000 };
    const t = setup({ open });
    for (let i = 0; i < MAX_SOCKETS_PER_MATCH - 1; i += 1) open.reserve(holder);
    expect((await connect(t.app)).status).toBe(200);
    const last = open.reserve(holder)!;
    const full = await connect(t.app);
    expect(full.status).toBe(429);
    expect(full.headers.get('retry-after')).toBe('1');
    expect(((await full.json()) as { code: string }).code).toBe('RATE_LIMITED');
    expect(t.issued).toHaveLength(1);
    open.release(last);
    expect((await connect(t.app)).status).toBe(200);
  });
});
