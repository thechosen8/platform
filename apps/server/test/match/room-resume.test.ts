import { describe, expect, it } from 'vitest';
import { MatchRoom, type RoomCommand } from '../../src/match/room.ts';
import { harness, lowestCard, openStep, type FakeConnection, type Harness } from './fakes.ts';

// T019, T022: what wave 6 adds to the room. A match is taken up from storage by a new room (the
// manager's path for a room that failed); a `match.sync` of an ended match is followed by its stored
// `match.end`. Identities and handles are made up.

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** u0 (seat 0, host) and u1 (seat 1), no bots, started. */
async function twoPlayers(options: { spectatorDelaySteps?: number } = {}) {
  const h = harness({ seatCount: 2, ...options });
  const a = h.conn('a', 'u0', 'player-zero');
  const b = h.conn('b', 'u1', 'player-one');
  await h.join(a);
  await h.join(b);
  await h.command(b, 'lobby.seat', { seat: 1 });
  await h.command(a, 'start');
  await h.flush();
  return { h, a, b };
}

async function round(h: Harness, players: readonly FakeConnection[], room: MatchRoom = h.room): Promise<void> {
  const step = openStep(players[0]!)!;
  for (const conn of players) await room.command(conn, { id: `r${step}-${conn.id}`, t: 'act', d: { step, action: { bid: lowestCard(conn) } } } as RoomCommand);
  await room.settled();
}

describe('the room taken up from storage (T019)', () => {
  it('goes on from the stored steps; each seat is reported up by its first connection', async () => {
    const { h, a, b } = await twoPlayers();
    for (let i = 0; i < 3; i += 1) await round(h, [a, b]);
    const handA = (a.last('match.step')!.d.view as { hand: number[] }).hand;
    h.room.dispose();

    const stored = (await h.persistence.load(h.room.matchId))!;
    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume(stored);
    expect(room.status).toBe('live');
    await expect(room.resume(stored)).rejects.toThrow();

    const a2 = h.conn('a2', 'u0', 'player-zero');
    const s = h.conn('s', 'u9', 'watcher');
    await room.join(a2);
    await room.join(s);
    const sync = a2.last('match.sync')!;
    expect(sync.d).toMatchObject({ step: 3, phase: 'running', you: { seat: 0, role: 'player' } });
    expect((sync.d.view as { hand: number[] }).hand).toEqual(handA);
    expect(sync.d.seats.map((seat) => seat.connected)).toEqual([true, false]);
    const watched = s.last('match.sync')!;
    expect(watched.d).toMatchObject({ step: 3, you: { seat: null, role: 'spectator' }, mine: null });
    expect((watched.d.view as { hand: unknown }).hand).toBeNull();

    const b2 = h.conn('b2', 'u1', 'player-one');
    await room.join(b2);
    expect(a2.last('match.seat')!.d).toMatchObject({ seat: 1, connected: true });
    await round(h, [a2, b2], room);
    expect(h.persistence.steps.map((step) => step.step)).toEqual([1, 2, 3, 4]);
    expect(s.last('match.step')!.d.step).toBe(4);
  });

  it('with a spectator delay shows spectators the match as it stood that many steps back', async () => {
    const { h, a, b } = await twoPlayers({ spectatorDelaySteps: 2 });
    for (let i = 0; i < 4; i += 1) await round(h, [a, b]);
    h.room.dispose();
    const room = new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed');
    await room.resume((await h.persistence.load(h.room.matchId))!);
    const s = h.conn('s', 'u9', 'watcher');
    await room.join(s);
    expect(s.last('match.sync')!.d.step).toBe(2);
    const a2 = h.conn('a2', 'u0', 'player-zero');
    const b2 = h.conn('b2', 'u1', 'player-one');
    await room.join(a2);
    await room.join(b2);
    // Nothing newer than two steps back reaches a spectator. The steps 3 and 4 that the old room had
    // not shown yet are rebuilt from storage and held again (T047): each comes out two steps after
    // it, as it would have, with the view of its step and no events (they are not stored).
    for (const resolved of [5, 6, 7]) {
      await round(h, [a2, b2], room);
      expect(h.persistence.steps.at(-1)!.step).toBe(resolved);
      for (const msg of s.of('match.step')) expect(msg.d.step).toBeLessThanOrEqual(resolved - 2);
      if (resolved === 5) {
        const three = s.last('match.step')!;
        expect(three.d).toMatchObject({ step: 3, events: [], timedOut: [] });
        await room.command(s, { id: 'spectator-sync', t: 'sync', d: {} } as RoomCommand);
        expect(s.last('match.sync')!.d).toMatchObject({ step: 3, view: three.d.view, mine: null });
        // No hand of any seat is in what a spectator is shown.
        expect((three.d.view as { hand: unknown }).hand).toBeNull();
      }
    }
    expect(s.of('match.step').map((msg) => msg.d.step)).toEqual([3, 4, 5]);
  });

  it('is made only for a started match, and a waiting room is never resumed', async () => {
    const h = harness({ seatCount: 2 });
    expect(() => new MatchRoom(h.deps, clone(h.persistence.lobby!), 'resumed')).toThrow();
    await expect(h.room.resume({} as never)).rejects.toThrow();
  });
});

describe('a match that has ended (T022)', () => {
  it('answers sync with the picture and then the stored end, and a late connection the same', async () => {
    const { h, a, b } = await twoPlayers();
    for (let i = 0; i < 20 && h.room.status === 'live'; i += 1) await round(h, [a, b]);
    expect(h.room.status).toBe('ended');
    const end = a.last('match.end')!;
    expect(end.d.end).toBe('complete');

    const before = a.inbox.length;
    await h.command(a, 'sync', {}, 'after-end');
    expect(a.inbox.slice(before).map((msg) => msg.t)).toEqual(['ack', 'match.sync', 'match.end']);
    expect(a.last('match.end')!.d).toEqual(end.d);

    const late = h.conn('late', 'u9', 'watcher');
    await h.join(late);
    expect(late.inbox.map((msg) => msg.t)).toEqual(['match.sync', 'match.end']);
    expect(late.last('match.end')!.d).toEqual(end.d);
    expect(late.last('match.sync')!.d).toMatchObject({ phase: 'finished', mine: null, you: { role: 'spectator' } });
  });
});
