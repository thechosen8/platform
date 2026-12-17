// T036: the client's side of reconnecting (contracts/realtime-protocol.md section 7; spec FR-018, FR-019).
import { TICKET_SUBPROTOCOL_PREFIX } from '@chosen8/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_MAX_MS, reconnectDelay } from '../../src/match/socket.ts';
import { harness, lobbyState, matchStep, matchSync, refusal, ticket } from './fakes.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the reconnect delays (FR-019)', () => {
  it('are 0.5 s doubling to 10 s before the variation', () => {
    const bases = [0, 1, 2, 3, 4, 5, 6, 30].map((attempt) => reconnectDelay(attempt, 0.5));
    expect(bases).toEqual([500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000]);
  });

  it('are each varied by ±50%: from half the base to one and a half times it', () => {
    expect(reconnectDelay(0, 0)).toBe(250);
    expect(reconnectDelay(0, 0.999999)).toBe(750);
    expect(reconnectDelay(2, 0)).toBe(1_000);
    expect(reconnectDelay(2, 0.25)).toBe(1_500);
    expect(reconnectDelay(2, 0.999999)).toBe(3_000);
    // The variation is real: two draws give two delays.
    expect(reconnectDelay(3, 0.1)).not.toBe(reconnectDelay(3, 0.9));
  });

  it('are never longer than 10 s, variation included', () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      for (const random of [0, 0.25, 0.5, 0.75, 0.999999]) {
        const delay = reconnectDelay(attempt, random);
        expect(delay).toBeLessThanOrEqual(RECONNECT_MAX_MS);
        expect(delay).toBeGreaterThanOrEqual(250);
      }
    }
    expect(reconnectDelay(5, 0.999999)).toBe(10_000);
    expect(reconnectDelay(5, 0)).toBe(5_000);
  });
});

describe('reconnecting', () => {
  it('connects again by itself after the delay, with the state "reconnecting" in between', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 3 }) });
    first.drop(1006);
    expect(h.connection.get().status).toBe('reconnecting');
    // What it held stays on the screen meanwhile.
    expect(h.connection.get().match?.step).toBe(3);

    await vi.advanceTimersByTimeAsync(499);
    expect(h.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.requests).toHaveLength(2);
    expect(h.sockets).toHaveLength(2);
    expect(h.connection.get().status).toBe('reconnecting');
    h.socket().accept();
    expect(h.connection.get().status).toBe('open');
  });

  it('asks connect for a new ticket for every attempt and never offers an old one', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    first.drop();
    await vi.advanceTimersByTimeAsync(500);
    h.socket().drop();   // refused before the upgrade: this node does not hold the match
    await vi.advanceTimersByTimeAsync(1_000);
    h.socket().accept();

    expect(h.requests).toHaveLength(3);
    expect(h.sockets.map((socket) => socket.protocols[1])).toEqual([1, 2, 3].map((n) => `${TICKET_SUBPROTOCOL_PREFIX}${ticket(n)}`));
  });

  it('waits 0.5 s, 1 s, 2 s, 4 s, 8 s, then 10 s between attempts that fail, each varied by the random source', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    for (let n = 0; n < 8; n++) h.answers.push(new Error('offline'));
    first.drop();

    const waits: number[] = [];
    for (let n = 0; n < 8; n++) {
      const before = h.requests.length;
      let waited = 0;
      while (h.requests.length === before) {
        await vi.advanceTimersByTimeAsync(50);
        waited += 50;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000]);

    // The same with the random source at its two ends: half and one and a half times, capped at 10 s.
    const low = harness();
    low.randoms[0] = 0;
    const lowFirst = await low.open();
    low.answers.push(new Error('offline'));
    lowFirst.drop();
    await vi.advanceTimersByTimeAsync(249);
    expect(low.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(low.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(low.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(low.requests).toHaveLength(3);
  });

  it('starts the delays over once a connection has shown a picture', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    h.answers.push(new Error('offline'), new Error('offline'));
    first.drop();
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000);
    expect(h.requests).toHaveLength(4);
    h.socket().accept();
    h.socket().push({ t: 'lobby.state', d: lobbyState() });
    h.socket().drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.requests).toHaveLength(5);
  });

  it('tries again later when connect is limited or the server is down, and stops when the match is over', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    h.answers.push(refusal(429, 'RATE_LIMITED'), refusal(503, 'INTERNAL'), refusal(409, 'MATCH_OVER'));
    first.drop(1012);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.connection.get().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.connection.get().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.connection.get()).toMatchObject({ status: 'closed', closed: 'match-over' });
    expect(h.sockets).toHaveLength(1);
  });

  it('does not reconnect after stop', async () => {
    const h = harness();
    const first = await h.open();
    first.drop();
    h.connection.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.requests).toHaveLength(1);
  });

  it('gives up a socket whose ping got no pong within the interval, and connects again', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.closedByClient).not.toBeNull();
    expect(h.connection.get().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(500);
    expect(h.sockets).toHaveLength(2);
  });
});

describe('resending (FR-018)', () => {
  it('sends every unanswered command again with the same id, in the order given, and settles each on its answer', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    const acted = h.connection.act({ bid: 11 });
    const chatted = h.connection.chat('gl');
    const answered = h.connection.chat('wp');
    const [gl, wp] = first.of('chat.send');
    const act = first.of('act')[0]!;
    first.ack(wp!.id);
    expect(await answered).toEqual({ ok: true });
    first.drop();

    await vi.advanceTimersByTimeAsync(500);
    const second = h.socket();
    expect(second.sent).toEqual([]);   // nothing before the socket is open
    second.accept();
    const again = second.sent.filter((frame) => frame.t !== 'ping');
    expect(again).toEqual([act, gl]);   // the same frames, ids included; the answered one is not sent again

    second.ack(act.id);
    second.ack(gl!.id);
    expect(await acted).toEqual({ ok: true });
    expect(await chatted).toEqual({ ok: true });

    // Answered now: a third connection sends none of them.
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: { bid: 11 } }) });
    second.drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.sockets).toHaveLength(3);
    h.socket().accept();
    expect(h.socket().sent.filter((frame) => frame.t !== 'ping')).toEqual([]);
  });

  it('sends a command given while the socket was down once it is back', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    first.drop();
    const acted = h.connection.act({ bid: 2 });
    await vi.advanceTimersByTimeAsync(500);
    h.socket().accept();
    const [act] = h.socket().of('act');
    expect(act!.d).toEqual({ step: 5, action: { bid: 2 } });
    h.socket().ack(act!.id);
    expect(await acted).toEqual({ ok: true });
  });

  it('does not send a sync or a ping again: the new connection gets the picture and pings anew', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    first.push(matchStep(9));
    const oldPing = first.of('ping')[0]!.id;
    const oldSync = first.of('sync')[0]!.id;
    first.drop();
    await vi.advanceTimersByTimeAsync(500);
    h.socket().accept();
    const ids = h.socket().sent.map((frame) => frame.id);
    expect(ids).not.toContain(oldPing);
    expect(ids).not.toContain(oldSync);
    expect(h.socket().of('ping')).toHaveLength(1);
    expect(h.socket().of('sync')).toHaveLength(0);

    // A gap on the new connection asks sync again: the lost one does not block it.
    h.socket().push(matchStep(12));
    expect(h.socket().of('sync')).toHaveLength(1);
  });

  it('sends an acknowledged act again, with the same id, when match.sync shows mine: null for the same step', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    const acted = h.connection.act({ bid: 11 });
    const act = first.of('act')[0]!;
    first.ack(act.id);
    expect(await acted).toEqual({ ok: true });

    // The server restarts: the socket closes with 1012 and the new picture has lost the submission.
    first.drop(1012);
    await vi.advanceTimersByTimeAsync(500);
    const second = h.socket();
    second.accept();
    expect(second.of('act')).toHaveLength(0);   // answered: not resent just for reconnecting
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(second.of('act')).toEqual([act]);

    second.ack(act.id);
    expect(h.connection.get().match?.mine).toEqual({ bid: 11 });

    // Shown again without the submission before the answer came: not sent twice on one connection.
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: { bid: 11 } }) });
    expect(second.of('act')).toHaveLength(1);
  });

  it('does not send it again when the picture still holds it, or when the step has moved on', async () => {
    const held = harness();
    const a = await held.open();
    a.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    void held.connection.act({ bid: 11 });
    a.ack(a.of('act')[0]!.id);
    a.push({ t: 'match.sync', d: matchSync({ step: 5, mine: { bid: 11 }, locked: [0] }) });
    expect(a.of('act')).toHaveLength(1);

    const moved = harness();
    const b = await moved.open();
    b.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    void moved.connection.act({ bid: 11 });
    b.ack(b.of('act')[0]!.id);
    b.push({ t: 'match.sync', d: matchSync({ step: 6, mine: null }) });
    b.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });   // cannot happen; even so, nothing is resent
    expect(b.of('act')).toHaveLength(1);
  });

  it('stops resending when the server refuses the act it sent again', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    void h.connection.act({ bid: 11 });
    const act = socket.of('act')[0]!;
    socket.ack(act.id);
    socket.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(socket.of('act')).toHaveLength(2);
    socket.push({ t: 'err', re: act.id, d: { code: 'SEAT_NOT_CONTROLLED', message: 'fixture' } });
    socket.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(socket.of('act')).toHaveLength(2);
  });
});
