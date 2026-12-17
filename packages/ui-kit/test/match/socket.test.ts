// T016: the client connection against a fake socket and a fake `connect` route
// (contracts/realtime-protocol.md sections 2 to 5 and 7).
import { ClientMessage, QUICK_PHRASES, SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX } from '@chosen8/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_LINES } from '../../src/match/socket.ts';
import type { CommandResult, MatchConnectionState } from '../../src/match/socket.ts';
import { HOST, MATCH_ID, SERVER_NOW, SPECTATOR, harness, lobbyState, matchStep, matchSync, refusal, ticket } from './fakes.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The result of a command once it has one, or 'waiting'. */
async function outcomeOf(command: Promise<CommandResult>): Promise<CommandResult | 'waiting'> {
  return Promise.race([command, Promise.resolve('waiting' as const)]);
}

describe('connecting (section 2)', () => {
  it('asks connect for a ticket with POST and the session cookie, then offers both subprotocols', async () => {
    const h = harness();
    expect(h.connection.get().status).toBe('idle');
    h.connection.start();
    expect(h.connection.get().status).toBe('connecting');
    await h.settle();

    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.url).toBe(`/api/matches/${MATCH_ID}/connect`);
    expect(h.requests[0]!.init.method).toBe('POST');
    expect(h.requests[0]!.init.credentials).toBe('include');
    expect(h.requests[0]!.init.headers['authorization']).toBeUndefined();

    expect(h.sockets).toHaveLength(1);
    expect(h.socket().url).toBe(`wss://play.example.test/ws/m/a/${MATCH_ID}`);
    expect(h.socket().protocols).toEqual([SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket(1)}`]);
    expect(h.connection.get().status).toBe('connecting');

    h.socket().accept();
    expect(h.connection.get().status).toBe('open');
  });

  it('keeps the ticket out of the address, and a session token out of the socket', async () => {
    const h = harness({ token: 'fixture-session-token', apiBase: 'https://api.example.test' });
    await h.open();
    expect(h.requests[0]!.url).toBe(`https://api.example.test/api/matches/${MATCH_ID}/connect`);
    expect(h.requests[0]!.init.headers['authorization']).toBe('Bearer fixture-session-token');
    expect(h.socket().url).not.toContain(ticket(1));
    expect(h.socket().url).not.toContain('fixture-session-token');
    expect(h.socket().protocols.join(' ')).not.toContain('fixture-session-token');
  });

  it('a second start changes nothing', async () => {
    const h = harness();
    h.connection.start();
    h.connection.start();
    await h.settle();
    expect(h.requests).toHaveLength(1);
  });

  for (const [status, code, reason] of [
    [401, 'UNAUTHENTICATED', 'unauthenticated'],
    [403, 'SPECTATORS_OFF', 'spectators-off'],
    [403, 'ORIGIN_NOT_ALLOWED', 'refused'],
    [404, 'MATCH_NOT_FOUND', 'not-found'],
    [409, 'MATCH_OVER', 'match-over'],
  ] as const) {
    it(`stops for good when connect answers ${status} ${code}`, async () => {
      const h = harness();
      h.answers.push(refusal(status, code));
      h.connection.start();
      await h.settle();
      expect(h.connection.get()).toMatchObject({ status: 'closed', closed: reason });
      expect(h.sockets).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.requests).toHaveLength(1);
    });
  }

  it('closes a socket on which the server selected another subprotocol', async () => {
    const h = harness();
    h.connection.start();
    await h.settle();
    h.socket().accept('chosen8.match.v2');
    expect(h.socket().closedByClient).not.toBeNull();
    expect(h.connection.get().status).not.toBe('open');
  });
});

describe('commands (section 3)', () => {
  it('gives every command its own id of 1 to 64 characters, in a frame the protocol accepts', async () => {
    const h = harness({ makeId: undefined as never });
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    void h.connection.seat(2);
    void h.connection.leave();
    void h.connection.bot(1, 'random');
    void h.connection.bot(1, null);
    void h.connection.remove('user_fixture_bryn');
    void h.connection.settings({ spectatorsAllowed: false });
    void h.connection.startMatch();
    void h.connection.sync();
    void h.connection.chat('gl');

    const ids = socket.sent.map((frame) => frame.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const frame of socket.sent) {
      expect(frame.id.length).toBeGreaterThanOrEqual(1);
      expect(frame.id.length).toBeLessThanOrEqual(64);
      expect(ClientMessage.safeParse(frame).success, frame.t).toBe(true);
    }
    expect(socket.sent.map((frame) => frame.t)).toEqual([
      'ping', 'lobby.seat', 'lobby.leave', 'lobby.bot', 'lobby.bot', 'lobby.remove', 'lobby.settings', 'start', 'sync', 'chat.send',
    ]);
    expect(socket.of('lobby.bot').map((frame) => frame.d)).toEqual([{ seat: 1, botId: 'random' }, { seat: 1, botId: null }]);
  });

  it('settles a command on the ack that names it, and on no other', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const first = h.connection.seat(2);
    const second = h.connection.leave();
    const [seat] = socket.of('lobby.seat');
    const [leave] = socket.of('lobby.leave');

    socket.ack('someone-elses-command');
    expect(await outcomeOf(first)).toBe('waiting');
    expect(await outcomeOf(second)).toBe('waiting');

    socket.ack(leave!.id);
    expect(await outcomeOf(first)).toBe('waiting');
    expect(await outcomeOf(second)).toEqual({ ok: true });

    socket.ack(seat!.id);
    expect(await outcomeOf(first)).toEqual({ ok: true });
  });

  it('settles a command on its err, with the code and what the server said', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const asked = h.connection.seat(1);
    const error = { code: 'SEAT_TAKEN' as const, message: 'Seat 1 is taken.' };
    socket.push({ t: 'err', re: socket.of('lobby.seat')[0]!.id, d: error });
    expect(await asked).toEqual({ ok: false, code: 'SEAT_TAKEN', local: false, error });
  });

  it('ignores an err without re, a frame that is not JSON and a message it does not know', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const before = h.connection.get();
    const asked = h.connection.seat(2);
    socket.push({ t: 'err', d: { code: 'BAD_MESSAGE', message: 'fixture' } });
    socket.pushRaw('{not json');
    socket.pushRaw(new Uint8Array([1, 2, 3]));
    socket.pushRaw(JSON.stringify({ t: 'match.future', now: SERVER_NOW, d: { anything: 1 } }));
    socket.pushRaw(JSON.stringify({ t: 'lobby.state', now: SERVER_NOW, d: { code: 'K7M2QX' } }));
    expect(await outcomeOf(asked)).toBe('waiting');
    expect(h.connection.get()).toBe(before);
  });

  it('settles a command on an err it cannot read: a code added later, a message that is too long, a detail of another shape', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const later = h.connection.seat(1);
    const long = h.connection.seat(2);
    const odd = h.connection.leave();
    const bare = h.connection.startMatch();
    const [first, second] = socket.of('lobby.seat');
    const raw = (re: string, d: unknown) => socket.pushRaw(JSON.stringify({ t: 'err', re, now: SERVER_NOW, d }));

    raw(first!.id, { code: 'SEAT_RESERVED', message: 'a code of a later version' });
    expect(await outcomeOf(later)).toEqual({ ok: false, code: 'SEAT_RESERVED', local: false });
    raw(second!.id, { code: 'SEAT_TAKEN', message: 'x'.repeat(5_000) });
    expect(await outcomeOf(long)).toEqual({ ok: false, code: 'SEAT_TAKEN', local: false });
    raw(socket.of('lobby.leave')[0]!.id, { code: 'NOT_SEATED', message: 'fixture', detail: 'not an object', reason: 7 });
    expect(await outcomeOf(odd)).toEqual({ ok: false, code: 'NOT_SEATED', local: false });
    raw(socket.of('start')[0]!.id, null);
    expect(await outcomeOf(bare)).toEqual({ ok: false, code: 'UNKNOWN', local: false });

    // None of them is waiting any more: a new connection sends none again.
    socket.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    h.socket().accept();
    expect(h.socket().sent.filter((frame) => frame.t !== 'ping')).toEqual([]);
  });

  it('settles a command on an ack it cannot read, and leaves alone an answer without a usable re', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const seated = h.connection.seat(1);
    const left = h.connection.leave();
    socket.pushRaw(JSON.stringify({ t: 'ack', re: socket.of('lobby.seat')[0]!.id, now: 'soon', d: { added: 'later' }, extra: 1 }));
    expect(await outcomeOf(seated)).toEqual({ ok: true });
    socket.pushRaw(JSON.stringify({ t: 'ack', re: 7, now: SERVER_NOW, d: {} }));
    socket.pushRaw(JSON.stringify({ t: 'later.kind', re: socket.of('lobby.leave')[0]!.id, now: SERVER_NOW, d: {} }));
    socket.pushRaw(JSON.stringify([socket.of('lobby.leave')[0]!.id]));
    expect(await outcomeOf(left)).toBe('waiting');
  });

  it('answers a command given after stop without sending it', async () => {
    const h = harness();
    const socket = await h.open();
    const waiting = h.connection.seat(2);
    h.connection.stop();
    expect(await waiting).toEqual({ ok: false, code: 'DISCONNECTED', local: true });
    expect(await h.connection.leave()).toEqual({ ok: false, code: 'DISCONNECTED', local: true });
    expect(socket.of('lobby.leave')).toHaveLength(0);
    expect(socket.closedByClient).toBe(1000);
    expect(h.connection.get()).toMatchObject({ status: 'closed', closed: 'stopped' });
  });
});

describe('the lobby and the match picture (section 5)', () => {
  it('keeps the latest lobby.state and says who the connection is', async () => {
    const h = harness();
    const socket = await h.open();
    expect(h.connection.get().lobby).toBeNull();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    expect(h.connection.get().you).toEqual(HOST);
    expect(h.connection.get().lobby?.seats[2]?.occupant).toBeNull();

    const later = lobbyState({ seats: lobbyState().seats.map((seat) => (seat.seat === 2 ? { ...seat, occupant: { kind: 'human', userId: 'user_fixture_bryn', handle: 'bryn' } } : seat)) });
    socket.push({ t: 'lobby.state', d: later });
    expect(h.connection.get().lobby).toEqual(later);
    expect(h.connection.get().match).toBeNull();
  });

  it('tells its subscribers of every change, and stops when they unsubscribe', async () => {
    const h = harness();
    const seen: MatchConnectionState[] = [];
    const unsubscribe = h.connection.subscribe((state) => seen.push(state));
    expect(seen).toHaveLength(1);
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    expect(seen.at(-1)?.lobby?.code).toBe('K7M2QX');
    const count = seen.length;
    unsubscribe();
    socket.push({ t: 'lobby.state', d: lobbyState({ code: 'P3R8ZT' }) });
    expect(seen).toHaveLength(count);
  });

  it('keeps the latest match.sync in place of the lobby', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    socket.push({ t: 'match.sync', d: matchSync({ step: 4, locked: [1], mine: { bid: 7 } }) });
    const state = h.connection.get();
    expect(state.lobby).toBeNull();
    expect(state.match).toMatchObject({ step: 4, locked: [1], mine: { bid: 7 }, phase: 'running', events: [], timedOut: [] });
    expect(state.you).toEqual(HOST);
  });

  it('applies the next match.step: the view, the decision, the events and who timed out; nobody has answered the new decision', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 4, locked: [1, 2], mine: { bid: 7 } }) });
    socket.push(matchStep(5, { timedOut: [2] }));
    expect(h.connection.get().match).toMatchObject({
      step: 5, view: { fixture: 'view', step: 5 }, events: [{ fixture: 'event', step: 5 }], timedOut: [2], locked: [], mine: null, phase: 'running',
    });
    expect(h.connection.get().match?.decision?.step).toBe(5);
    expect(socket.of('sync')).toHaveLength(0);
  });

  it('takes the same step again when its decision opens after the countdown', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ phase: 'countdown', step: 0, decision: null, startsAt: SERVER_NOW + 5_000 }) });
    expect(h.connection.get().match).toMatchObject({ phase: 'countdown', startsAt: SERVER_NOW + 5_000, decision: null });
    socket.push(matchStep(0, { events: [] }));
    expect(h.connection.get().match).toMatchObject({ phase: 'running', startsAt: null, step: 0 });
    expect(h.connection.get().match?.decision?.seats).toEqual([0, 1, 2]);
    expect(socket.of('sync')).toHaveLength(0);
  });

  it('applies match.locked for the open decision and match.seat for one seat', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 2 }) });
    socket.push({ t: 'match.locked', d: { step: 2, seats: [1] } });
    socket.push({ t: 'match.locked', d: { step: 2, seats: [1, 2] } });
    expect(h.connection.get().match?.locked).toEqual([1, 2]);

    socket.push({ t: 'match.locked', d: { step: 1, seats: [0, 1, 2] } });   // of a step already resolved
    expect(h.connection.get().match?.locked).toEqual([1, 2]);

    socket.push({ t: 'match.seat', d: { seat: 2, controller: 'autopilot', connected: false, left: null } });
    expect(h.connection.get().match?.seats).toEqual([
      { seat: 0, controller: 'human', connected: true, left: null },
      { seat: 1, controller: 'bot', connected: true, left: null },
      { seat: 2, controller: 'autopilot', connected: false, left: null },
    ]);
  });

  it('asks sync when a step is skipped, applies nothing of it, and takes the match.sync that follows', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 2 }) });
    socket.push(matchStep(4));
    expect(h.connection.get().match).toMatchObject({ step: 2, view: { fixture: 'view', step: 2 } });
    expect(socket.of('sync')).toHaveLength(1);

    // More messages before the answer do not send a second sync.
    socket.push(matchStep(5));
    socket.push({ t: 'match.locked', d: { step: 5, seats: [1] } });
    expect(socket.of('sync')).toHaveLength(1);
    expect(h.connection.get().match?.step).toBe(2);

    socket.ack(socket.of('sync')[0]!.id);
    socket.push({ t: 'match.sync', d: matchSync({ step: 5, locked: [1] }) });
    expect(h.connection.get().match).toMatchObject({ step: 5, locked: [1] });

    // The next gap asks again.
    socket.push(matchStep(9));
    expect(socket.of('sync')).toHaveLength(2);
  });

  it('asks sync for a step older than the one it holds, and for a match that began while it sat in the lobby', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    socket.push(matchStep(0, { decision: null, startsAt: SERVER_NOW + 5_000, events: [] }));
    expect(h.connection.get().match).toBeNull();
    expect(socket.of('sync')).toHaveLength(1);
    socket.ack(socket.of('sync')[0]!.id);
    socket.push({ t: 'match.sync', d: matchSync({ step: 3 }) });

    socket.push(matchStep(1));
    expect(h.connection.get().match?.step).toBe(3);
    expect(socket.of('sync')).toHaveLength(2);
  });

  it('keeps what match.end carried and marks the match finished', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 13 }) });
    const outcome = { placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 2, place: 2 }], reason: 'complete' };
    socket.push({ t: 'match.end', d: { end: 'complete', step: 13, outcome, seed: 'ab'.repeat(32) } });
    const state = h.connection.get();
    expect(state.result).toEqual({ end: 'complete', step: 13, outcome, seed: 'ab'.repeat(32) });
    expect(state.match).toMatchObject({ phase: 'finished', decision: null, end: { how: 'complete', reason: 'complete' } });

    // The server then closes the socket: there is nothing to reconnect to.
    socket.drop(1000);
    expect(h.connection.get()).toMatchObject({ status: 'closed', closed: 'match-ended' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.requests).toHaveLength(1);
  });

  it('shows the result to a connection that arrives after the end: match.end follows the match.sync of an ended match', async () => {
    const h = harness();
    const socket = await h.open();
    const outcome = { placements: [{ seat: 1, place: 1 }, { seat: 0, place: 2 }, { seat: 2, place: 2 }] };
    socket.push({ t: 'match.sync', d: matchSync({ step: 13, phase: 'finished', decision: null, end: { how: 'complete', reason: '' } }) });
    expect(h.connection.get().result).toBeNull();
    socket.push({ t: 'match.end', d: { end: 'complete', step: 13, outcome, seed: 'cd'.repeat(32) } });
    expect(h.connection.get().result).toMatchObject({ end: 'complete', outcome });
    expect(h.connection.get().match).toMatchObject({ phase: 'finished', step: 13, end: { how: 'complete' } });
    // A picture asked for again does not take the result away.
    socket.push({ t: 'match.sync', d: matchSync({ step: 13, phase: 'finished', decision: null, end: { how: 'complete', reason: '' } }) });
    expect(h.connection.get().result).toMatchObject({ end: 'complete', outcome });
    socket.drop(1000);
    expect(h.connection.get()).toMatchObject({ status: 'closed', closed: 'match-ended' });
  });

  it('marks an aborted match and a closed room', async () => {
    const a = harness();
    const first = await a.open();
    first.push({ t: 'match.sync', d: matchSync({ phase: 'countdown', decision: null, startsAt: SERVER_NOW + 5_000 }) });
    first.push({ t: 'match.end', d: { end: 'aborted', reason: 'never-started' } });
    expect(a.connection.get().match).toMatchObject({ phase: 'aborted', end: { how: 'aborted', reason: 'never-started' } });

    const b = harness();
    const second = await b.open();
    second.push({ t: 'lobby.state', d: lobbyState() });
    second.push({ t: 'lobby.closed', d: { reason: 'idle' } });
    second.drop(1000);
    expect(b.connection.get()).toMatchObject({ status: 'closed', closed: 'lobby-closed', lobbyClosed: 'idle' });
  });
});

describe('acting', () => {
  it('sends act with the step it holds and shows the acknowledged action as its own', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 6 }) });
    const asked = h.connection.act({ bid: 9 });
    const [act] = socket.of('act');
    expect(act!.d).toEqual({ step: 6, action: { bid: 9 } });
    expect(h.connection.get().match?.mine).toBeNull();
    socket.ack(act!.id);
    expect(await asked).toEqual({ ok: true });
    expect(h.connection.get().match?.mine).toEqual({ bid: 9 });
  });

  it('a refused act leaves no submission', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 6 }) });
    const asked = h.connection.act({ bid: 99 });
    const error = { code: 'ILLEGAL' as const, message: 'fixture', reason: 'NO_SUCH_CARD', detail: { bid: 99 } };
    socket.push({ t: 'err', re: socket.of('act')[0]!.id, d: error });
    expect(await asked).toEqual({ ok: false, code: 'ILLEGAL', local: false, error });
    expect(h.connection.get().match?.mine).toBeNull();
  });

  it('a spectator holds no submission and sends no act, resign or reclaim', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ you: SPECTATOR, step: 6 }) });
    expect(h.connection.get().match?.mine).toBeNull();
    expect(await h.connection.act({ bid: 9 })).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED', local: true });
    expect(await h.connection.resign()).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED', local: true });
    expect(await h.connection.reclaim()).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED', local: true });
    expect(socket.sent.map((frame) => frame.t)).toEqual(['ping']);
    expect(h.connection.get().match?.mine).toBeNull();
  });

  it('a visitor in the lobby, and a connection with no picture yet, send no act either', async () => {
    const h = harness();
    const socket = await h.open();
    expect((await h.connection.act({ bid: 1 })).ok).toBe(false);
    socket.push({ t: 'lobby.state', d: lobbyState({ you: { ...SPECTATOR, role: 'visitor' } }) });
    expect((await h.connection.act({ bid: 1 })).ok).toBe(false);
    expect(socket.of('act')).toHaveLength(0);
  });

  it('sends no act during the countdown', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ phase: 'countdown', decision: null, startsAt: SERVER_NOW + 5_000 }) });
    expect(await h.connection.act({ bid: 1 })).toEqual({ ok: false, code: 'NOT_RUNNING', local: true });
    expect(socket.of('act')).toHaveLength(0);
  });

  it('asks sync when another connection of the same seat has answered (a second tab), to learn its own submission', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 6 }) });
    socket.push({ t: 'match.locked', d: { step: 6, seats: [1] } });   // another seat: nothing to learn
    expect(socket.of('sync')).toHaveLength(0);
    socket.push({ t: 'match.locked', d: { step: 6, seats: [0, 1] } });
    expect(socket.of('sync')).toHaveLength(1);
    socket.ack(socket.of('sync')[0]!.id);
    socket.push({ t: 'match.sync', d: matchSync({ step: 6, locked: [0, 1], mine: { bid: 4 } }) });
    expect(h.connection.get().match?.mine).toEqual({ bid: 4 });
  });

  it('does not ask sync for its own answer', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 6 }) });
    void h.connection.act({ bid: 9 });
    socket.push({ t: 'match.locked', d: { step: 6, seats: [0] } });   // before the ack
    socket.ack(socket.of('act')[0]!.id);
    socket.push({ t: 'match.locked', d: { step: 6, seats: [0, 1] } });
    expect(socket.of('sync')).toHaveLength(0);
  });
});

describe('chat (section 8)', () => {
  it('carries a phrase id and the channel of the connection, and nothing else', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    for (const phrase of QUICK_PHRASES) void h.connection.chat(phrase);
    expect(socket.of('chat.send').map((frame) => frame.d)).toEqual(QUICK_PHRASES.map((phrase) => ({ channel: 'players', phrase })));

    const watching = harness();
    const other = await watching.open();
    other.push({ t: 'match.sync', d: matchSync({ you: SPECTATOR }) });
    void watching.connection.chat('wp');
    expect(other.of('chat.send').map((frame) => frame.d)).toEqual([{ channel: 'spectators', phrase: 'wp' }]);
  });

  it('sends no text: anything that is not a phrase id is refused here', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    for (const text of ['hello there', '', 'GL', 'gl ', '<b>gl</b>']) {
      expect(await h.connection.chat(text as never)).toEqual({ ok: false, code: 'BAD_MESSAGE', local: true });
    }
    expect(socket.of('chat.send')).toHaveLength(0);
    for (const frame of socket.sent) expect(JSON.stringify(frame)).not.toContain('hello');
  });

  it('a visitor has no channel', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState({ you: { ...SPECTATOR, role: 'visitor' } }) });
    expect(await h.connection.chat('gl')).toEqual({ ok: false, code: 'NOT_SEATED', local: true });
    expect(socket.of('chat.send')).toHaveLength(0);
  });

  it('keeps the lines it is sent, the newest last, and drops the oldest beyond the limit', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    for (let n = 0; n < CHAT_LINES + 3; n++) {
      socket.push({ t: 'chat.msg', d: { channel: 'players', from: { seat: 2, handle: 'bryn' }, phrase: 'gl', at: SERVER_NOW + n } });
    }
    const chat = h.connection.get().chat;
    expect(chat).toHaveLength(CHAT_LINES);
    expect(chat[0]!.at).toBe(SERVER_NOW + 3);
    expect(chat.at(-1)).toEqual({ key: CHAT_LINES + 3, channel: 'players', from: { seat: 2, handle: 'bryn' }, phrase: 'gl', at: SERVER_NOW + CHAT_LINES + 2 });
  });

  it('numbers every line once: a line keeps its number when older ones are dropped', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    const say = (n: number) => socket.push({ t: 'chat.msg', d: { channel: 'players', from: { seat: 2, handle: 'bryn' }, phrase: 'gl', at: SERVER_NOW + n } });
    for (let n = 0; n < CHAT_LINES; n++) say(n);
    const before = h.connection.get().chat.map((line) => line.key);
    expect(before).toEqual(Array.from({ length: CHAT_LINES }, (_, index) => index + 1));
    say(CHAT_LINES);
    const after = h.connection.get().chat.map((line) => line.key);
    // The window moved by one: 49 lines are the same lines, and one is new.
    expect(after).toEqual([...before.slice(1), CHAT_LINES + 1]);
    expect(new Set(after).size).toBe(CHAT_LINES);
  });

  it('notes "slow down" until the time the server names when chat is rate-limited', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    const asked = h.connection.chat('gl');
    expect(h.connection.get().slowDownUntil).toBeNull();
    socket.push({ t: 'err', re: socket.of('chat.send')[0]!.id, d: { code: 'RATE_LIMITED', message: 'fixture', detail: { retryAfterMs: 4_000 } } });
    expect((await asked).ok).toBe(false);
    expect(h.connection.get().slowDownUntil).toBe(h.clock.now + 4_000);
  });
});

describe('ping (section 7)', () => {
  it('sends ping with t0 when the socket opens and every 20 s, and takes the offset from each pong', async () => {
    const h = harness();
    h.clock.now = SERVER_NOW + 600_000;   // a device clock ten minutes fast
    const socket = await h.open();
    expect(socket.of('ping').map((frame) => frame.d)).toEqual([{ t0: SERVER_NOW + 600_000 }]);

    h.clock.now += 80;   // the pong arrives 80 ms later; the server answered half-way
    socket.push({ t: 'pong', re: socket.of('ping')[0]!.id, now: SERVER_NOW + 40, d: { t0: SERVER_NOW + 600_000 } });
    expect(h.connection.get().offsetMs).toBe(-600_000);
    expect(h.connection.serverNow()).toBe(SERVER_NOW + 80);
    expect(h.connection.remaining(SERVER_NOW + 30_080)).toBe(30_000);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(socket.of('ping')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.of('ping')).toHaveLength(2);
    socket.push({ t: 'pong', re: socket.of('ping')[1]!.id, now: SERVER_NOW + 20_040, d: socket.of('ping')[1]!.d });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.of('ping')).toHaveLength(3);
  });

  it('checks a ping against the protocol like every other frame: one the protocol would refuse is not sent', async () => {
    let ids = 0;
    // The first id is fine; the second is longer than the 64 characters a command id may have.
    const h = harness({ makeId: () => (++ids === 2 ? 'x'.repeat(65) : `c${ids}`) });
    const socket = await h.open();
    expect(socket.of('ping')).toHaveLength(1);
    socket.push({ t: 'pong', re: socket.of('ping')[0]!.id, d: { t0: SERVER_NOW } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.sent).toHaveLength(1);
    for (const frame of socket.sent) expect(ClientMessage.safeParse(frame).success).toBe(true);
    // The next one goes out as usual, and the connection was not given up over the one not sent.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.of('ping')).toHaveLength(2);
    expect(socket.closedByClient).toBeNull();
  });

  it('a ping is not a command: a pong settles nothing else, and a pong for an unknown ping is ignored', async () => {
    const h = harness();
    const socket = await h.open();
    // Taken as a sample, its `t0` would make a round trip of years and an offset of half of that.
    socket.push({ t: 'pong', re: 'not-a-ping-of-mine', d: { t0: 1 } });
    expect(h.connection.get().offsetMs).toBe(0);
  });

  it('takes a first guess at the offset from the first message, before any pong', async () => {
    const h = harness();
    h.clock.now = SERVER_NOW - 600_000;
    const socket = await h.open();
    socket.push({ t: 'lobby.state', now: SERVER_NOW, d: lobbyState() });
    expect(h.connection.get().offsetMs).toBe(600_000);
  });
});
