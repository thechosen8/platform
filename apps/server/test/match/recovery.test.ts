import { describe, expect, it } from 'vitest';
import type { ObtainResult } from '../../src/match/manager.ts';
import type { MatchRoom } from '../../src/match/room.ts';
import { recoverRooms } from '../../src/match/recovery.ts';
import { createSessionBus, readBusMessage, SESSIONS_ENDED_CHANNEL } from '../../src/match/session-bus.ts';
import { readPending } from '../../src/match/pending.ts';

// T047's boot scan, T048's bus of ended sessions and T038's reading of a stored entry, over fakes.
// Match ids and identities are made up.

describe('boot recovery (T047)', () => {
  it('takes up every open match whose lease is free or this node\'s, and leaves the others to their node', async () => {
    const holders: Record<string, string | null> = { m1: null, m2: 'a', m3: 'b', m4: null, m5: null, m6: null };
    const obtained: string[] = [];
    const lines: string[] = [];
    const answers: Record<string, ObtainResult> = {
      m1: { ok: true, room: {} as MatchRoom },
      m2: { ok: true, room: {} as MatchRoom },
      m4: { ok: false, reason: 'elsewhere', node: 'c' },
      m5: { ok: false, reason: 'unavailable' },
      m6: { ok: false, reason: 'over' },
    };
    const report = await recoverRooms({
      openMatchIds: async () => Object.keys(holders),
      holder: async (matchId) => holders[matchId] ?? null,
      nodeId: 'a',
      obtain: async (matchId) => {
        obtained.push(matchId);
        return answers[matchId]!;
      },
      log: (line) => lines.push(line),
    });
    // m3 is node b's: never taken up here (FR-023).
    expect(obtained).toEqual(['m1', 'm2', 'm4', 'm5', 'm6']);
    expect(report).toEqual({ taken: 2, elsewhere: 2, failed: 1 });
    expect(lines.some((line) => line.includes('"recovery_room_failed"') && line.includes('m5'))).toBe(true);
    expect(lines.at(-1)).toContain('"recovery_done"');
  });

  it('goes on past a match that throws, and a scan that cannot be read recovers nothing and says so', async () => {
    const report = await recoverRooms({
      openMatchIds: async () => ['m1', 'm2'],
      holder: async (matchId) => {
        if (matchId === 'm1') throw new Error('redis away');
        return null;
      },
      nodeId: 'a',
      obtain: async () => ({ ok: true, room: {} as MatchRoom }),
      log: () => {},
    });
    expect(report).toEqual({ taken: 1, elsewhere: 0, failed: 1 });

    const lines: string[] = [];
    const none = await recoverRooms({
      openMatchIds: () => Promise.reject(new Error('db away')),
      holder: async () => null,
      nodeId: 'a',
      obtain: () => Promise.reject(new Error('not reached')),
      log: (line) => lines.push(line),
    });
    expect(none).toEqual({ taken: 0, elsewhere: 0, failed: 0 });
    expect(lines.some((line) => line.includes('"recovery_failed"'))).toBe(true);
  });
});

describe('ended sessions across nodes (T048)', () => {
  function bus(nodeId: string, wire: { listeners: Array<(channel: string, message: string) => void>; published: string[]; ready?: Array<() => void> }, ended: string[], rechecks: string[] = []) {
    return createSessionBus({
      nodeId,
      publisher: {
        async publish(channel, message) {
          wire.published.push(message);
          for (const listener of wire.listeners) listener(channel, message);
          return 1;
        },
      },
      subscriber: {
        async subscribe(channel) {
          expect(channel).toBe(SESSIONS_ENDED_CHANNEL);
          return 1;
        },
        on(event, listener) {
          if (event === 'ready') (wire.ready ??= []).push(() => listener());
          else wire.listeners.push((channel, message) => listener(channel, message));
        },
        disconnect() {},
      },
      ended: (userId) => ended.push(userId),
      recheck: () => rechecks.push(nodeId),
      log: () => {},
    });
  }

  it('tells every other node, and a node ignores its own message and anything that is not one', async () => {
    const wire = { listeners: [] as Array<(channel: string, message: string) => void>, published: [] as string[] };
    const endedA: string[] = [];
    const endedB: string[] = [];
    const a = bus('a', wire, endedA);
    const b = bus('b', wire, endedB);
    await a.start();
    await b.start();
    a.announce('user-fixture-1');
    await new Promise((resolve) => setImmediate(resolve));
    expect(endedB).toEqual(['user-fixture-1']);
    expect(endedA).toEqual([]);
    expect(JSON.parse(wire.published[0]!)).toEqual({ node: 'a', userId: 'user-fixture-1' });
    for (const listener of wire.listeners) {
      listener(SESSIONS_ENDED_CHANNEL, 'not json');
      listener(SESSIONS_ENDED_CHANNEL, JSON.stringify({ node: 'c' }));
      listener('another-channel', JSON.stringify({ node: 'c', userId: 'user-fixture-2' }));
    }
    expect(endedB).toEqual(['user-fixture-1']);
    expect(readBusMessage(JSON.stringify({ node: 'c', userId: 'x'.repeat(65) }))).toBeNull();
  });

  it('each time its subscriber connects, the node reads every socket\'s session again (review of PR #51, finding 5)', async () => {
    const wire = { listeners: [] as Array<(channel: string, message: string) => void>, published: [] as string[], ready: [] as Array<() => void> };
    const rechecks: string[] = [];
    const a = bus('a', wire, [], rechecks);
    await a.start();
    expect(wire.ready).toHaveLength(1);
    // Redis comes back after an outage, twice.
    wire.ready[0]!();
    wire.ready[0]!();
    expect(rechecks).toEqual(['a', 'a']);
  });

  it('a publish that fails is logged and thrown nowhere', async () => {
    const lines: string[] = [];
    const failing = createSessionBus({
      nodeId: 'a',
      publisher: { publish: () => Promise.reject(new Error('redis away')) },
      subscriber: { subscribe: async () => 1, on: () => undefined, disconnect: () => {} },
      ended: () => {},
      recheck: () => {},
      log: (line) => lines.push(line),
    });
    failing.announce('user-fixture-1');
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines.some((line) => line.includes('"sessions_ended_unannounced"'))).toBe(true);
  });
});

describe('a stored pending entry (T038)', () => {
  it('is read only when every field has its form', () => {
    const good = JSON.stringify({ action: { bid: 3 }, cmdId: 'c-1', step: 4, at: 1_900_000_000_000 });
    expect(readPending('2:17', good)).toEqual({ order: 17, submission: { seat: 2, step: 4, cmdId: 'c-1', action: { bid: 3 }, at: 1_900_000_000_000 } });
    // The field is `{seat}:{n}`; the count `#seq` and a field of another form are not entries.
    for (const field of ['2', '#seq', '8:1', '-1:1', '1.5:1', '1:0', '1:-2', '1:01', '1:1.5', ' 1:1', '1:1 ']) expect(readPending(field, good), field).toBeNull();
    expect(readPending('1:1', 'not json')).toBeNull();
    expect(readPending('1:1', JSON.stringify({ cmdId: 'c-1', step: 4, at: 1 }))).toBeNull();
    expect(readPending('1:1', JSON.stringify({ action: null, cmdId: '', step: 4, at: 1 }))).toBeNull();
    expect(readPending('1:1', JSON.stringify({ action: null, cmdId: 'c', step: -1, at: 1 }))).toBeNull();
    expect(readPending('1:1', JSON.stringify({ action: null, cmdId: 'c', step: 1.5, at: 1 }))).toBeNull();
    expect(readPending('1:1', JSON.stringify({ action: null, cmdId: 'c'.repeat(65), step: 1, at: 1 }))).toBeNull();
    expect(readPending('1:1', JSON.stringify({ action: null, cmdId: 'c', step: 1, at: 1 }))?.submission).toMatchObject({ action: null });
  });
});
