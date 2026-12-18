import { DEFAULT_HOST_SETTINGS } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { createLobby, type Lobby } from '@chosen8/platform/lobby';
import type { ServerMessage } from '@chosen8/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { AcquireResult, RoomDirectory } from '../../src/match/directory.ts';
import { RoomManager } from '../../src/match/manager.ts';
import type { PendingStore } from '../../src/match/pending.ts';
import type { RoomQueries } from '../../src/match/queries.ts';
import type { MatchRoom, RoomCommand } from '../../src/match/room.ts';
import { FakeConnection, FakePendingStore, FakePersistence, T0, type Event } from './fakes.ts';

// T019: the rooms a process holds, over fake storage, a fake lease directory and real timers.
// Identities and handles are made up.

const entry = refbidV1 as AnyGameEntry;
const MATCH = '01FIXTUREMANAGER000000001';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

class FakeDirectory implements RoomDirectory {
  readonly nodeId = 'a';
  readonly leaseTtlMs = 15_000;
  readonly leases = new Map<string, string>();
  renewals = 0;
  lost = false;

  async acquire(matchId: string): Promise<AcquireResult> {
    const holder = this.leases.get(matchId);
    if (holder !== undefined && holder !== this.nodeId) return { ok: false, holder };
    this.leases.set(matchId, this.nodeId);
    return { ok: true };
  }

  async renew(matchId: string): Promise<boolean> {
    this.renewals += 1;
    return !this.lost && this.leases.get(matchId) === this.nodeId;
  }

  async release(matchId: string): Promise<void> {
    if (this.leases.get(matchId) === this.nodeId) this.leases.delete(matchId);
  }

  async holder(matchId: string): Promise<string | null> {
    return this.leases.get(matchId) ?? null;
  }

  socketUrl(matchId: string, node: string): string {
    return `wss://web.fixture.example/ws/m/${node}/${matchId}`;
  }
}

function fakeQueries(persistence: FakePersistence, counts: { basics: number }, nodes: (string | null)[]): RoomQueries {
  const status = () => (persistence.status === 'closed' ? 'aborted' : persistence.status);
  return {
    findOpenByCode: () => Promise.reject(new Error('not used')),
    access: () => Promise.reject(new Error('not used')),
    handleOf: () => Promise.reject(new Error('not used')),
    sessionEndsAt: () => Promise.reject(new Error('not used')),
    sessionsEndAt: () => Promise.reject(new Error('not used')),
    openMatchIds: () => Promise.reject(new Error('not used')),
    async basics(matchId) {
      counts.basics += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (matchId !== MATCH || persistence.lobby === null) return null;
      return { gameId: persistence.lobby.gameId, rulesVersion: persistence.lobby.rulesVersion, status: status() };
    },
    async loadLobby(matchId) {
      const s = status();
      if (matchId !== MATCH || persistence.lobby === null || s === 'finished' || s === 'aborted') return null;
      return clone(persistence.lobby);
    },
    async setNode(_matchId, nodeId) {
      nodes.push(nodeId);
    },
  };
}

function lobby(): Lobby {
  const made = createLobby(entry, {
    matchId: MATCH,
    code: 'MGTEST',
    host: { userId: 'u0', handle: 'player-zero' },
    options: { variant: 'sealed', teams: false },
    seatCount: 2,
    clockPreset: 'standard',
    now: T0,
  });
  if (!made.ok) throw new Error('fixture lobby refused');
  return made.lobby;
}

const managers: RoomManager[] = [];

function setup(options: { endedGraceMs?: number; renewEveryMs?: number; now?: () => number; pending?: PendingStore } = {}) {
  const events: Event[] = [];
  const persistence = new FakePersistence(events);
  const directory = new FakeDirectory();
  const counts = { basics: 0 };
  const nodes: (string | null)[] = [];
  const lines: string[] = [];
  const manager = new RoomManager({
    entries: [entry],
    persistence,
    queries: fakeQueries(persistence, counts, nodes),
    directory,
    hostSettings: { ...DEFAULT_HOST_SETTINGS, countdownMs: 0 },
    log: (line) => lines.push(line),
    ...options,
  });
  managers.push(manager);
  let id = 0;
  const command = async (room: MatchRoom, conn: FakeConnection, t: RoomCommand['t'], d: unknown = {}) => {
    id += 1;
    await room.command(conn, { id: `m${id}`, t, d } as RoomCommand);
    await room.settled();
  };
  const conn = (name: string, userId: string) => new FakeConnection(events, name, userId, `handle-${userId}`);
  return { manager, persistence, directory, counts, nodes, lines, events, command, conn };
}

const hand = (conn: FakeConnection): number[] => {
  const picture = conn.inbox.filter((msg) => msg.t === 'match.step' || msg.t === 'match.sync').at(-1)!;
  return (picture.d as { view: { hand: number[] } }).view.hand;
};

/** A running match of u0 and u1 with one resolved step. */
async function runningMatch(t: ReturnType<typeof setup>) {
  const created = await t.manager.create(lobby());
  if (!created.ok) throw new Error('not created');
  const room = created.room;
  const a = t.conn('a', 'u0');
  const b = t.conn('b', 'u1');
  await room.join(a);
  await room.join(b);
  await t.command(room, b, 'lobby.seat', { seat: 1 });
  await t.command(room, a, 'start');
  for (const conn of [a, b]) await t.command(room, conn, 'act', { step: 0, action: { bid: hand(conn)[0] } });
  expect(t.persistence.steps.map((step) => step.step)).toEqual([1]);
  return { room, a, b };
}

const until = async (test: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.stop();
});

describe('the room manager (T019)', () => {
  it('makes a room: stored, leased, held and mirrored; a code another room holds is CODE_TAKEN and takes nothing', async () => {
    const t = setup();
    const created = await t.manager.create(lobby());
    expect(created.ok).toBe(true);
    expect(t.persistence.count('createRoom')).toBe(1);
    expect(t.directory.leases.get(MATCH)).toBe('a');
    expect(t.nodes).toEqual(['a']);
    expect(t.manager.find(MATCH)).toBe(created.ok ? created.room : undefined);
    expect(t.manager.list()).toHaveLength(1);
    expect((await t.manager.obtain(MATCH)).ok).toBe(true);
    expect(t.counts.basics).toBe(0);

    const taken = setup();
    (taken.persistence as { createRoom: unknown }).createRoom = async () => ({ ok: false as const, reason: 'CODE_TAKEN' as const });
    expect(await taken.manager.create(lobby())).toEqual({ ok: false, reason: 'CODE_TAKEN' });
    expect(taken.directory.leases.size).toBe(0);
    expect(taken.manager.list()).toEqual([]);
  });

  it('takes the lease before storing a room: with the directory down nothing is stored, and a failed store gives the lease back', async () => {
    // Review of PR #48, finding 4.
    const down = setup();
    down.directory.acquire = () => Promise.reject(new Error('redis down'));
    await expect(down.manager.create(lobby())).rejects.toThrow('redis down');
    expect(down.persistence.count('createRoom')).toBe(0);
    expect(down.manager.list()).toEqual([]);

    const unstored = setup();
    (unstored.persistence as { createRoom: unknown }).createRoom = () => Promise.reject(new Error('db down'));
    await expect(unstored.manager.create(lobby())).rejects.toThrow('db down');
    expect(unstored.directory.leases.size).toBe(0);
    expect(unstored.manager.list()).toEqual([]);
  });

  it('answers an unknown match, one held elsewhere and one that has ended without taking anything up', async () => {
    const t = setup();
    expect(await t.manager.obtain('no-such-match')).toEqual({ ok: false, reason: 'not-found' });
    t.persistence.lobby = lobby();
    t.directory.leases.set(MATCH, 'b');
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'elsewhere', node: 'b' });
    t.directory.leases.clear();
    t.persistence.status = 'finished';
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'over' });
    expect(t.directory.leases.size).toBe(0);
    expect(t.manager.list()).toEqual([]);
  });

  it('takes a waiting room up from storage once for callers at the same time', async () => {
    const t = setup();
    t.persistence.lobby = lobby();
    const [first, second] = await Promise.all([t.manager.obtain(MATCH), t.manager.obtain(MATCH)]);
    expect(first.ok && second.ok && first.room === second.room).toBe(true);
    expect(t.counts.basics).toBe(1);
    expect(t.directory.leases.get(MATCH)).toBe('a');
    const a = t.conn('a', 'u0');
    if (!first.ok) throw new Error('not obtained');
    await first.room.join(a);
    expect(a.last('lobby.state')!.d.you).toMatchObject({ seat: 0, host: true });
  });

  it('drops a room that failed, releasing its lease, and the next connection rebuilds it from storage', async () => {
    const t = setup();
    const { room, a, b } = await runningMatch(t);
    // The step's write fails, and so does the rebuild's read: the room fails.
    t.persistence.failNext('persistStep');
    t.persistence.failNext('load');
    for (const conn of [a, b]) await t.command(room, conn, 'act', { step: 1, action: { bid: hand(conn)[0] } });
    expect(room.status).toBe('failed');
    expect([a.closed, b.closed]).toEqual([1012, 1012]);
    await until(() => !t.directory.leases.has(MATCH), 'the lease released');
    expect(t.manager.find(MATCH)).toBeUndefined();
    expect(t.manager.list()).toEqual([]);
    expect(t.nodes.at(-1)).toBeNull();

    // The players come back: the match is taken up again as stored, one step resolved.
    const obtained = await t.manager.obtain(MATCH);
    if (!obtained.ok) throw new Error(`not obtained: ${obtained.reason}`);
    expect(obtained.room).not.toBe(room);
    expect(obtained.room.status).toBe('live');
    expect(t.directory.leases.get(MATCH)).toBe('a');
    expect(t.nodes.at(-1)).toBe('a');
    const a2 = t.conn('a2', 'u0');
    const b2 = t.conn('b2', 'u1');
    await obtained.room.join(a2);
    await obtained.room.join(b2);
    const sync = a2.last('match.sync')!;
    expect(sync.d).toMatchObject({ step: 1, phase: 'running', you: { seat: 0 } });
    expect(b2.last('match.sync')!.d.seats.map((seat) => seat.connected)).toEqual([true, true]);
    // And the match goes on.
    for (const conn of [a2, b2]) await t.command(obtained.room, conn, 'act', { step: 1, action: { bid: hand(conn)[0] } });
    expect(t.persistence.steps.map((step) => step.step)).toEqual([1, 2]);
    expect(b2.last('match.step')!.d.step).toBe(2);
  });

  it('drops a room that closed without a match at once, and one whose match ended after the grace', async () => {
    const t = setup({ endedGraceMs: 40 });
    const created = await t.manager.create(lobby());
    if (!created.ok) throw new Error('not created');
    const a = t.conn('a', 'u0');
    await created.room.join(a);
    await t.command(created.room, a, 'lobby.leave');
    await until(() => t.manager.list().length === 0, 'the closed room dropped');
    expect(t.directory.leases.size).toBe(0);
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'over' });

    const e = setup({ endedGraceMs: 40 });
    const { room, a: ea, b: eb } = await runningMatch(e);
    await e.command(room, ea, 'resign');
    await e.command(room, eb, 'resign');
    expect(ea.last('match.end')).toBeDefined();
    // Still held for late connections, which get the picture and the stored end.
    expect(e.manager.find(MATCH)).toBe(room);
    const late = e.conn('late', 'u1');
    await room.join(late);
    expect(late.inbox.map((msg: ServerMessage) => msg.t)).toEqual(['match.sync', 'match.end']);
    expect([ea.closed, eb.closed, late.closed]).toEqual([null, null, null]);
    await until(() => e.manager.list().length === 0, 'the ended room dropped');
    expect(e.directory.leases.size).toBe(0);
    // Nothing answers them any more, so the connections still open are closed with 1000 (review of
    // PR #48, finding 1).
    expect([ea.closed, eb.closed, late.closed]).toEqual([1000, 1000, 1000]);
  });

  it('renews the leases it holds; a lost lease lets the room go without writing, closing its connections with 1012 (T048)', async () => {
    const t = setup({ renewEveryMs: 10 });
    const { room, a, b } = await runningMatch(t);
    t.manager.start();
    await until(() => t.directory.renewals >= 2, 'renewals');
    expect(t.manager.find(MATCH)).toBe(room);
    const writes = t.persistence.calls.length;
    // Another node holds the lease now.
    t.directory.leases.set(MATCH, 'b');
    await until(() => t.manager.list().length === 0, 'the room let go');
    expect([a.closed, b.closed]).toEqual([1012, 1012]);
    // Logged once: the room is gone, and nothing renews it again.
    const renewals = t.directory.renewals;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.lines.filter((line) => line.includes('"lease_lost"'))).toHaveLength(1);
    expect(t.directory.renewals).toBe(renewals);
    // Nothing written, the other node's lease left alone, the mirror untouched.
    expect(t.persistence.calls.length).toBe(writes);
    expect(t.directory.leases.get(MATCH)).toBe('b');
    expect(t.nodes.at(-1)).toBe('a');
    // A command or a timer that comes late does nothing.
    await room.command(a, { id: 'late', t: 'act', d: { step: 1, action: { bid: hand(a)[0] } } } as RoomCommand);
    expect(t.persistence.calls.length).toBe(writes);
    // The lease is not taken again here while the other node holds it.
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'elsewhere', node: 'b' });
  });

  it('a lease not confirmed for its time to live less one interval and a margin counts as lost; a shorter outage does not', async () => {
    // The manager's clock moves only when the test moves it, so a slow machine changes nothing.
    // Time to live 120 ms, renewed every 10 ms: let go after 120 − 10 − 10 = 100 ms unconfirmed.
    let clock = 1_800_000_000_000;
    const t = setup({ renewEveryMs: 10, now: () => clock });
    const { room } = await runningMatch(t);
    const directory = t.directory as FakeDirectory & { leaseTtlMs: number };
    (directory as { leaseTtlMs: number }).leaseTtlMs = 120;
    let failing = true;
    const renew = directory.renew.bind(directory);
    directory.renew = async (matchId) => {
      if (failing) {
        directory.renewals += 1;
        throw new Error('redis away');
      }
      return renew(matchId);
    };
    t.manager.start();
    clock += 90;
    await until(() => directory.renewals >= 3, 'failed renewals');
    expect(t.manager.find(MATCH)).toBe(room);
    expect(t.lines.some((line) => line.includes('"lease_renew_failed"'))).toBe(true);
    failing = false;
    await until(() => directory.renewals >= 6, 'renewals again');
    // Confirmed again: another 90 ms of failures is still short of the limit.
    failing = true;
    const before = directory.renewals;
    clock += 90;
    await until(() => directory.renewals >= before + 3, 'failed renewals again');
    expect(t.manager.find(MATCH)).toBe(room);
    clock += 10;
    await until(() => t.manager.list().length === 0, 'the room let go');
    expect(t.lines.filter((line) => line.includes('"lease_lost"'))).toHaveLength(1);
    // A lease this node could not confirm is not released (it runs out by itself, or is already
    // another node's), and the mirror is not touched.
    expect(directory.leases.get(MATCH)).toBe('a');
    expect(t.nodes.at(-1)).toBe('a');
  });

  it('a renewal that hangs gets no second one beside it, and its lease is let go once unconfirmed too long (review of PR #51, finding 1)', async () => {
    let clock = 1_800_000_000_000;
    const t = setup({ renewEveryMs: 10, now: () => clock });
    const { room, a } = await runningMatch(t);
    const directory = t.directory as FakeDirectory & { leaseTtlMs: number };
    (directory as { leaseTtlMs: number }).leaseTtlMs = 120;
    let sent = 0;
    directory.renew = () => {
      sent += 1;
      return new Promise<boolean>(() => {});
    };
    t.manager.start();
    await until(() => t.lines.filter((line) => line.includes('"lease_renew_slow"')).length >= 3, 'rounds with the renewal unanswered');
    expect(sent).toBe(1);
    expect(t.manager.find(MATCH)).toBe(room);
    clock += 100;
    await until(() => t.manager.list().length === 0, 'the room let go');
    expect(a.closed).toBe(1012);
    expect(t.lines.filter((line) => line.includes('"lease_lost"'))).toHaveLength(1);
    expect(sent).toBe(1);
  });

  it('a renewal counts from when it was sent, not from when its answer came (review of PR #51, finding 3)', async () => {
    let clock = 1_800_000_000_000;
    const t = setup({ renewEveryMs: 10, now: () => clock });
    const { room } = await runningMatch(t);
    const directory = t.directory as FakeDirectory & { leaseTtlMs: number };
    (directory as { leaseTtlMs: number }).leaseTtlMs = 120;
    let answer: ((held: boolean) => void) | null = null;
    let failing = false;
    directory.renew = () => {
      if (failing) return Promise.reject(new Error('redis away'));
      return new Promise<boolean>((resolve) => (answer = resolve));
    };
    t.manager.start();
    await until(() => answer !== null, 'a renewal sent');
    // The answer comes 90 ms after the renewal was sent; then renewals fail.
    clock += 90;
    failing = true;
    answer!(true);
    // 10 ms later the lease has been unconfirmed 100 ms since the renewal was sent: let go.
    clock += 10;
    await until(() => t.manager.list().length === 0, 'the room let go');
    expect(t.manager.find(MATCH)).toBeUndefined();
    void room;
  });

  it('a lost lease while a step is being written: once the write is done the room writes and sends nothing more (review of PR #51, finding 8)', async () => {
    const events: Event[] = [];
    const pending = new FakePendingStore(events);
    const t = setup({ renewEveryMs: 10, pending });
    const { room, a, b } = await runningMatch(t);
    const release = t.persistence.hold('persistStep');
    await t.command(room, a, 'act', { step: 1, action: { bid: hand(a)[0] } });
    void room.command(b, { id: 'held', t: 'act', d: { step: 1, action: { bid: hand(b)[0] } } } as RoomCommand);
    await until(() => t.persistence.count('persistStep') === 2, 'the write started');
    t.manager.start();
    t.directory.leases.set(MATCH, 'b');
    await until(() => t.manager.list().length === 0, 'the room let go');
    expect([a.closed, b.closed]).toEqual([1012, 1012]);
    const calls = t.persistence.calls.length;
    const sent = t.events.filter((event) => event.k === 'send').length;
    const storeCalls = pending.calls.length;
    release();
    await room.settled();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.persistence.calls.length).toBe(calls);
    expect(t.events.filter((event) => event.k === 'send').length).toBe(sent);
    expect(pending.calls.length).toBe(storeCalls);
    expect(t.directory.leases.get(MATCH)).toBe('b');
  });

  it('a stop while the last leave is being written: the match end is not stored after it (review of PR #51, finding 8)', async () => {
    const t = setup();
    const { room, a, b } = await runningMatch(t);
    await t.command(room, a, 'resign');
    const release = t.persistence.hold('persistLeave');
    void room.command(b, { id: 'last', t: 'resign', d: {} } as RoomCommand);
    await until(() => t.persistence.count('persistLeave') === 2, 'the leave being written');
    const stopped = t.manager.stop();
    expect([a.closed, b.closed]).toEqual([1012, 1012]);
    const sent = t.events.filter((event) => event.k === 'send').length;
    release();
    await stopped;
    expect(t.persistence.count('finish')).toBe(0);
    expect(t.events.filter((event) => event.k === 'send').length).toBe(sent);
    expect(t.directory.leases.size).toBe(0);
  });

  it('a stop waits for a take-up in progress and lets go of what it took; nothing is made or taken up after it (review of PR #51, finding 4)', async () => {
    const t = setup();
    const { room, a, b } = await runningMatch(t);
    // The room fails and is dropped; a connection takes it up again from storage, slowly.
    t.persistence.failNext('persistStep');
    t.persistence.failNext('load');
    for (const conn of [a, b]) await t.command(room, conn, 'act', { step: 1, action: { bid: hand(conn)[0] } });
    await until(() => !t.directory.leases.has(MATCH), 'the failed room let go');
    const release = t.persistence.hold('load');
    const loads = t.persistence.count('load');
    const taking = t.manager.obtain(MATCH);
    await until(() => t.persistence.count('load') === loads + 1, 'the take-up reading storage');
    expect(t.directory.leases.get(MATCH)).toBe('a');
    const mirrored = t.nodes.length;
    const stopped = t.manager.stop();
    release();
    await stopped;
    // The stop waited for it: by the time it is done the room is let go and its lease released.
    expect(t.manager.list()).toEqual([]);
    expect(t.directory.leases.size).toBe(0);
    expect(t.nodes.at(-1)).toBeNull();
    // Never shown as this node's after the stop, and not reported as taken up.
    expect(t.nodes.slice(mirrored)).not.toContain('a');
    expect(await taking).toEqual({ ok: false, reason: 'unavailable' });
    expect(t.lines.filter((line) => line.includes('"room_taken_up"'))).toEqual([]);
    // After the stop: nothing is taken up, and nothing is made; not even a lease is asked for.
    let asked = 0;
    const acquire = t.directory.acquire.bind(t.directory);
    t.directory.acquire = (matchId) => {
      asked += 1;
      return acquire(matchId);
    };
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'unavailable' });
    await expect(t.manager.create({ ...lobby(), matchId: 'another-match', code: 'MGTST2' })).rejects.toThrow('stopped');
    expect(asked).toBe(0);
    expect(t.directory.leases.size).toBe(0);
  });

  it('a take-up still in progress when the stop has stopped waiting lets go of its room itself', async () => {
    const t = setup();
    t.persistence.lobby = lobby();
    t.persistence.status = 'running';
    // A waiting room's rows are read through the queries; hold the lease answer instead.
    const acquire = t.directory.acquire.bind(t.directory);
    let answer: (() => void) | null = null;
    t.directory.acquire = async (matchId) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return acquire(matchId);
    };
    t.persistence.status = 'waiting';
    const taking = t.manager.obtain(MATCH);
    await until(() => answer !== null, 'the take-up asking for the lease');
    await t.manager.stop();
    answer!();
    expect(await taking).toEqual({ ok: false, reason: 'unavailable' });
    expect(t.manager.list()).toEqual([]);
    expect(t.directory.leases.size).toBe(0);
  }, 10_000);

  it('a stop closes every connection with 1012, lets the write in progress finish, then releases the leases (T046)', async () => {
    const t = setup({ renewEveryMs: 10 });
    const { room, a, b } = await runningMatch(t);
    t.manager.start();
    // The second step's write is in progress when the stop comes.
    const release = t.persistence.hold('persistStep');
    await room.command(a, { id: 's-a', t: 'act', d: { step: 1, action: { bid: hand(a)[0] } } } as RoomCommand);
    void room.command(b, { id: 's-b', t: 'act', d: { step: 1, action: { bid: hand(b)[0] } } } as RoomCommand);
    await until(() => t.persistence.count('persistStep') === 2, 'the write started');
    const stopped = t.manager.stop();
    expect([a.closed, b.closed]).toEqual([1012, 1012]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The lease is held until the write is done.
    expect(t.directory.leases.get(MATCH)).toBe('a');
    release();
    await stopped;
    expect(t.persistence.steps.map((step) => step.step)).toEqual([1, 2]);
    expect(t.directory.leases.size).toBe(0);
    expect(t.nodes.at(-1)).toBeNull();
    expect(t.manager.list()).toEqual([]);
    // Nothing after the stored step went out, and nothing is taken up any more.
    expect(a.of('match.step').some((msg) => msg.d.step === 2)).toBe(false);
    expect(await t.manager.obtain(MATCH)).toEqual({ ok: false, reason: 'unavailable' });
    const renewals = t.directory.renewals;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(t.directory.renewals).toBe(renewals);
  });
});
