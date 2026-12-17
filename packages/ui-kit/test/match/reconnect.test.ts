// T036: the client's side of reconnecting (contracts/realtime-protocol.md section 7; spec FR-018, FR-019).
import { MAX_FRAME_BYTES, TICKET_SUBPROTOCOL_PREFIX } from '@chosen8/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_AFTER_1013_MS, RECONNECT_FIRST_MS, RECONNECT_MAX_MS, reconnectDelay, retryAfterMs } from '../../src/match/socket.ts';
import { MATCH_ID, SERVER_NOW, harness, lobbyState, matchStep, matchSync, refusal, ticket } from './fakes.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The first delay with the harness's random source at its middle (0.5): the middle of [0.5 s, 0.75 s]. */
const FIRST = 625;
const ALMOST_ONE = 0.999999;

describe('the reconnect delays (section 7, FR-019)', () => {
  it('are drawn from [max(0.5 s, b/2), min(10 s, 1.5·b)] for a base b of 0.5 s that doubles up to 10 s', () => {
    const bounds = [0, 1, 2, 3, 4, 5, 6, 30].map((attempt) => [reconnectDelay(attempt, 0), reconnectDelay(attempt, ALMOST_ONE)]);
    expect(bounds).toEqual([
      [500, 750], [500, 1_500], [1_000, 3_000], [2_000, 6_000], [4_000, 10_000], [5_000, 10_000], [5_000, 10_000], [5_000, 10_000],
    ]);
  });

  it('are never shorter than 0.5 s: the first one is not a quarter of a second', () => {
    expect(reconnectDelay(0, 0)).toBe(RECONNECT_FIRST_MS);
    expect(reconnectDelay(1, 0)).toBe(RECONNECT_FIRST_MS);
    for (let attempt = 0; attempt < 40; attempt++) {
      for (const random of [0, 0.25, 0.5, 0.75, ALMOST_ONE]) {
        expect(reconnectDelay(attempt, random)).toBeGreaterThanOrEqual(RECONNECT_FIRST_MS);
        expect(reconnectDelay(attempt, random)).toBeLessThanOrEqual(RECONNECT_MAX_MS);
      }
    }
  });

  it('are uniform between the bounds: the capped ones are spread out, not piled up at 10 s', () => {
    expect(reconnectDelay(0, 0.5)).toBe(FIRST);
    expect(reconnectDelay(2, 0.25)).toBe(1_500);
    expect(reconnectDelay(5, 0.5)).toBe(7_500);
    expect(reconnectDelay(5, 0.9)).toBe(9_500);
    expect(reconnectDelay(4, 0.9)).toBe(9_400);
    // The variation is real: two draws give two delays.
    expect(reconnectDelay(3, 0.1)).not.toBe(reconnectDelay(3, 0.9));
  });

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterMs('7', SERVER_NOW)).toBe(7_000);
    expect(retryAfterMs(' 0 ', SERVER_NOW)).toBe(0);
    expect(retryAfterMs(new Date(SERVER_NOW + 12_000).toUTCString(), SERVER_NOW)).toBe(12_000);
    expect(retryAfterMs(new Date(SERVER_NOW - 12_000).toUTCString(), SERVER_NOW)).toBe(0);
    expect(retryAfterMs('soon', SERVER_NOW)).toBeNull();
    expect(retryAfterMs(null, SERVER_NOW)).toBeNull();
    expect(retryAfterMs(undefined, SERVER_NOW)).toBeNull();
  });
});

/** Waits in steps of 25 ms until the client asks `connect` again; says how long that took. */
async function untilNextRequest(h: ReturnType<typeof harness>): Promise<number> {
  const before = h.requests.length;
  let waited = 0;
  while (h.requests.length === before && waited < 120_000) {
    await vi.advanceTimersByTimeAsync(25);
    waited += 25;
  }
  return waited;
}

describe('reconnecting', () => {
  it('connects again by itself after the delay, with the state "reconnecting" in between', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 3 }) });
    first.drop(1006);
    expect(h.connection.get().status).toBe('reconnecting');
    // What it held stays on the screen meanwhile.
    expect(h.connection.get().match?.step).toBe(3);

    await vi.advanceTimersByTimeAsync(FIRST - 1);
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
    await vi.advanceTimersByTimeAsync(FIRST);
    h.socket().drop();   // refused before the upgrade: this node does not hold the match
    await vi.advanceTimersByTimeAsync(1_000);
    h.socket().accept();

    expect(h.requests).toHaveLength(3);
    expect(h.sockets.map((socket) => socket.protocols[1])).toEqual([1, 2, 3].map((n) => `${TICKET_SUBPROTOCOL_PREFIX}${ticket(n)}`));
  });

  it('waits longer between attempts that fail, each delay drawn by the random source, never under 0.5 s or over 10 s', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    for (let n = 0; n < 8; n++) h.answers.push(new Error('offline'));
    first.drop();
    const waits: number[] = [];
    for (let n = 0; n < 8; n++) waits.push(await untilNextRequest(h));
    expect(waits).toEqual([625, 1_000, 2_000, 4_000, 7_000, 7_500, 7_500, 7_500]);

    // The random source at its low end: 0.5 s, 0.5 s, 1 s. Never a quarter of a second.
    const low = harness();
    low.randoms[0] = 0;
    const lowFirst = await low.open();
    for (let n = 0; n < 3; n++) low.answers.push(new Error('offline'));
    lowFirst.drop();
    expect([await untilNextRequest(low), await untilNextRequest(low), await untilNextRequest(low)]).toEqual([500, 500, 1_000]);

    // At its high end: 0.75 s, 1.5 s, 3 s, 6 s, then 10 s and no more.
    const high = harness();
    high.randoms[0] = ALMOST_ONE;
    const highFirst = await high.open();
    for (let n = 0; n < 6; n++) high.answers.push(new Error('offline'));
    highFirst.drop();
    const highWaits: number[] = [];
    for (let n = 0; n < 6; n++) highWaits.push(await untilNextRequest(high));
    expect(highWaits).toEqual([750, 1_500, 3_000, 6_000, 10_000, 10_000]);
  });

  it('starts the delays over only after a connection stayed open 10 s, not when a picture arrives', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    h.answers.push(new Error('offline'), new Error('offline'));
    first.drop();
    expect([await untilNextRequest(h), await untilNextRequest(h), await untilNextRequest(h)]).toEqual([625, 1_000, 2_000]);

    // Open, shown a picture, and lost again within 10 s: the delays go on where they were.
    h.socket().accept();
    h.socket().push({ t: 'lobby.state', d: lobbyState() });
    h.socket().push({ t: 'match.sync', d: matchSync() });
    await vi.advanceTimersByTimeAsync(9_975);
    h.socket().drop();
    expect(await untilNextRequest(h)).toBe(4_000);

    // Open for 10 s: the next loss starts at the first delay again.
    h.socket().accept();
    await vi.advanceTimersByTimeAsync(10_000);
    h.socket().drop();
    expect(await untilNextRequest(h)).toBe(FIRST);
  });

  it('waits at least 5 s after close code 1013, every time, whatever the picture showed', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    await vi.advanceTimersByTimeAsync(15_000);   // long open: the base delay is the first one
    first.drop(1013);
    expect(h.connection.get().status).toBe('reconnecting');
    expect(await untilNextRequest(h)).toBe(RECONNECT_AFTER_1013_MS);

    // A lagging spectator that is closed again right after its picture does not come back any faster.
    for (let n = 0; n < 3; n++) {
      h.socket().accept();
      h.socket().push({ t: 'match.sync', d: matchSync() });
      h.socket().drop(1013);
      expect(await untilNextRequest(h)).toBeGreaterThanOrEqual(RECONNECT_AFTER_1013_MS);
    }
    // Another close code keeps the client's own delay.
    h.socket().accept();
    await vi.advanceTimersByTimeAsync(10_000);
    h.socket().drop(1012);
    expect(await untilNextRequest(h)).toBe(FIRST);
  });

  it('honours Retry-After on a 429 from connect, and keeps its own delay when that is longer or none is named', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    const limited = (value: string | null) => ({ ...refusal(429, 'RATE_LIMITED'), headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? value : null) } });
    h.answers.push(limited('7'), limited(null), limited('1'), refusal(429, 'RATE_LIMITED'));
    first.drop(1012);
    expect(await untilNextRequest(h)).toBe(FIRST);
    expect(await untilNextRequest(h)).toBe(7_000);    // the server's wait, longer than the client's 1 s
    expect(await untilNextRequest(h)).toBe(2_000);    // none named: the client's own
    expect(await untilNextRequest(h)).toBe(4_000);    // a shorter one does not shorten the client's own
    expect(await untilNextRequest(h)).toBe(7_000);    // an answer without headers: the client's own
    expect(h.connection.get().status).toBe('reconnecting');
  });

  it('tries again later when the server is down, and stops when the match is over', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    h.answers.push(refusal(503, 'INTERNAL'), refusal(409, 'MATCH_OVER'));
    first.drop(1012);
    await untilNextRequest(h);
    expect(h.connection.get().status).toBe('reconnecting');
    await untilNextRequest(h);
    expect(h.connection.get()).toMatchObject({ status: 'closed', closed: 'match-over' });
    expect(h.sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reconnect after stop, and leaves no timer behind', async () => {
    const h = harness();
    const first = await h.open();
    expect(vi.getTimerCount()).toBeGreaterThan(0);   // the ping and the 10 s of staying open
    first.drop();
    expect(vi.getTimerCount()).toBe(1);              // the reconnect
    h.connection.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.requests).toHaveLength(1);

    // Stopped while open: the ping's timer goes too.
    const open = harness();
    await open.open();
    open.connection.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind when the connection ends by itself', async () => {
    // The match ended and the server closed the socket.
    const ended = harness();
    const a = await ended.open();
    a.push({ t: 'match.sync', d: matchSync() });
    a.push({ t: 'match.end', d: { end: 'aborted', reason: 'never-started' } });
    a.drop(1000);
    expect(ended.connection.get()).toMatchObject({ status: 'closed', closed: 'match-ended' });
    expect(vi.getTimerCount()).toBe(0);

    // The room closed.
    const closed = harness();
    const b = await closed.open();
    b.push({ t: 'lobby.state', d: lobbyState() });
    b.push({ t: 'lobby.closed', d: { reason: 'idle' } });
    b.drop(1000);
    expect(closed.connection.get()).toMatchObject({ status: 'closed', closed: 'lobby-closed' });
    expect(vi.getTimerCount()).toBe(0);

    // `connect` gave a final answer while the client waited to try again.
    const refused = harness();
    const c = await refused.open();
    refused.answers.push(refusal(404, 'NOT_FOUND'));
    c.drop();
    await untilNextRequest(refused);
    expect(refused.connection.get()).toMatchObject({ status: 'closed', closed: 'not-found' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('liveness (section 7)', () => {
  it('gives up a connection whose ping had no pong or err within 20 s, and connects again', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync() });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(first.closedByClient).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(first.closedByClient).not.toBeNull();
    expect(h.connection.get().status).toBe('reconnecting');
    // It was open 20 s, so the first delay applies.
    expect(await untilNextRequest(h)).toBe(FIRST);
    expect(h.sockets).toHaveLength(2);
  });

  it('keeps a connection whose ping was answered by an err: a refused ping is an answer', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'err', re: first.of('ping')[0]!.id, d: { code: 'RATE_LIMITED', message: 'fixture', detail: { retryAfterMs: 50 } } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.closedByClient).toBeNull();
    expect(h.connection.get().status).toBe('open');
    expect(first.of('ping')).toHaveLength(2);
    // It gave no clock sample.
    expect(h.connection.get().offsetMs).toBe(0);
  });

  it('keeps a connection whose pong it cannot read, and takes no clock sample from it', async () => {
    const h = harness();
    const first = await h.open();
    first.pushRaw(JSON.stringify({ t: 'pong', re: first.of('ping')[0]!.id, now: 'later', d: { t0: 'then', extra: true } }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.closedByClient).toBeNull();
    expect(first.of('ping')).toHaveLength(2);
    expect(h.connection.get().offsetMs).toBe(0);
  });

  it('starts the clock estimate over when the next ticket is for another node', async () => {
    const h = harness();
    const first = await h.open();
    // Node a's clock is 4 s ahead of the device.
    first.push({ t: 'pong', re: first.of('ping')[0]!.id, now: SERVER_NOW + 4_000, d: { t0: SERVER_NOW } });
    expect(h.connection.get().offsetMs).toBe(4_000);

    // The same node again: the estimate stays, and a message's `now` does not replace it.
    first.drop(1012);
    await untilNextRequest(h);
    h.socket().accept();
    h.socket().push({ t: 'match.sync', now: SERVER_NOW - 9_000, d: matchSync() });
    expect(h.connection.get().offsetMs).toBe(4_000);

    // Node b, whose clock is 1 s behind: the first message gives the new guess, the pong the sample.
    h.answers.push({ status: 200, json: () => Promise.resolve({ url: `wss://play.example.test/ws/m/b/${MATCH_ID}`, ticket: ticket(900), expiresAt: SERVER_NOW + 30_000 }) });
    h.socket().drop(1012);
    await untilNextRequest(h);
    const third = h.socket();
    expect(third.url).toContain('/ws/m/b/');
    third.accept();
    third.push({ t: 'match.sync', now: SERVER_NOW - 1_000, d: matchSync() });
    expect(h.connection.get().offsetMs).toBe(-1_000);
    third.push({ t: 'pong', re: third.of('ping')[0]!.id, now: SERVER_NOW - 1_000, d: { t0: SERVER_NOW } });
    expect(h.connection.get().offsetMs).toBe(-1_000);
  });
});

describe('resending (FR-018)', () => {
  it('sends every unanswered command again with the same id, in the order given, and settles each on its answer', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'lobby.state', d: lobbyState() });
    const moved = h.connection.seat(2);
    const added = h.connection.bot(1, 'random');
    const answered = h.connection.settings({ clockPreset: 'fast' });
    const seat = first.of('lobby.seat')[0]!;
    const bot = first.of('lobby.bot')[0]!;
    first.ack(first.of('lobby.settings')[0]!.id);
    expect(await answered).toEqual({ ok: true });
    first.drop();

    await vi.advanceTimersByTimeAsync(FIRST);
    const second = h.socket();
    expect(second.sent).toEqual([]);   // nothing before the socket is open
    second.accept();
    const again = second.sent.filter((frame) => frame.t !== 'ping');
    expect(again).toEqual([seat, bot]);   // the same frames, ids included; the answered one is not sent again

    second.ack(seat.id);
    second.ack(bot.id);
    expect(await moved).toEqual({ ok: true });
    expect(await added).toEqual({ ok: true });

    // Answered now: a third connection sends none of them.
    second.drop();
    await untilNextRequest(h);
    expect(h.sockets).toHaveLength(3);
    h.socket().accept();
    expect(h.socket().sent.filter((frame) => frame.t !== 'ping')).toEqual([]);
  });

  it('never sends chat again: a chat without an answer when the socket is lost counts as not sent', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    const acted = h.connection.act({ bid: 11 });
    const chatted = h.connection.chat('gl');
    expect(first.of('chat.send')).toHaveLength(1);
    first.drop();
    expect(await chatted).toEqual({ ok: false, code: 'DISCONNECTED', local: true });

    // While the socket is down chat is not kept for later either.
    expect(await h.connection.chat('wp')).toEqual({ ok: false, code: 'DISCONNECTED', local: true });

    await vi.advanceTimersByTimeAsync(FIRST);
    const second = h.socket();
    second.accept();
    expect(second.of('chat.send')).toEqual([]);
    expect(second.of('act')).toEqual(first.of('act'));   // the act does go out again
    second.ack(second.of('act')[0]!.id);
    expect(await acted).toEqual({ ok: true });

    // On an open socket chat works as before.
    void h.connection.chat('thanks');
    expect(second.of('chat.send').map((frame) => frame.d.phrase)).toEqual(['thanks']);
  });

  it('sends a command given while the socket was down once it is back', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    first.drop();
    const acted = h.connection.act({ bid: 2 });
    await vi.advanceTimersByTimeAsync(FIRST);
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
    await vi.advanceTimersByTimeAsync(FIRST);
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

  it('never sends a frame over the 16 KB limit: the command is settled with a local error', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    expect(await h.connection.act({ note: 'x'.repeat(MAX_FRAME_BYTES) })).toEqual({ ok: false, code: 'TOO_LARGE', local: true });
    // Bytes count, not characters: 6,000 three-byte characters are over the limit.
    expect(await h.connection.act({ note: '\u20ac'.repeat(6_000) })).toEqual({ ok: false, code: 'TOO_LARGE', local: true });
    expect(socket.of('act')).toHaveLength(0);
    // Just under it goes out.
    void h.connection.act({ note: 'x'.repeat(MAX_FRAME_BYTES - 200) });
    expect(socket.of('act')).toHaveLength(1);
  });

  it('settles the command a 1009 close answered with a local error and does not send it again', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    const resigned = h.connection.resign();
    const acted = h.connection.act({ note: 'x'.repeat(9_000) });   // a server with a smaller limit closes on this one
    first.drop(1009);
    expect(await acted).toEqual({ ok: false, code: 'TOO_LARGE', local: true });

    await untilNextRequest(h);
    const second = h.socket();
    second.accept();
    // The other unanswered command goes out again; the one that closed the connection does not.
    expect(second.sent.filter((frame) => frame.t !== 'ping')).toEqual(first.of('resign'));
    second.ack(second.of('resign')[0]!.id);
    expect(await resigned).toEqual({ ok: true });
    // Nor is it restored as this seat's answer later.
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(second.of('act')).toHaveLength(0);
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
    await vi.advanceTimersByTimeAsync(FIRST);
    const second = h.socket();
    second.accept();
    expect(second.of('act')).toHaveLength(0);   // answered: not resent just for reconnecting
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(second.of('act')).toEqual([act]);

    // The picture comes again, still without it, before the answer: it is not sent a second time.
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(second.of('act')).toHaveLength(1);

    second.ack(act.id);
    expect(h.connection.get().match?.mine).toEqual({ bid: 11 });
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: { bid: 11 } }) });
    expect(second.of('act')).toHaveLength(1);
  });

  it('keeps the acknowledged answer when a change to it is refused, and restores that one after a restart', async () => {
    const h = harness();
    const first = await h.open();
    first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
    void h.connection.act({ bid: 11 });
    const [kept] = first.of('act');
    first.ack(kept!.id);
    // A second answer to the revisable decision, which the game refuses.
    const changed = h.connection.act({ bid: 99 });
    const refusedAct = first.of('act')[1]!;
    first.push({ t: 'err', re: refusedAct.id, d: { code: 'ILLEGAL', message: 'fixture', reason: 'not-in-hand' } });
    expect(await changed).toMatchObject({ ok: false, code: 'ILLEGAL' });
    expect(h.connection.get().match?.mine).toEqual({ bid: 11 });

    first.drop(1012);
    await untilNextRequest(h);
    const second = h.socket();
    second.accept();
    second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(second.of('act')).toEqual([kept]);
  });

  it('restores the acknowledged answer only once the change in flight is refused, and not at all when it is accepted', async () => {
    const lost = async () => {
      const h = harness();
      const first = await h.open();
      first.push({ t: 'match.sync', d: matchSync({ step: 5 }) });
      void h.connection.act({ bid: 11 });
      const kept = first.of('act')[0]!;
      first.ack(kept.id);
      const changed = h.connection.act({ bid: 12 });
      const flight = first.of('act')[1]!;
      first.drop(1012);   // the change has no answer yet
      await untilNextRequest(h);
      const second = h.socket();
      second.accept();
      expect(second.of('act')).toEqual([flight]);   // unanswered: sent again as it was
      second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
      // The older answer is not sent after the newer one: it would replace it.
      expect(second.of('act')).toEqual([flight]);
      return { h, second, kept, flight, changed };
    };

    const refusedCase = await lost();
    refusedCase.second.push({ t: 'err', re: refusedCase.flight.id, d: { code: 'ILLEGAL', message: 'fixture' } });
    expect(await refusedCase.changed).toMatchObject({ ok: false, code: 'ILLEGAL' });
    expect(refusedCase.second.of('act')).toEqual([refusedCase.flight, refusedCase.kept]);

    const acceptedCase = await lost();
    acceptedCase.second.ack(acceptedCase.flight.id);
    expect(await acceptedCase.changed).toEqual({ ok: true });
    expect(acceptedCase.second.of('act')).toEqual([acceptedCase.flight]);
    expect(acceptedCase.h.connection.get().match?.mine).toEqual({ bid: 12 });
    // From now on the change is the answer that would be restored.
    acceptedCase.second.push({ t: 'match.sync', d: matchSync({ step: 5, mine: null }) });
    expect(acceptedCase.second.of('act')).toEqual([acceptedCase.flight, acceptedCase.flight]);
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
