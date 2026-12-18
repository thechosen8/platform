import { MAX_FRAME_BYTES, ServerMessage, SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX, type ServerMessage as Message } from '@chosen8/protocol';
import { Hono } from 'hono';
import type { WSContext, WSEvents } from 'hono/ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ObtainResult } from '../../src/match/manager.ts';
import type { MatchRoom, JoinResult, RoomCommand, RoomConnection, RoomStatus } from '../../src/match/room.ts';
import type { TicketHolder, TicketStore } from '../../src/match/tickets.ts';
import type { RuntimeAdapter } from '../../src/runtime/adapter.ts';
import {
  BAD_FRAMES_PER_MINUTE,
  COMMANDS_PER_SECOND,
  GatewaySession,
  LIVENESS_MS,
  MAX_BUFFERED_BYTES,
  MAX_SOCKETS_PER_MATCH,
  matchSocket,
  OpenSockets,
  type ChatHandler,
  type SessionLookup,
  type SocketLike,
} from '../../src/ws/match-gateway.ts';

// T022, T042: the gateway against a fake socket and a fake room. Identities and tickets are made up.

const T0 = 1_900_000_000_000;
const SESSION_ENDS = T0 + 3_600_000;
const HOLDER: TicketHolder = { userId: 'user-fixture-1', handle: 'fixture-one', matchId: 'match-fixture-1', sessionId: 'session-fixture-1', sessionEndsAt: SESSION_ENDS };

class FakeSocket implements SocketLike {
  readonly sent: string[] = [];
  closedWith: number | null = null;
  buffered = 0;

  send(text: string): void {
    this.sent.push(text);
  }

  close(code: number): void {
    this.closedWith = code;
  }

  bufferedAmount(): number {
    return this.buffered;
  }

  messages(): Message[] {
    return this.sent.map((text) => ServerMessage.parse(JSON.parse(text)));
  }

  errors(): Extract<Message, { t: 'err' }>[] {
    return this.messages().filter((message): message is Extract<Message, { t: 'err' }> => message.t === 'err');
  }
}

class FakeRoom {
  status: RoomStatus = 'waiting';
  joinResult: JoinResult = { ok: true, role: 'player' };
  readonly joined: RoomConnection[] = [];
  readonly left: RoomConnection[] = [];
  readonly commands: RoomCommand[] = [];

  async join(conn: RoomConnection): Promise<JoinResult> {
    this.joined.push(conn);
    return this.joinResult;
  }

  async leave(conn: RoomConnection): Promise<void> {
    this.left.push(conn);
  }

  async command(_conn: RoomConnection, msg: RoomCommand): Promise<void> {
    this.commands.push(msg);
  }

  readonly resyncs: RoomConnection[] = [];

  async resync(conn: RoomConnection): Promise<void> {
    this.resyncs.push(conn);
  }
}

function session(options: { chat?: ChatHandler; sessionLookup?: SessionLookup; holder?: TicketHolder; livenessMs?: number } = {}) {
  const socket = new FakeSocket();
  const room = new FakeRoom();
  const lines: string[] = [];
  let now = T0;
  const s = new GatewaySession({
    id: 's-test',
    holder: options.holder ?? HOLDER,
    room,
    socket,
    now: () => now,
    log: (line) => lines.push(line),
    chat: options.chat,
    sessionLookup: options.sessionLookup,
    livenessMs: options.livenessMs,
  });
  return {
    s,
    socket,
    room,
    lines,
    advance(ms: number) {
      now += ms;
    },
    frame(value: unknown) {
      s.frame(typeof value === 'string' ? value : JSON.stringify(value));
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('a gateway session (T022)', () => {
  it('joins its room on open; a refused join closes it with 1000, or 1012 when the room failed', async () => {
    const ok = session();
    ok.s.open();
    await flush();
    expect(ok.room.joined).toEqual([ok.s]);
    expect(ok.socket.closedWith).toBeNull();

    const off = session();
    off.room.joinResult = { ok: false, code: 'SPECTATORS_OFF' };
    off.s.open();
    await flush();
    expect(off.socket.closedWith).toBe(1000);
    expect(off.room.left).toEqual([off.s]);

    const failed = session();
    failed.room.joinResult = { ok: false, code: 'ROOM_CLOSED' };
    failed.room.status = 'failed';
    failed.s.open();
    await flush();
    expect(failed.socket.closedWith).toBe(1012);

    const closed = session();
    closed.room.joinResult = { ok: false, code: 'ROOM_CLOSED' };
    closed.room.status = 'closed';
    closed.s.open();
    await flush();
    expect(closed.socket.closedWith).toBe(1000);
  });

  it('closes a frame over 16 KB with 1009 and forwards nothing of it; 16 KB exactly is read', () => {
    const t = session();
    const base = JSON.stringify({ id: 'big', t: 'sync', d: {}, pad: '' });
    const exact = base.replace('"pad":""', `"pad":"${'x'.repeat(MAX_FRAME_BYTES - base.length)}"`);
    expect(Buffer.byteLength(exact)).toBe(MAX_FRAME_BYTES);
    t.frame(exact);
    expect(t.room.commands).toEqual([{ id: 'big', t: 'sync', d: {} }]);
    // Counted in bytes, not characters.
    const multiByte = exact.replace('"pad":"x', '"pad":"é');
    t.frame(multiByte);
    expect(t.socket.closedWith).toBe(1009);
    expect(t.room.commands).toHaveLength(1);
    expect(t.room.left).toEqual([t.s]);
    // Nothing more is read or sent once closed.
    t.frame({ id: 'after', t: 'sync', d: {} });
    expect(t.room.commands).toHaveLength(1);
    t.s.send({ t: 'pong', re: 'x', now: T0, d: { t0: 1 } });
    expect(t.socket.sent).toEqual([]);
  });

  it('answers a frame with no command to answer with BAD_MESSAGE without re; the third within a minute closes with 1008', () => {
    const t = session();
    t.s.frame(new Uint8Array([1, 2, 3]).buffer);
    t.frame('{broken');
    expect(t.socket.errors().map((err) => [err.d.code, 're' in err])).toEqual([['BAD_MESSAGE', false], ['BAD_MESSAGE', false]]);
    expect(t.socket.closedWith).toBeNull();
    // A minute later the first two no longer count.
    t.advance(60_000);
    t.frame({ t: 'sync', d: {} });
    t.frame('"text"');
    expect(t.socket.closedWith).toBeNull();
    t.frame({ id: 7, t: 'sync', d: {} });
    expect(BAD_FRAMES_PER_MINUTE).toBe(2);
    expect(t.socket.closedWith).toBe(1008);
    expect(t.room.commands).toEqual([]);
  });

  it('counts bad frames over a whole minute: the third 59.999 s after the first two closes, at 60 s they have lapsed', () => {
    // Review of PR #48, finding 8: a window shorter than a minute let a slow stream of bad frames through.
    const within = session();
    within.frame('{one');
    within.frame('{two');
    within.advance(59_999);
    expect(within.socket.closedWith).toBeNull();
    within.frame('{three');
    expect(within.socket.closedWith).toBe(1008);

    const lapsed = session();
    lapsed.frame('{one');
    lapsed.advance(30_000);
    lapsed.frame('{two');
    lapsed.advance(30_000);
    // The first has lapsed (60 s old), the second has not: two in the window, still open.
    lapsed.frame('{three');
    expect(lapsed.socket.closedWith).toBeNull();
    lapsed.frame('{four');
    expect(lapsed.socket.closedWith).toBe(1008);
  });

  it('answers a command that fails the schemas with BAD_MESSAGE and its re, and does not count it as a bad frame', () => {
    const t = session();
    const ids = ['a', 'b', 'c', 'd'];
    t.frame({ id: ids[0], t: 'match.step', d: {} });
    t.frame({ id: ids[1], t: 'ack', d: {} });
    t.frame({ id: ids[2], t: 'act', d: { step: 'one', action: {} } });
    t.frame({ id: ids[3], t: 'lobby.seat', d: { seat: 99 } });
    expect(t.socket.errors().map((err) => [err.re, err.d.code])).toEqual(ids.map((id) => [id, 'BAD_MESSAGE']));
    expect(t.socket.closedWith).toBeNull();
    expect(t.room.commands).toEqual([]);
  });

  it('forwards the parsed command to the room, without fields the schema does not have', () => {
    const t = session();
    t.frame({ id: 'act-1', t: 'act', d: { step: 3, action: { bid: 5 }, seat: 2 }, seat: 2, userId: 'someone-else' });
    t.frame({ id: 'res-1', t: 'resign', d: {} });
    t.frame({ id: 'rec-1', t: 'reclaim', d: {} });
    t.frame({ id: 'seat-1', t: 'lobby.seat', d: { seat: 1 } });
    expect(t.room.commands).toEqual([
      { id: 'act-1', t: 'act', d: { step: 3, action: { bid: 5 } } },
      { id: 'res-1', t: 'resign', d: {} },
      { id: 'rec-1', t: 'reclaim', d: {} },
      { id: 'seat-1', t: 'lobby.seat', d: { seat: 1 } },
    ]);
    // The room is told who sent it by the connection, which is the ticket's identity.
    expect([t.s.userId, t.s.handle]).toEqual([HOLDER.userId, HOLDER.handle]);
    expect(t.socket.sent).toEqual([]);
  });

  it('answers ping itself with pong and its t0, and forwards nothing', () => {
    const t = session();
    t.frame({ id: 'p1', t: 'ping', d: { t0: 12.5 } });
    expect(t.socket.messages()).toEqual([{ t: 'pong', re: 'p1', now: T0, d: { t0: 12.5 } }]);
    expect(t.room.commands).toEqual([]);
  });

  it('refuses the 21st command within a second with RATE_LIMITED and the wait, and forwards none of the refused', () => {
    const t = session();
    for (let i = 0; i < COMMANDS_PER_SECOND; i += 1) {
      t.frame({ id: `c${i}`, t: 'sync', d: {} });
      t.advance(10);
    }
    t.frame({ id: 'over', t: 'sync', d: {} });
    const [refused] = t.socket.errors();
    expect(refused).toMatchObject({ re: 'over', d: { code: 'RATE_LIMITED', detail: { retryAfterMs: 1000 - 200 } } });
    // Pings and bad commands count too.
    t.frame({ id: 'p', t: 'ping', d: { t0: 1 } });
    expect(t.socket.errors().at(-1)).toMatchObject({ re: 'p', d: { code: 'RATE_LIMITED' } });
    expect(t.room.commands).toHaveLength(COMMANDS_PER_SECOND);
    // Once the oldest is a second old, one more goes through.
    t.advance(1000 - 200);
    t.frame({ id: 'next', t: 'sync', d: {} });
    expect(t.room.commands.at(-1)).toMatchObject({ id: 'next' });
    expect(t.socket.closedWith).toBeNull();
  });

  it('answers chat.send before the start with NOT_RUNNING; after the start it is the chat handler\'s', () => {
    const waiting = session();
    waiting.frame({ id: 'chat-1', t: 'chat.send', d: { channel: 'players', phrase: 'gl' } });
    expect(waiting.socket.errors()).toMatchObject([{ re: 'chat-1', d: { code: 'NOT_RUNNING' } }]);
    expect(waiting.room.commands).toEqual([]);

    const ended = session();
    ended.room.status = 'ended';
    ended.frame({ id: 'chat-2', t: 'chat.send', d: { channel: 'players', phrase: 'gl' } });
    expect(ended.socket.errors()).toMatchObject([{ re: 'chat-2', d: { code: 'NOT_RUNNING' } }]);

    const seen: unknown[] = [];
    const live = session({ chat: (_session, msg) => seen.push(msg) });
    live.room.status = 'live';
    live.frame({ id: 'chat-3', t: 'chat.send', d: { channel: 'players', phrase: 'wp' } });
    expect(seen).toEqual([{ id: 'chat-3', t: 'chat.send', d: { channel: 'players', phrase: 'wp' } }]);

    const noChat = session();
    noChat.room.status = 'live';
    noChat.frame({ id: 'chat-4', t: 'chat.send', d: { channel: 'players', phrase: 'wp' } });
    expect(noChat.socket.errors()).toMatchObject([{ re: 'chat-4', d: { code: 'BAD_MESSAGE' } }]);
  });

  it('closes a spectator that cannot keep up with 1013, never a player or a visitor', () => {
    const picture = (seat: number | null, t: 'lobby.state' | 'match.sync' = 'match.sync') =>
      ({ t, now: T0, d: { you: { userId: HOLDER.userId, handle: HOLDER.handle, role: seat === null ? 'spectator' : 'player', seat, host: false, removed: false } } }) as unknown as Message;
    const step = { t: 'match.locked', now: T0, d: { step: 1, seats: [0] } } as Message;

    const spectator = session();
    spectator.room.status = 'live';
    spectator.s.send(picture(null));
    spectator.socket.buffered = MAX_BUFFERED_BYTES;
    spectator.s.send(step);
    expect(spectator.socket.closedWith).toBeNull();
    spectator.socket.buffered = MAX_BUFFERED_BYTES + 1;
    spectator.s.send(step);
    expect(spectator.socket.closedWith).toBe(1013);
    expect(spectator.lines.join('\n')).toContain('"reason":"behind"');

    const player = session();
    player.room.status = 'live';
    player.s.send(picture(1));
    player.socket.buffered = MAX_BUFFERED_BYTES * 4;
    player.s.send(step);
    expect(player.socket.closedWith).toBeNull();

    const visitor = session();
    visitor.s.send(picture(null, 'lobby.state'));
    visitor.socket.buffered = MAX_BUFFERED_BYTES * 4;
    visitor.s.send(picture(null, 'lobby.state'));
    expect(visitor.socket.closedWith).toBeNull();

    // A player who lost the seat (the last picture says so) is a spectator from then on.
    const former = session();
    former.room.status = 'live';
    former.s.send(picture(0));
    former.s.send(picture(null));
    former.socket.buffered = MAX_BUFFERED_BYTES + 1;
    former.s.send(step);
    expect(former.socket.closedWith).toBe(1013);
  });

  it('reads the session again at the first command after its end: gone, the socket closes with 1008 and nothing is forwarded', async () => {
    // Review of PR #48, finding 2.
    const asked: string[] = [];
    const t = session({ sessionLookup: async (sessionId) => (asked.push(sessionId), null) });
    t.frame({ id: 'before', t: 'sync', d: {} });
    expect(asked).toEqual([]);
    t.advance(SESSION_ENDS - T0);
    t.frame({ id: 'after', t: 'sync', d: {} });
    t.frame({ id: 'held', t: 'sync', d: {} });
    await flush();
    expect(asked).toEqual([HOLDER.sessionId]);
    expect(t.socket.closedWith).toBe(1008);
    expect(t.room.commands).toEqual([{ id: 'before', t: 'sync', d: {} }]);
    expect(t.lines.join('\n')).toContain('"reason":"session_ended"');

    // Without a way to read it again, a session past its end closes the socket too.
    const bare = session();
    bare.advance(SESSION_ENDS - T0);
    bare.frame({ id: 'p', t: 'ping', d: { t0: 1 } });
    await flush();
    expect(bare.socket.closedWith).toBe(1008);
    expect(bare.socket.sent).toEqual([]);
  });

  it('goes on, in order, when the session read again still stands, and closes with 1013 when it cannot be read', async () => {
    const later = SESSION_ENDS + 3_600_000;
    let asked = 0;
    const t = session({ sessionLookup: async () => ((asked += 1), later) });
    t.advance(SESSION_ENDS - T0 + 1);
    t.frame({ id: 'one', t: 'sync', d: {} });
    t.frame({ id: 'two', t: 'sync', d: {} });
    expect(t.room.commands).toEqual([]);
    await flush();
    expect(t.room.commands.map((command) => command.id)).toEqual(['one', 'two']);
    t.frame({ id: 'three', t: 'sync', d: {} });
    expect(asked).toBe(1);
    expect(t.room.commands).toHaveLength(3);
    expect(t.socket.closedWith).toBeNull();

    // A session that now ends in the past is gone as well.
    const stale = session({ sessionLookup: async () => SESSION_ENDS });
    stale.advance(SESSION_ENDS - T0);
    stale.frame({ id: 'x', t: 'sync', d: {} });
    await flush();
    expect(stale.socket.closedWith).toBe(1008);

    const down = session({ sessionLookup: () => Promise.reject(new Error('down')) });
    down.advance(SESSION_ENDS - T0);
    down.frame({ id: 'x', t: 'sync', d: {} });
    await flush();
    expect(down.socket.closedWith).toBe(1013);
    expect(down.room.commands).toEqual([]);
  });

  it('leaves the room when the socket ends', async () => {
    const t = session();
    t.s.open();
    t.s.ended();
    await flush();
    expect(t.room.left).toEqual([t.s]);
    expect(t.s.closed).toBe(true);
  });
});

// -------------------------------------------------------------------------------------------------

const GOOD = 'A'.repeat(43);

function upgradeApp(options: { redeem?: (ticket: string, matchId: string) => Promise<TicketHolder | null>; obtain?: ObtainResult; gone?: ReadonlySet<string> } = {}) {
  const redeemed: string[] = [];
  const lines: string[] = [];
  const gone = options.gone ?? new Set<string>();
  /** Every session read: one entry per single read, one array per batched read. */
  const reads: Array<string | string[]> = [];
  const lookup: SessionLookup = async (sessionId) => (reads.push(sessionId), gone.has(sessionId) ? null : SESSION_ENDS);
  const lookupMany = async (sessionIds: readonly string[]) => {
    reads.push([...sessionIds].sort());
    return new Map(sessionIds.filter((id) => !gone.has(id)).map((id) => [id, SESSION_ENDS] as const));
  };
  const open = new OpenSockets({ lookup, lookupMany, now: () => T0, log: (line) => lines.push(line) });
  const upgrades: { events: WSEvents; protocol: string | undefined }[] = [];
  const room = new FakeRoom();
  const tickets: TicketStore = {
    issue: () => Promise.reject(new Error('not here')),
    redeem: async (ticket, matchId) => {
      redeemed.push(ticket);
      if (options.redeem !== undefined) return options.redeem(ticket, matchId);
      return ticket === GOOD && matchId === HOLDER.matchId ? HOLDER : null;
    },
  };
  const sockets = {
    upgradeWebSocket: ((_c: unknown, events: WSEvents, upgrade?: { protocol?: string }) => {
      upgrades.push({ events, protocol: upgrade?.protocol });
      return Promise.resolve(new Response(null, { status: 200 }));
    }) as unknown as RuntimeAdapter['upgradeWebSocket'],
    bufferedAmount: () => 0,
  };
  const handler = matchSocket({
    tickets,
    allowedOrigins: ['https://web.fixture.example', 'https://app.fixture.example'],
    sockets,
    now: () => T0,
    nodeId: 'a',
    open,
    obtain: async () => options.obtain ?? { ok: true, room: room as unknown as MatchRoom },
    log: (line) => lines.push(line),
  });
  const app = new Hono().get('/ws/m/:node/:matchId', handler);
  const ask = (headers: Record<string, string>, path = `/ws/m/a/${HOLDER.matchId}`) =>
    app.request(path, { headers: { upgrade: 'websocket', connection: 'Upgrade', ...headers } });
  return { app, ask, redeemed, lines, upgrades, room, open, reads };
}

/** A fake socket for an upgrade's events. */
function fakeWs() {
  const sent: string[] = [];
  const state = { closed: undefined as number | undefined };
  const ws = { send: (text: string) => sent.push(text), close: (code?: number) => (state.closed = code) } as unknown as WSContext;
  return { ws, sent, state };
}

const offer = (...protocols: string[]) => ({ 'sec-websocket-protocol': protocols.join(', ') });

describe('the upgrade (T022)', () => {
  it('lets a good ticket in, selecting the protocol, from an allowed origin or from none', async () => {
    const t = upgradeApp();
    expect((await t.ask({ origin: 'https://web.fixture.example', ...offer(`${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`, SUBPROTOCOL) })).status).toBe(200);
    expect((await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(200);
    expect(t.upgrades.map((upgrade) => upgrade.protocol)).toEqual([SUBPROTOCOL, SUBPROTOCOL]);
    expect(t.redeemed).toEqual([GOOD, GOOD]);
  });

  it('checks the path, the origin and the protocol before the ticket, so a refusal there spends nothing', async () => {
    const t = upgradeApp();
    const ticket = `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`;
    expect((await t.ask({ origin: 'https://elsewhere.example', ...offer(SUBPROTOCOL, ticket) })).status).toBe(403);
    expect((await t.ask({ origin: 'null', ...offer(SUBPROTOCOL, ticket) })).status).toBe(403);
    expect((await t.ask(offer(ticket))).status).toBe(400);
    expect((await t.ask(offer('chosen8.match.v2', ticket))).status).toBe(400);
    expect((await t.ask(offer(SUBPROTOCOL, ticket), `/ws/m/b/${HOLDER.matchId}`)).status).toBe(404);
    expect((await t.app.request(`/ws/m/a/${HOLDER.matchId}`, { headers: offer(SUBPROTOCOL, ticket) })).status).toBe(426);
    expect(t.redeemed).toEqual([]);
    expect(t.upgrades).toEqual([]);
  });

  it('refuses no ticket, two tickets and a ticket the store does not know with 401', async () => {
    const t = upgradeApp();
    expect((await t.ask(offer(SUBPROTOCOL))).status).toBe(401);
    expect((await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`, `${TICKET_SUBPROTOCOL_PREFIX}${'B'.repeat(43)}`))).status).toBe(401);
    expect((await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${'B'.repeat(43)}`))).status).toBe(401);
    // A ticket for this match offered at another match's path.
    expect((await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`), '/ws/m/a/match-fixture-2')).status).toBe(401);
    expect(t.upgrades).toEqual([]);
  });

  it('answers 503 when the tickets cannot be read, and 404 or 503 when the room cannot be had', async () => {
    expect((await upgradeApp({ redeem: () => Promise.reject(new Error('down')) }).ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(503);
    expect((await upgradeApp({ obtain: { ok: false, reason: 'over' } }).ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(404);
    expect((await upgradeApp({ obtain: { ok: false, reason: 'elsewhere', node: 'b' } }).ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(404);
    expect((await upgradeApp({ obtain: { ok: false, reason: 'unavailable' } }).ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(503);
  });

  it('logs at most 64 characters of the match id a path carries', async () => {
    // Review of PR #48, finding 6.
    const t = upgradeApp();
    const long = 'm'.repeat(5000);
    expect((await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`), `/ws/m/a/${long}`)).status).toBe(401);
    expect(t.lines).toHaveLength(1);
    expect(JSON.parse(t.lines[0]!)).toMatchObject({ msg: 'socket_refused', matchId: 'm'.repeat(64) });
  });

  it(`refuses an identity's upgrade past ${MAX_SOCKETS_PER_MATCH} sockets to the match with 429, before the upgrade`, async () => {
    // Review of PR #48, finding 3.
    const t = upgradeApp();
    const ask = () => t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`));
    for (let i = 0; i < MAX_SOCKETS_PER_MATCH; i += 1) expect((await ask()).status).toBe(200);
    // Opening and open sockets both count.
    t.upgrades[0]!.events.onOpen!(new Event('open'), fakeWs().ws);
    const sixth = await ask();
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get('retry-after')).toBe('1');
    expect(t.upgrades).toHaveLength(MAX_SOCKETS_PER_MATCH);
    expect(t.lines.at(-1)).toContain('"reason":"sockets"');
    // Another identity, or the same one in another match, has its own count.
    const other = upgradeApp({ redeem: async () => ({ ...HOLDER, userId: 'user-fixture-2' }) });
    expect(t.open.count(HOLDER.userId, HOLDER.matchId)).toBe(MAX_SOCKETS_PER_MATCH);
    expect((await other.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`))).status).toBe(200);
    // A socket that closes gives its place back.
    t.upgrades[0]!.events.onClose!(new Event('close') as CloseEvent, fakeWs().ws);
    expect((await ask()).status).toBe(200);
  });

  it('closes the sockets of a session that ended with 1008 when told, reading the account\'s sessions in one query', async () => {
    // Review of PR #48, finding 2, and round 2, finding 2.
    const gone = new Set<string>();
    const SECOND = 'B'.repeat(43);
    const OTHER = 'C'.repeat(43);
    const t = upgradeApp({
      gone,
      redeem: async (ticket) =>
        ticket === GOOD
          ? HOLDER
          : ticket === SECOND
            ? { ...HOLDER, sessionId: 'session-fixture-2' }
            : { ...HOLDER, userId: 'user-fixture-2', sessionId: 'session-fixture-3' },
    });
    for (const ticket of [GOOD, GOOD, SECOND, OTHER, GOOD]) await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`));
    const [first, again, second, other, late] = [fakeWs(), fakeWs(), fakeWs(), fakeWs(), fakeWs()];
    for (const [index, ws] of [first, again, second, other].entries()) t.upgrades[index]!.events.onOpen!(new Event('open'), ws.ws);
    gone.add('session-fixture-1');
    // Told about another account: only its session is read, and it still stands.
    await t.open.sessionsEnded('user-fixture-2');
    expect(t.reads).toEqual([['session-fixture-3']]);
    expect([first, again, second, other].map((ws) => ws.state.closed)).toEqual([undefined, undefined, undefined, undefined]);
    // The account's two sessions are read in one query; the sockets of the gone one close.
    await t.open.sessionsEnded(HOLDER.userId);
    expect(t.reads).toEqual([['session-fixture-3'], ['session-fixture-1', 'session-fixture-2']]);
    expect([first, again, second, other].map((ws) => ws.state.closed)).toEqual([1008, 1008, undefined, undefined]);
    // The last socket was not open yet when its session ended: it closes as it opens, without joining.
    t.upgrades[4]!.events.onOpen!(new Event('open'), late.ws);
    expect(late.state.closed).toBe(1008);
    await flush();
    expect(t.room.joined).toHaveLength(4);
    // An account with no socket here costs no query.
    await t.open.sessionsEnded('user-fixture-9');
    expect(t.reads).toHaveLength(2);
  });

  it('after the session bus was away, reads the session of every socket again in one query and closes those that ended (review of PR #51, finding 5)', async () => {
    const gone = new Set<string>();
    const OTHER = 'C'.repeat(43);
    const t = upgradeApp({
      gone,
      redeem: async (ticket) => (ticket === GOOD ? HOLDER : { ...HOLDER, userId: 'user-fixture-2', sessionId: 'session-fixture-3' }),
    });
    for (const ticket of [GOOD, OTHER]) await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`));
    const [mine, theirs] = [fakeWs(), fakeWs()];
    t.upgrades[0]!.events.onOpen!(new Event('open'), mine.ws);
    t.upgrades[1]!.events.onOpen!(new Event('open'), theirs.ws);
    // The other account signed out on another node while the bus was away: no message came.
    gone.add('session-fixture-3');
    await t.open.recheckSessions();
    expect(t.reads).toEqual([['session-fixture-1', 'session-fixture-3']]);
    expect([mine.state.closed, theirs.state.closed]).toEqual([undefined, 1008]);
  });

  it('never logs a ticket', async () => {
    const t = upgradeApp();
    const other = 'C'.repeat(43);
    await t.ask({ origin: 'https://elsewhere.example', ...offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${other}`) });
    await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${other}`));
    await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`));
    expect(t.lines.length).toBeGreaterThan(0);
    for (const line of t.lines) {
      expect(line).not.toContain(other);
      expect(line).not.toContain(GOOD);
    }
  });

  it('runs a session for the ticket\'s holder on the socket it opens', async () => {
    const t = upgradeApp();
    await t.ask(offer(SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${GOOD}`));
    const { events } = t.upgrades[0]!;
    const sent: string[] = [];
    let closed: number | undefined;
    const ws = { send: (text: string) => sent.push(text), close: (code?: number) => (closed = code) } as unknown as WSContext;
    events.onOpen!(new Event('open'), ws);
    await flush();
    expect(t.room.joined.map((conn) => [conn.userId, conn.handle])).toEqual([[HOLDER.userId, HOLDER.handle]]);
    events.onMessage!(new MessageEvent('message', { data: JSON.stringify({ id: 'p', t: 'ping', d: { t0: 3 } }) }), ws);
    expect(sent.map((text) => JSON.parse(text) as unknown)).toEqual([{ t: 'pong', re: 'p', now: T0, d: { t0: 3 } }]);
    events.onMessage!(new MessageEvent('message', { data: JSON.stringify({ id: 's', t: 'sync', d: {} }) }), ws);
    expect(t.room.commands).toEqual([{ id: 's', t: 'sync', d: {} }]);
    expect(t.open.count(HOLDER.userId, HOLDER.matchId)).toBe(1);
    events.onClose!(new Event('close') as CloseEvent, ws);
    await flush();
    expect(t.room.left).toHaveLength(1);
    expect(closed).toBeUndefined();
    expect(t.open.count(HOLDER.userId, HOLDER.matchId)).toBe(0);
  });
});

describe('liveness (T037)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes a socket that has sent nothing for 40 s with 1008, and the room hears that it left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    expect(LIVENESS_MS).toBe(40_000);
    const t = session();
    t.s.open();
    await vi.advanceTimersByTimeAsync(0);
    t.advance(39_999);
    await vi.advanceTimersByTimeAsync(39_999);
    expect(t.socket.closedWith).toBeNull();
    t.advance(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.socket.closedWith).toBe(1008);
    expect(t.room.left).toEqual([t.s]);
    expect(t.lines.some((line) => line.includes('"silent"'))).toBe(true);
  });

  it('counts from the last frame: a ping, or any frame, keeps the socket open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = session();
    t.s.open();
    for (let i = 0; i < 5; i += 1) {
      t.advance(30_000);
      await vi.advanceTimersByTimeAsync(30_000);
      t.frame({ id: `p${i}`, t: 'ping', d: { t0: i } });
    }
    expect(t.socket.closedWith).toBeNull();
    // A frame that is refused counts as a frame too: the client is there.
    t.advance(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    t.frame('not json');
    t.advance(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.socket.closedWith).toBeNull();
    t.advance(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.socket.closedWith).toBe(1008);
  });

  it('takes a shorter limit from a test server, and stops counting once the socket has closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = session({ livenessMs: 1_000 });
    t.s.open();
    t.advance(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.socket.closedWith).toBe(1008);

    const u = session();
    u.s.open();
    u.s.close(1000);
    u.advance(LIVENESS_MS * 2);
    await vi.advanceTimersByTimeAsync(LIVENESS_MS * 2);
    expect(u.socket.closedWith).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a graceful shutdown of the sockets (T046)', () => {
  function sockets() {
    const open = new OpenSockets({ lookup: async () => SESSION_ENDS, lookupMany: async () => new Map(), now: () => T0, log: () => {} });
    const opened = (n: number) => {
      const slot = open.reserve({ ...HOLDER, userId: `user-fixture-${n}` })!;
      const socket = new FakeSocket();
      const room = new FakeRoom();
      const s = new GatewaySession({ id: `s${n}`, holder: { ...HOLDER, userId: `user-fixture-${n}` }, room, socket, now: () => T0, log: () => {} });
      open.opened(slot, s);
      return { slot, socket, s, room };
    };
    return { open, opened };
  }

  it('closes every socket with 1012 and resolves once they have all closed, or after the wait', async () => {
    const { open, opened } = sockets();
    const one = opened(1);
    const two = opened(2);
    let done = false;
    const closing = open.closeAll(1012, 5_000).then(() => {
      done = true;
    });
    expect([one.socket.closedWith, two.socket.closedWith]).toEqual([1012, 1012]);
    expect([one.room.left, two.room.left]).toEqual([[one.s], [two.s]]);
    open.release(one.slot);
    await flush();
    expect(done).toBe(false);
    open.release(two.slot);
    await closing;
    expect(open.size).toBe(0);

    // A socket that opens afterwards is closed at once; one that never closes is waited for no longer than said.
    const late = opened(3);
    expect(late.socket.closedWith).toBe(1012);
    const started = Date.now();
    await open.closeAll(1012, 30);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
