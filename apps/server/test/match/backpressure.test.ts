import { ServerMessage, type ServerMessage as Message } from '@chosen8/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomCommand } from '../../src/match/room.ts';
import { DRAINED_BYTES, GatewaySession, MAX_BUFFERED_BYTES, type SocketLike } from '../../src/ws/match-gateway.ts';
import { harness, type FakeConnection, type Harness } from './fakes.ts';

// T035 (FR-020; contracts/realtime-protocol.md, section 7): a socket whose unsent data passes 1 MB
// once the match has started. A player's gets nothing more of the match until its data has gone
// out, then one `match.sync`; a spectator's is closed with 1013; nobody else is touched. The room is
// the real one over fakes; each socket is a fake whose unsent data the test sets. Identities are made up.

class FakeSocket implements SocketLike {
  readonly sent: Message[] = [];
  closedWith: number | null = null;
  buffered = 0;

  send(text: string): void {
    this.sent.push(ServerMessage.parse(JSON.parse(text)));
  }

  close(code: number): void {
    this.closedWith = code;
  }

  bufferedAmount(): number {
    return this.buffered;
  }

  of<T extends Message['t']>(t: T): Extract<Message, { t: T }>[] {
    return this.sent.filter((msg): msg is Extract<Message, { t: T }> => msg.t === t);
  }
}

interface Wired {
  readonly session: GatewaySession;
  readonly socket: FakeSocket;
}

/** u0 (seat 0) and u1 (seat 1) start a match over fake connections; then gateway sessions join. */
async function started(): Promise<{ h: Harness; a0: FakeConnection; b0: FakeConnection; wire(id: string, userId: string): Promise<Wired> }> {
  const h = harness({ seatCount: 2 });
  const a0 = h.conn('a0', 'u0', 'player-zero');
  const b0 = h.conn('b0', 'u1', 'player-one');
  await h.join(a0);
  await h.join(b0);
  await h.command(b0, 'lobby.seat', { seat: 1 });
  await h.command(a0, 'start');
  await h.flush();
  const wire = async (id: string, userId: string): Promise<Wired> => {
    const socket = new FakeSocket();
    const session = new GatewaySession({
      id,
      holder: { userId, handle: `handle-${userId}`, matchId: h.room.matchId, sessionId: `session-${id}`, sessionEndsAt: Number.MAX_SAFE_INTEGER },
      room: h.room,
      socket,
      now: () => h.now,
      log: (line) => h.lines.push(line),
    });
    session.open();
    await h.room.settled();
    return { session, socket };
  };
  return { h, a0, b0, wire };
}

const hand = (conn: FakeConnection): number[] => {
  const picture = conn.inbox.filter((msg) => msg.t === 'match.step' || msg.t === 'match.sync').at(-1)!;
  return (picture.d as { view: { hand: number[] } }).view.hand;
};

/** Both seats answer the open decision through their fake connections. */
async function round(h: Harness, a0: FakeConnection, b0: FakeConnection, n: number): Promise<void> {
  for (const conn of [a0, b0]) {
    await h.room.command(conn, { id: `r${n}-${conn.id}`, t: 'act', d: { step: n, action: { bid: Math.min(...hand(conn)) } } } as RoomCommand);
  }
  await h.room.settled();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('backpressure (T035)', () => {
  it("drops a player's match messages once its unsent data passes 1 MB, then sends one match.sync when it has gone out", async () => {
    const { h, a0, b0, wire } = await started();
    const a = await wire('a', 'u0');
    const b = await wire('b', 'u1');
    const s = await wire('s', 'u9');
    expect(a.socket.of('match.sync')).toHaveLength(1);

    // a's socket falls behind: the message that finds it over the limit still went, nothing after it does.
    a.socket.buffered = MAX_BUFFERED_BYTES + 1;
    await round(h, a0, b0, 0);
    const behindAt = a.socket.sent.length;
    expect(a.socket.sent.at(-1)!.t).toBe('match.locked');
    await round(h, a0, b0, 1);
    await round(h, a0, b0, 2);
    expect(a.socket.sent.length).toBe(behindAt);
    expect(a.socket.closedWith).toBeNull();
    expect(h.lines.some((line) => line.includes('"socket_behind"'))).toBe(true);

    // Its answers still go out while it is behind; the picture after a `sync` does not.
    a.session.frame(JSON.stringify({ id: 'while-behind', t: 'sync', d: {} }));
    await h.room.settled();
    expect(a.socket.sent.slice(behindAt).map((msg) => msg.t)).toEqual(['ack']);

    // Still more than 16 KB unsent: nothing yet.
    a.socket.buffered = DRAINED_BYTES + 1;
    await vi.advanceTimersByTimeAsync(500);
    await h.room.settled();
    expect(a.socket.sent.slice(behindAt).map((msg) => msg.t)).toEqual(['ack']);

    // Gone out: one match.sync, of the step now open, in place of everything dropped.
    a.socket.buffered = 0;
    await vi.advanceTimersByTimeAsync(150);
    await h.room.settled();
    const after = a.socket.sent.slice(behindAt);
    expect(after.map((msg) => msg.t)).toEqual(['ack', 'match.sync']);
    expect(after[1]).toMatchObject({ t: 'match.sync', d: { step: 3, you: { seat: 0 } } });
    expect(h.lines.some((line) => line.includes('"socket_resynced"'))).toBe(true);

    // And from then on it gets the match as everyone does.
    await round(h, a0, b0, 3);
    expect(a.socket.of('match.step').at(-1)!.d.step).toBe(4);

    // Nobody else was touched: every step went to b and to the spectator.
    expect(b.socket.of('match.step').map((msg) => msg.d.step)).toEqual([1, 2, 3, 4]);
    expect(s.socket.of('match.step').map((msg) => msg.d.step)).toEqual([1, 2, 3, 4]);
    expect([b.socket.closedWith, s.socket.closedWith]).toEqual([null, null]);
  });

  it("closes a spectator's socket with 1013 once its unsent data passes 1 MB; the players get every message", async () => {
    const { h, a0, b0, wire } = await started();
    const a = await wire('a', 'u0');
    const s = await wire('s', 'u9');
    const other = await wire('s2', 'u8');
    s.socket.buffered = MAX_BUFFERED_BYTES + 1;
    await round(h, a0, b0, 0);
    expect(s.socket.closedWith).toBe(1013);
    expect(s.session.closed).toBe(true);
    const seen = s.socket.sent.length;
    await round(h, a0, b0, 1);
    expect(s.socket.sent.length).toBe(seen);
    expect(a.socket.of('match.step').map((msg) => msg.d.step)).toEqual([1, 2]);
    expect(other.socket.of('match.step').map((msg) => msg.d.step)).toEqual([1, 2]);
    expect(other.socket.closedWith).toBeNull();
  });

  it('a player exactly at 1 MB is not behind; a waiting room is never held back', async () => {
    const { h, a0, b0, wire } = await started();
    const a = await wire('a', 'u0');
    a.socket.buffered = MAX_BUFFERED_BYTES;
    await round(h, a0, b0, 0);
    await round(h, a0, b0, 1);
    expect(a.socket.of('match.step').map((msg) => msg.d.step)).toEqual([1, 2]);

    const w = harness({ seatCount: 2 });
    const socket = new FakeSocket();
    socket.buffered = 10 * MAX_BUFFERED_BYTES;
    const session = new GatewaySession({
      id: 'w',
      holder: { userId: 'u5', handle: 'visitor', matchId: w.room.matchId, sessionId: 'session-w', sessionEndsAt: Number.MAX_SAFE_INTEGER },
      room: w.room,
      socket,
      now: () => w.now,
      log: () => {},
    });
    session.open();
    await w.room.settled();
    session.frame(JSON.stringify({ id: 'sit', t: 'lobby.seat', d: { seat: 1 } }));
    await w.room.settled();
    expect(socket.sent.map((msg) => msg.t)).toEqual(['lobby.state', 'ack', 'lobby.state']);
    expect(socket.closedWith).toBeNull();
  });
});
