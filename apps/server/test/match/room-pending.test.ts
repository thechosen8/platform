import { describe, expect, it } from 'vitest';
import { PENDING_GRACE_MS } from '../../src/match/pending.ts';
import { MatchRoom, PENDING_WAIT_MS, type RoomCommand } from '../../src/match/room.ts';
import { harness, type FakeConnection, type Harness } from './fakes.ts';

// T038: the room keeps accepted, unresolved submissions in the pending store and feeds them again to
// a host rebuilt from storage (T047, and a rebuild after a failed write). Identities and handles are
// made up; the reference game's sealed decision is revisable.

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** u0 (seat 0, host) and u1 (seat 1), no bots, started, with a pending store. */
async function twoPlayers(options: { spectatorDelaySteps?: number } = {}) {
  const h = harness({ seatCount: 2, pending: true, ...options });
  const a = h.conn('a', 'u0', 'player-zero');
  const b = h.conn('b', 'u1', 'player-one');
  await h.join(a);
  await h.join(b);
  await h.command(b, 'lobby.seat', { seat: 1 });
  await h.command(a, 'start');
  await h.flush();
  return { h, a, b, pending: h.pending! };
}

const hand = (conn: FakeConnection): number[] => {
  const picture = conn.inbox.filter((msg) => msg.t === 'match.step' || msg.t === 'match.sync').at(-1)!;
  return [...(picture.d as { view: { hand: number[] } }).view.hand].sort((x, y) => x - y);
};

async function act(h: Harness, conn: FakeConnection, step: number, bid: number, id: string, room: MatchRoom = h.room): Promise<void> {
  await room.command(conn, { id, t: 'act', d: { step, action: { bid } } } as RoomCommand);
  await room.settled();
}

const eventIndex = (h: Harness, test: (event: Harness['events'][number]) => boolean): number => h.events.findIndex(test);

describe('pending submissions in the room (T038)', () => {
  it('keeps an accepted submission before its ack, replaces it by a revision, and clears it when the step resolves', async () => {
    const { h, a, b, pending } = await twoPlayers();
    const [low, high] = hand(a) as [number, number];
    await act(h, a, 0, low, 'x1');
    const putAt = eventIndex(h, (event) => event.k === 'write' && event.what === 'pendingPut');
    const ackAt = eventIndex(h, (event) => event.k === 'send' && event.conn === 'a' && event.msg.t === 'ack' && event.msg.re === 'x1');
    expect(putAt).toBeGreaterThanOrEqual(0);
    expect(putAt).toBeLessThan(ackAt);
    expect(pending.entries).toEqual([{ seat: 0, step: 0, cmdId: 'x1', action: { bid: low }, at: h.now }]);
    const decision = a.last('match.step')!.d.decision!;
    expect(pending.expiresAt).toBe(Math.max(...decision.clocks.map((clock) => clock.dueAt)) + PENDING_GRACE_MS);

    // A revision is kept after it; the first command sent again is answered from memory and adds nothing.
    await act(h, a, 0, high, 'x2');
    expect(pending.entries.map((entry) => entry.cmdId)).toEqual(['x1', 'x2']);
    expect(pending.of(0)).toMatchObject({ cmdId: 'x2', action: { bid: high } });
    await act(h, a, 0, low, 'x1');
    expect(a.answerTo('x1').map((msg) => msg.t)).toEqual(['ack', 'ack']);
    expect(pending.entries.map((entry) => entry.cmdId)).toEqual(['x1', 'x2']);

    // A refused submission is not kept.
    await act(h, b, 0, 999, 'bad');
    expect(b.answerTo('bad')[0]).toMatchObject({ t: 'err' });
    expect(pending.of(1)).toBeUndefined();

    // The last answer is kept too, before the step's write (should that fail, the rebuild has it),
    // and the stored step clears the store.
    await act(h, b, 0, hand(b)[0]!, 'y1');
    const lastPut = h.events.findLastIndex((event) => event.k === 'write' && event.what === 'pendingPut' && event.seat === 1);
    const stored = eventIndex(h, (event) => event.k === 'write' && event.what === 'persistStep' && event.step === 1);
    const cleared = eventIndex(h, (event) => event.k === 'write' && event.what === 'pendingResolved' && event.step === 1);
    expect(lastPut).toBeGreaterThanOrEqual(0);
    expect(stored).toBeGreaterThan(lastPut);
    expect(cleared).toBeGreaterThan(stored);
    expect(pending.entries).toEqual([]);
    expect(h.persistence.steps[0]!.batch[0]).toEqual({ seat: 0, action: { bid: high }, by: 'player' });
  });

  it('drops the entries of a match that ends', async () => {
    const { h, a, b, pending } = await twoPlayers();
    await act(h, a, 0, hand(a)[0]!, 'x1');
    expect(pending.entries).toHaveLength(1);
    await h.command(a, 'resign');
    await h.command(b, 'resign');
    await h.room.settled();
    expect(h.room.status).toBe('ended');
    expect(pending.calls.some((call) => call.what === 'drop')).toBe(true);
    expect(pending.entries).toEqual([]);
  });

  it('goes on when the store cannot be written: the ack goes out and the failure is logged', async () => {
    const { h, a, b, pending } = await twoPlayers();
    pending.failing = true;
    await act(h, a, 0, hand(a)[0]!, 'x1');
    expect(a.answerTo('x1').map((msg) => msg.t)).toEqual(['ack']);
    expect(h.lines.some((line) => line.includes('"pending_write_failed"'))).toBe(true);
    await act(h, b, 0, hand(b)[0]!, 'y1');
    expect(h.persistence.steps.map((step) => step.step)).toEqual([1]);
    expect(h.room.status).toBe('live');
  });

  it('a room taken up from storage feeds them again: the seat sees its submission, a resent command gets its first answer and counts once', async () => {
    const { h, a, b, pending } = await twoPlayers();
    await act(h, a, 0, hand(a)[0]!, 'y0');
    await act(h, b, 0, hand(b)[0]!, 'y1');
    const bid = hand(a)[0]!;
    await act(h, a, 1, bid, 'x1');
    // An entry of another decision changes nothing when it is fed again.
    pending.entries.push({ seat: 1, step: 7, cmdId: 'stale', action: { bid: 1 }, at: h.now - 1 });
    h.room.dispose();

    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume((await h.persistence.load(h.room.matchId))!);
    expect(h.lines.some((line) => line.includes('"pending_refed"'))).toBe(true);
    const a2 = h.conn('a2', 'u0', 'player-zero');
    const b2 = h.conn('b2', 'u1', 'player-one');
    const s = h.conn('s', 'u9', 'watcher');
    await room.join(a2);
    await room.join(b2);
    await room.join(s);
    expect(a2.last('match.sync')!.d).toMatchObject({ step: 1, mine: { bid }, locked: [0] });
    // Never another seat's submission: not to the other seat, not to a spectator.
    expect(b2.last('match.sync')!.d.mine).toBeNull();
    expect(s.last('match.sync')!.d.mine).toBeNull();
    expect(JSON.stringify(b2.inbox)).not.toContain('"x1"');
    expect(JSON.stringify(s.inbox)).not.toContain('"x1"');

    // The client sends its unanswered command again: one ack, and nothing changes.
    await act(h, a2, 1, bid, 'x1', room);
    expect(a2.answerTo('x1').map((msg) => msg.t)).toEqual(['ack']);
    await act(h, b2, 1, hand(b2)[0]!, 'y2', room);
    const step = h.persistence.steps.find((record) => record.step === 2)!;
    expect(step.batch.filter((entry) => entry.seat === 0)).toEqual([{ seat: 0, action: { bid }, by: 'player' }]);
  });

  it('a match taken up before its first step resolved counts down again, and its submissions are fed once the first decision opens', async () => {
    const h = harness({ seatCount: 2, pending: true, settings: { countdownMs: 3000 } });
    const a = h.conn('a', 'u0', 'player-zero');
    const b = h.conn('b', 'u1', 'player-one');
    await h.join(a);
    await h.join(b);
    await h.command(b, 'lobby.seat', { seat: 1 });
    await h.command(a, 'start');
    await h.advance(3000);
    const bid = hand(a)[0]!;
    await act(h, a, 0, bid, 'x1');
    expect(h.pending!.of(0)).toBeDefined();
    h.room.dispose();

    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume((await h.persistence.load(h.room.matchId))!);
    const a2 = h.conn('a2', 'u0', 'player-zero');
    await room.join(a2);
    expect(a2.last('match.sync')!.d).toMatchObject({ phase: 'countdown', mine: null });
    // Not fed during the countdown, where the host would refuse it and remember the refusal.
    expect(h.lines.some((line) => line.includes('"pending_refed"'))).toBe(false);
    await h.advance(3000);
    await room.settled();
    expect(h.lines.some((line) => line.includes('"pending_refed"'))).toBe(true);
    await room.command(a2, { id: 's1', t: 'sync', d: {} } as RoomCommand);
    await room.settled();
    expect(a2.last('match.sync')!.d).toMatchObject({ phase: 'running', step: 0, mine: { bid }, locked: [0] });
    // Sent again by the client, it is answered and counts once.
    await act(h, a2, 0, bid, 'x1', room);
    expect(a2.answerTo('x1').map((msg) => msg.t)).toEqual(['ack']);
    const b2 = h.conn('b2', 'u1', 'player-one');
    await room.join(b2);
    await act(h, b2, 0, hand(b2)[0]!, 'y1', room);
    expect(h.persistence.steps.map((record) => record.step)).toEqual([1]);
    expect(h.persistence.steps[0]!.batch[0]).toEqual({ seat: 0, action: { bid }, by: 'player' });
  });

  it('a rebuild after a failed write feeds them again, so a submission acknowledged before it is not lost', async () => {
    const { h, a, b, pending } = await twoPlayers();
    const bid = hand(a)[0]!;
    await act(h, a, 0, bid, 'x1');
    expect(pending.of(0)).toBeDefined();
    h.persistence.failNext('persistStep');
    await act(h, b, 0, hand(b)[0]!, 'y1');
    expect(h.lines.some((line) => line.includes('"room_rebuilt"'))).toBe(true);
    expect(h.room.status).toBe('live');
    // b's command had no answer when the write failed: it is fed again, and with a's kept one the step resolves.
    expect(b.answerTo('y1').map((msg) => msg.t)).toEqual(['ack']);
    expect(h.persistence.steps.map((record) => record.step)).toEqual([1]);
    expect(h.persistence.steps[0]!.batch[0]).toEqual({ seat: 0, action: { bid }, by: 'player' });
  });
  it('the ack waits for the store: a write still in progress holds it back until it is done', async () => {
    const { h, a, pending } = await twoPlayers();
    const release = pending.hold();
    const sent = h.send(a, 'act', { step: 0, action: { bid: hand(a)[0]! } }, 'x1');
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(pending.calls.filter((call) => call.what === 'put')).toHaveLength(1);
    expect(a.answerTo('x1')).toEqual([]);
    release();
    await sent.done;
    await h.room.settled();
    expect(a.answerTo('x1').map((msg) => msg.t)).toEqual(['ack']);
    expect(pending.entries).toHaveLength(1);
  });

  it('a store that hangs holds nothing up: the ack goes out after the wait, the other seat plays on, the step resolves', async () => {
    const { h, a, b, pending } = await twoPlayers();
    pending.hanging = true;
    const sent = h.send(a, 'act', { step: 0, action: { bid: hand(a)[0]! } }, 'x1');
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(a.answerTo('x1')).toEqual([]);
    await h.advance(PENDING_WAIT_MS);
    await sent.done;
    expect(a.answerTo('x1').map((msg) => msg.t)).toEqual(['ack']);
    expect(h.lines.some((line) => line.includes('"pending_write_failed"') && line.includes('"slow"'))).toBe(true);
    // The other seat's move waits for the store just as long, and the step resolves. (The store's
    // clean-up after the step never answers either; `settled` would wait for it, so the test moves
    // the clock itself.)
    const other = h.send(b, 'act', { step: 0, action: { bid: hand(b)[0]! } }, 'y1');
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(b.answerTo('y1')).toEqual([]);
    h.setNow(h.now + PENDING_WAIT_MS);
    for (const [id, timer] of [...h.timers]) {
      if (timer.at > h.now) continue;
      h.timers.delete(id);
      timer.fire();
    }
    await other.done;
    expect(b.answerTo('y1').map((msg) => msg.t)).toEqual(['ack']);
    expect(h.persistence.steps.map((record) => record.step)).toEqual([1]);
    expect(a.last('match.step')!.d.step).toBe(1);
    expect(h.room.status).toBe('live');
  });

  it('a room taken up from a store that hangs gives up on it after the wait and plays on', async () => {
    const { h, a, pending } = await twoPlayers();
    await act(h, a, 0, hand(a)[0]!, 'x1');
    h.room.dispose();
    pending.hanging = true;
    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    const resumed = room.resume((await h.persistence.load(h.room.matchId))!);
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    await h.advance(PENDING_WAIT_MS);
    await resumed;
    expect(h.lines.some((line) => line.includes('"pending_read_failed"') && line.includes('"slow"'))).toBe(true);
    const a2 = h.conn('a2', 'u0', 'player-zero');
    await room.join(a2);
    // Nothing was fed: the client sends its move again (contract section 7).
    expect(a2.last('match.sync')!.d).toMatchObject({ phase: 'running', step: 0, mine: null });
  });

  it('every revision is kept and fed again in order, so a resent older revision cannot undo a newer one', async () => {
    const { h, a, b, pending } = await twoPlayers();
    const [low, high] = hand(a) as [number, number];
    await act(h, a, 0, low, 'r1');
    await act(h, a, 0, high, 'r2');
    expect(pending.entries.map((entry) => entry.cmdId)).toEqual(['r1', 'r2']);
    h.room.dispose();

    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume((await h.persistence.load(h.room.matchId))!);
    const a2 = h.conn('a2', 'u0', 'player-zero');
    await room.join(a2);
    expect(a2.last('match.sync')!.d.mine).toEqual({ bid: high });
    // Both answers were lost: the client sends both again, in order. Each is answered from memory.
    await act(h, a2, 0, low, 'r1', room);
    await act(h, a2, 0, high, 'r2', room);
    expect(a2.answerTo('r1').map((msg) => msg.t)).toEqual(['ack']);
    expect(a2.answerTo('r2').map((msg) => msg.t)).toEqual(['ack']);
    const b2 = h.conn('b2', 'u1', 'player-one');
    await room.join(b2);
    await act(h, b2, 0, hand(b2)[0]!, 'y1', room);
    expect(h.persistence.steps[0]!.batch[0]).toEqual({ seat: 0, action: { bid: high }, by: 'player' });
    void b;
  });

  it('after feeding the entries again the key lives until the reopened decision\'s deadline plus the grace', async () => {
    const { h, a, pending } = await twoPlayers();
    await act(h, a, 0, hand(a)[0]!, 'x1');
    const first = pending.expiresAt!;
    h.room.dispose();
    await h.advance(60_000);
    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume((await h.persistence.load(h.room.matchId))!);
    await room.settled();
    const a2 = h.conn('a2', 'u0', 'player-zero');
    await room.join(a2);
    const decision = a2.last('match.sync')!.d.decision!;
    const dueAt = Math.max(...decision.clocks.map((clock) => clock.dueAt));
    expect(pending.calls.filter((call) => call.what === 'extend').map((call) => call.args[0])).toEqual([dueAt + PENDING_GRACE_MS]);
    expect(pending.expiresAt).toBe(dueAt + PENDING_GRACE_MS);
    expect(pending.expiresAt).toBeGreaterThan(first);
  });
});

