import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BotDefinition, GameTypes, HostInput } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { ServerMessage, type ServerMessage as Message } from '@chosen8/protocol';
import { describe, expect, it, vi } from 'vitest';
import { CLOSE_DONE, CLOSE_RESTARTING } from '../../src/match/room.ts';
import { SEED, harness, lowestCard, openStep, seatedRoom, type Event, type FakeConnection, type Harness } from './fakes.ts';

// T015 and T017: the room with fake I/O (research R3; 002 host contract, section 12), played with
// the reference game and its real bots. Identities, handles and the seed are made up.

// Every input the room feeds the host, in order: the room's own decisions are visible only here
// when the host ignores an input that changes nothing (a `conn` for a seat already up).
const { fed } = vi.hoisted(() => ({ fed: [] as HostInput[] }));
vi.mock('@chosen8/engine', async (importOriginal) => {
  const engine = await importOriginal<typeof import('@chosen8/engine')>();
  return {
    ...engine,
    reduceHost: (...args: Parameters<typeof engine.reduceHost>) => {
      fed.push(args[1]);
      return engine.reduceHost(...args);
    },
  };
});

type ViewOf = { seat: number | null; hand: number[] | null };

const viewOf = (msg: Message): ViewOf => (msg.d as { view: ViewOf }).view;
const sendsTo = (events: readonly Event[], conn: string) =>
  events.filter((event): event is Extract<Event, { k: 'send' }> => event.k === 'send' && event.conn === conn).map((event) => event.msg);
const indexOf = (events: readonly Event[], match: (event: Event) => boolean): number => events.findIndex(match);

/** Every human seat bids its lowest card for the open decision; bots answer when flushed. */
async function playRound(h: Harness, players: readonly FakeConnection[]): Promise<boolean> {
  const step = openStep(players[0]!);
  if (step === null) return false;
  for (const conn of players) {
    if (openStep(conn) === null) continue;
    await h.command(conn, 'act', { step, action: { bid: lowestCard(conn) } });
  }
  await h.flush();
  return true;
}

async function playToEnd(h: Harness, players: readonly FakeConnection[]): Promise<void> {
  for (let round = 0; round < 40 && h.room.status === 'live'; round += 1) {
    if (!(await playRound(h, players))) break;
  }
}

describe('the room with fake I/O (T015, T017)', () => {
  describe('while it waits', () => {
    it('stores a lobby change before it answers and before anyone gets the new lobby', async () => {
      const h = harness();
      const a = h.conn('a', 'u0', 'player-zero');
      const v = h.conn('v', 'u1', 'player-one');
      await h.join(a);
      await h.join(v);
      expect(a.last('lobby.state')!.d.you).toEqual({ userId: 'u0', handle: 'player-zero', role: 'player', seat: 0, host: true, removed: false });
      expect(v.last('lobby.state')!.d.you).toMatchObject({ role: 'visitor', seat: null, host: false });

      const release = h.persistence.hold('saveLobby');
      const sent = h.send(v, 'lobby.seat', { seat: 1 }, 'sit-1');
      await new Promise((resolve) => setImmediate(resolve));
      expect(v.answerTo('sit-1')).toEqual([]);
      expect(a.of('lobby.state')).toHaveLength(1);
      release();
      await sent.done;
      const saved = indexOf(h.events, (e) => e.k === 'write' && e.what === 'saveLobby');
      const acked = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'ack' && e.msg.re === 'sit-1');
      const told = indexOf(h.events, (e) => e.k === 'send' && e.conn === 'a' && e.msg.t === 'lobby.state' && e.msg.d.seats[1]!.occupant !== null);
      expect(saved).toBeGreaterThanOrEqual(0);
      expect(acked).toBeGreaterThan(saved);
      expect(told).toBeGreaterThan(acked);
      expect(v.last('lobby.state')!.d.you).toMatchObject({ role: 'player', seat: 1 });

      // A repeated id gets its first answer and changes nothing.
      await h.command(v, 'lobby.seat', { seat: 2 }, 'sit-1');
      expect(v.answerTo('sit-1').map((m) => m.t)).toEqual(['ack', 'ack']);
      expect(h.persistence.count('saveLobby')).toBe(1);
    });

    it('answers match commands with NOT_RUNNING, and refusals with the lobby\'s code', async () => {
      const h = harness();
      const a = h.conn('a', 'u0');
      const v = h.conn('v', 'u1');
      await h.join(a);
      await h.join(v);
      const act = await h.command(a, 'act', { step: 0, action: { bid: 1 } });
      expect(a.answerTo(act)).toMatchObject([{ t: 'err', d: { code: 'NOT_RUNNING' } }]);
      const bot = await h.command(v, 'lobby.bot', { seat: 1, botId: 'heuristic' });
      expect(v.answerTo(bot)).toMatchObject([{ t: 'err', d: { code: 'NOT_HOST' } }]);
      const start = await h.command(a, 'start');
      expect(a.answerTo(start)).toMatchObject([{ t: 'err', d: { code: 'SEATS_EMPTY' } }]);
      expect(h.persistence.count('saveLobby')).toBe(0);
    });

    it('closes when its last player leaves: stored, then lobby.closed, then 1000', async () => {
      const h = harness();
      const a = h.conn('a', 'u0');
      const v = h.conn('v', 'u1');
      await h.join(a);
      await h.join(v);
      await h.command(a, 'lobby.leave');
      expect(h.persistence.status).toBe('closed');
      for (const conn of [a, v]) {
        expect(conn.last('lobby.closed')!.d).toEqual({ reason: 'empty' });
        expect(conn.closed).toBe(CLOSE_DONE);
      }
      expect(h.room.status).toBe('closed');
      expect(await h.room.join(h.conn('late', 'u2'))).toEqual({ ok: false, code: 'ROOM_CLOSED' });
    });

    it('closes an idle room on the lobby tick, and not before', async () => {
      const h = harness();
      const a = h.conn('a', 'u0');
      await h.join(a);
      await h.room.tickLobby();
      expect(h.room.status).toBe('waiting');
      h.setNow(h.now + 30 * 60 * 1000);
      await h.room.tickLobby();
      expect(a.last('lobby.closed')!.d).toEqual({ reason: 'idle' });
      expect(h.persistence.status).toBe('closed');
    });

    it('logs a start the lobby refuses for the server\'s own config as an error with the match id and the engine\'s code', async () => {
      const { h, a } = await seatedRoom({ newSeed: () => 'not-a-seed' });
      const start = await h.command(a, 'start');
      expect(a.answerTo(start)).toMatchObject([{ t: 'err', d: { code: 'ROOM_INVALID', detail: { config: expect.any(String) } } }]);
      const errors = h.lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line['level'] === 'error');
      expect(errors).toEqual([{ level: 'error', msg: 'room_start_refused', matchId: h.room.matchId, code: (a.answerTo(start)[0]!.d as { detail: { config: string } }).detail.config }]);
      expect(h.room.status).toBe('waiting');
      expect(h.persistence.count('start')).toBe(0);
    });
  });

  describe('the start', () => {
    it('stores the start (seed, seats, step-0 snapshot) before it answers or sends anything of the match', async () => {
      const { h, a, b } = await seatedRoom();
      const release = h.persistence.hold('start');
      const sent = h.send(a, 'start', {}, 'go');
      await new Promise((resolve) => setImmediate(resolve));
      expect(a.answerTo('go')).toEqual([]);
      expect(a.of('match.step')).toHaveLength(0);
      expect(b.of('match.step')).toHaveLength(0);
      release();
      await sent.done;
      const stored = indexOf(h.events, (e) => e.k === 'write' && e.what === 'start');
      const firstStep = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'match.step');
      const acked = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'ack' && e.msg.re === 'go');
      expect(stored).toBeGreaterThanOrEqual(0);
      expect(acked).toBeGreaterThan(stored);
      expect(firstStep).toBeGreaterThan(stored);
      expect(h.persistence.seed).toBe(SEED);
      expect(h.persistence.lobby!.seats.map((seat) => seat.occupant?.kind)).toEqual(['human', 'human', 'bot']);
      expect(h.room.status).toBe('live');
      // Lobby commands are over.
      const late = await h.command(b, 'lobby.leave');
      expect(b.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'MATCH_STARTED' } }]);
    });

    it('with spectators off closes the visitors at the start and turns away a spectator after it', async () => {
      const { h, a } = await seatedRoom({ spectatorsAllowed: false });
      const v = h.conn('v', 'u9');
      await h.join(v);
      await h.command(a, 'start');
      expect(v.closed).toBe(CLOSE_DONE);
      expect(v.of('match.step')).toHaveLength(0);
      expect(await h.room.join(h.conn('w', 'u8'))).toEqual({ ok: false, code: 'SPECTATORS_OFF' });
    });
  });

  describe('the effect executor', () => {
    it('carries out a step\'s effects in order, and the next input waits until they are done', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await h.flush();   // the bot answers decision 0
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      const release = h.persistence.hold('persistStep');
      const last = h.send(b, 'act', { step: 0, action: { bid: lowestCard(b) } }, 'last');
      const sync = h.send(a, 'sync', {}, 'meanwhile');
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      // The step is resolving and its write is held: nothing of step 1, and the next input waits.
      expect(a.of('match.step').filter((m) => m.d.step === 1)).toHaveLength(0);
      expect(a.answerTo('meanwhile')).toEqual([]);
      release();
      await Promise.all([last.done, sync.done]);
      const written = indexOf(h.events, (e) => e.k === 'write' && e.what === 'persistStep' && e.step === 1);
      const firstSent = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'match.step' && e.msg.d.step === 1);
      const answered = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'ack' && e.msg.re === 'meanwhile');
      expect(written).toBeGreaterThanOrEqual(0);
      expect(firstSent).toBeGreaterThan(written);
      expect(answered).toBeGreaterThan(firstSent);
      // The step's record carries the next deadline from the same result's `schedule`.
      const call = h.persistence.calls.find((c) => c.what === 'persistStep')!;
      expect(call.args[2]).toBe([...h.timers.values()][0]!.at);
    });

    it('stores a leave before its seat message and before the answer', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } });
      const release = h.persistence.hold('persistLeave');
      const resign = h.send(b, 'resign', {}, 'bye');
      await new Promise((resolve) => setImmediate(resolve));
      expect(a.of('match.seat')).toHaveLength(0);
      expect(b.answerTo('bye')).toEqual([]);
      release();
      await resign.done;
      const written = indexOf(h.events, (e) => e.k === 'write' && e.what === 'persistLeave' && e.seat === 1);
      const acked = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'ack' && e.msg.re === 'bye');
      const seat = indexOf(h.events, (e) => e.k === 'send' && e.msg.t === 'match.seat' && e.msg.d.seat === 1);
      expect(acked).toBeGreaterThan(written);
      expect(seat).toBeGreaterThan(written);
      expect(a.last('match.seat')!.d).toEqual({ seat: 1, controller: 'bot', connected: true, left: 'resigned' });
      // A second resign: the host answers, nothing is written twice.
      const again = await h.command(b, 'resign');
      expect(b.answerTo(again)).toMatchObject([{ t: 'err', d: { code: 'SEAT_NOT_CONTROLLED' } }]);
      expect(h.persistence.count('persistLeave')).toBe(1);
    });

    it('keeps one timer per match, replaced by each schedule, and none after the end', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      expect(h.timers.size).toBe(1);
      const first = h.timersSet;
      await playToEnd(h, [a, b]);
      expect(h.timersSet).toBeGreaterThan(first);
      expect(h.maxActiveTimers).toBe(1);
      expect(h.timers.size).toBe(0);
    });

    it('feeds a tick when the timer fires: a silent seat is played by the stand-in', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.flush();
      // Seat 1 never acted: after its turn time and bank it is a no-show, and its seat is a bot's.
      await h.advance(30_000 + 60_000);
      expect(a.of('match.seat').map((m) => m.d)).toContainEqual({ seat: 1, controller: 'bot', connected: true, left: 'noShow' });
      expect(h.persistence.leaves).toMatchObject([{ seat: 1, how: 'noShow', step: 0 }]);
      await h.flush();
      expect(a.of('match.step').map((m) => m.d.step)).toContain(1);
      const late = await h.command(b, 'act', { step: 1, action: { bid: lowestCard(b) } });
      expect(b.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'SEAT_NOT_CONTROLLED' } }]);
    });
  });

  describe('a failed write', () => {
    it('drops the host state, rebuilds it with resumeHost and sends nothing of the failed step', async () => {
      const { h, a, b } = await seatedRoom();
      const spectator = h.conn('s', 'u7');
      await h.join(spectator);
      await h.command(a, 'start');
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } });
      // The bot's answer is the last one: its step's write fails.
      h.persistence.failNext('persistStep');
      const before = h.events.length;
      await h.flush();
      const after = h.events.slice(before);
      expect(after.some((e) => e.k === 'send' && e.msg.t === 'match.step' && e.msg.d.step === 1)).toBe(false);
      expect(h.persistence.count('load')).toBe(1);
      expect(h.persistence.steps).toHaveLength(0);
      expect(h.lines.map((line) => JSON.parse(line) as { msg: string })).toContainEqual(expect.objectContaining({ msg: 'room_write_failed', effect: 'persistStep' }));
      // Everyone has the match as storage has it: decision 0 open again, nothing submitted.
      for (const conn of [a, b, spectator]) {
        const sync = sendsTo(after, conn.id).filter((m) => m.t === 'match.sync').at(-1)!;
        expect(sync.d).toMatchObject({ phase: 'running', step: 0, mine: null, locked: [] });
      }
      // The players resend; the bot was asked again; the step resolves and is stored once.
      await playRound(h, [a, b]);
      expect(h.persistence.steps.map((s) => s.step)).toEqual([1]);
      expect(a.of('match.step').filter((m) => m.d.step === 1)).toHaveLength(1);
      expect(h.room.status).toBe('live');
    });

    it('feeds an unanswered command to the rebuilt host, so it gets its one answer', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      h.persistence.failNext('persistLeave');
      const bye = await h.command(b, 'resign', {}, 'bye');
      expect(b.answerTo(bye).map((m) => m.t)).toEqual(['ack']);
      expect(h.persistence.leaves).toMatchObject([{ seat: 1, how: 'resigned' }]);
      expect(a.of('match.seat').filter((m) => m.d.seat === 1 && m.d.left === 'resigned')).toHaveLength(1);
    });

    it('fails the room when the rebuild fails too: every connection is closed with 1012', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      h.persistence.failNext('persistLeave');
      h.persistence.failNext('load');
      await h.command(b, 'resign', {}, 'bye');
      expect(h.room.status).toBe('failed');
      expect([a.closed, b.closed]).toEqual([CLOSE_RESTARTING, CLOSE_RESTARTING]);
      expect(h.timers.size).toBe(0);
      const failed = h.lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line['msg'] === 'room_failed');
      expect(failed).toMatchObject({ level: 'error', matchId: h.room.matchId });
      expect(JSON.stringify(failed)).not.toContain('fake');   // the error's text is never logged
    });

    it('fails the room when the start cannot be stored, and sends nothing of the match', async () => {
      const { h, a, b } = await seatedRoom();
      h.persistence.failNext('start');
      await h.command(a, 'start');
      expect(h.room.status).toBe('failed');
      expect([...a.inbox, ...b.inbox].some((m) => m.t.startsWith('match.'))).toBe(false);
      expect([a.closed, b.closed]).toEqual([CLOSE_RESTARTING, CLOSE_RESTARTING]);
    });
  });

  describe('who gets what', () => {
    it('sends a seat\'s message to every connection of that seat and to no other', async () => {
      const { h, a, b } = await seatedRoom();
      const a2 = h.conn('a2', 'u0', 'player-zero');
      const spectator = h.conn('s', 'u7');
      await h.join(a2);
      await h.join(spectator);
      await h.command(a, 'start');
      await playToEnd(h, [a, b]);
      expect(h.room.status).toBe('ended');
      const seatOf: Record<string, number | null> = { a: 0, a2: 0, b: 1, s: null };
      for (const conn of [a, a2, b, spectator]) {
        const pictures = conn.inbox.filter((m) => m.t === 'match.step' || m.t === 'match.sync');
        expect(pictures.length).toBeGreaterThan(10);
        for (const msg of pictures) {
          expect(viewOf(msg).seat).toBe(seatOf[conn.id]);
          if (seatOf[conn.id] === null) expect(viewOf(msg).hand).toBeNull();
        }
      }
      // Both connections of seat 0 got the same step messages.
      const stepsOf = (conn: FakeConnection) => conn.of('match.step').map((m) => ({ step: m.d.step, view: m.d.view }));
      expect(stepsOf(a2)).toEqual(stepsOf(a));
      // Every message the room sent is a message of protocol version 1.
      for (const event of h.events) if (event.k === 'send') expect(ServerMessage.safeParse(event.msg).success).toBe(true);
    });

    it('sends a reply only to the connection that sent the command', async () => {
      const { h, a, b } = await seatedRoom();
      const a2 = h.conn('a2', 'u0', 'player-zero');
      await h.join(a2);
      await h.command(a, 'start');
      const bid = await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } }, 'mine');
      expect(a.answerTo(bid)).toMatchObject([{ t: 'ack' }]);
      expect(a2.answerTo(bid)).toEqual([]);
      expect(b.answerTo(bid)).toEqual([]);
      // The other tab learns of it from the lock, and its sync shows the submission.
      expect(a2.last('match.locked')!.d).toEqual({ step: 0, seats: [0] });
      await h.command(a2, 'sync');
      expect(a2.last('match.sync')!.d.mine).toEqual({ bid: lowestCard(a) });
      await h.command(b, 'sync');
      expect(b.last('match.sync')!.d.mine).toBeNull();
    });

    it('refuses act from a connection without a seat, and from a seat for another step', async () => {
      const { h, a } = await seatedRoom();
      const spectator = h.conn('s', 'u7');
      await h.join(spectator);
      await h.command(a, 'start');
      const watching = await h.command(spectator, 'act', { step: 0, action: { bid: 1 } });
      expect(spectator.answerTo(watching)).toMatchObject([{ t: 'err', d: { code: 'SEAT_NOT_CONTROLLED' } }]);
      const stale = await h.command(a, 'act', { step: 3, action: { bid: 1 } });
      expect(a.answerTo(stale)).toMatchObject([{ t: 'err', d: { code: 'STALE_STEP' } }]);
    });

    it('gives a joining player the host\'s picture for its seat, with who sits where', async () => {
      const { h, a } = await seatedRoom();
      await h.command(a, 'start');
      const late = h.conn('b2', 'u1', 'player-one');
      expect(await h.join(late)).toEqual({ ok: true, role: 'player' });
      const sync = late.last('match.sync')!.d;
      expect(sync.you).toEqual({ userId: 'u1', handle: 'player-one', role: 'player', seat: 1, host: false, removed: false });
      expect(sync.players).toEqual([
        { seat: 0, occupant: { kind: 'human', userId: 'u0', handle: 'player-zero' }, team: null },
        { seat: 1, occupant: { kind: 'human', userId: 'u1', handle: 'player-one' }, team: null },
        { seat: 2, occupant: { kind: 'bot', botId: 'heuristic', label: refbidV1.bots['heuristic']!.label }, team: null },
      ]);
      expect(viewOf(late.last('match.sync')!).seat).toBe(1);
    });
  });

  describe('bots', () => {
    it('answers for a bot seat on a later turn, as a botAction', async () => {
      const { h, a } = await seatedRoom();
      await h.command(a, 'start');
      expect(h.deferredCount).toBe(1);
      expect(a.of('match.locked')).toHaveLength(0);
      await h.flush();
      expect(a.last('match.locked')!.d).toEqual({ step: 0, seats: [2] });
    });

    it('a bot that throws answers nothing; the seat gets the default action at its deadline', async () => {
      const boom: BotDefinition<GameTypes> = { label: 'Boom', strength: 0, decide: () => { throw new Error('boom'); } };
      const entry: AnyGameEntry = { ...(refbidV1 as AnyGameEntry), bots: { ...refbidV1.bots, boom } };
      const { h, a, b } = await seatedRoom({ entry, bot: 'boom' });
      await h.command(a, 'start');
      await h.flush();
      expect(a.of('match.locked')).toHaveLength(0);
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } });
      expect(a.of('match.step').filter((m) => m.d.step === 1)).toHaveLength(0);
      await h.advance(2000);   // the bot's budget
      expect(a.last('match.locked')!.d.seats).toContain(2);
      expect(a.of('match.step').filter((m) => m.d.step === 1)).toHaveLength(1);
      expect(h.persistence.steps[0]!.batch).toContainEqual(expect.objectContaining({ seat: 2, by: 'default' }));
    });
  });

  describe('connections', () => {
    it('reports a seat up when its first connection opens and down when its last closes, and not in between', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      const seatMessages = () => b.of('match.seat').map((m) => m.d).filter((d) => d.seat === 0);
      fed.length = 0;
      const conns = () => fed.filter((input) => input.t === 'conn').map((input) => (input.t === 'conn' ? [input.seat, input.up] : []));
      const a2 = h.conn('a2', 'u0');
      await h.join(a2);
      expect(seatMessages()).toEqual([]);
      await h.room.leave(a);
      expect(seatMessages()).toEqual([]);
      expect(conns()).toEqual([]);
      await h.room.leave(a2);
      expect(seatMessages()).toEqual([{ seat: 0, controller: 'human', connected: false, left: null }]);
      expect(conns()).toEqual([[0, false]]);
      const a3 = h.conn('a3', 'u0');
      await h.join(a3);
      await h.join(h.conn('a4', 'u0'));
      expect(conns()).toEqual([[0, false], [0, true]]);
      expect(seatMessages()).toEqual([
        { seat: 0, controller: 'human', connected: false, left: null },
        { seat: 0, controller: 'human', connected: true, left: null },
      ]);
      // The returning connection's picture already shows it connected.
      expect(a3.last('match.sync')!.d.seats[0]!.connected).toBe(true);
    });

    it('starts the host with the seats that have a connection', async () => {
      const { h, a, b } = await seatedRoom();
      await h.room.leave(b);
      await h.command(a, 'start');
      await h.join(h.conn('b2', 'u1'));
      expect(a.of('match.seat').map((m) => m.d)).toEqual([{ seat: 1, controller: 'human', connected: true, left: null }]);
    });
  });

  describe('the end', () => {
    it('stores finish before match.end, once, and the end carries the outcome and the seed', async () => {
      const { h, a, b } = await seatedRoom();
      const spectator = h.conn('s', 'u7');
      await h.join(spectator);
      await h.command(a, 'start');
      const release = h.persistence.hold('finish');
      const playing = playToEnd(h, [a, b]);
      for (let i = 0; i < 200 && h.persistence.count('finish') === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(h.persistence.count('finish')).toBe(1);
      expect([...a.inbox, ...b.inbox, ...spectator.inbox].some((m) => m.t === 'match.end')).toBe(false);
      release();
      await playing;
      await h.room.settled();
      expect(h.persistence.results).toHaveLength(1);
      const stored = indexOf(h.events, (e) => e.k === 'write' && e.what === 'finish');
      for (const conn of [a, b, spectator]) {
        const end = indexOf(h.events, (e) => e.k === 'send' && e.conn === conn.id && e.msg.t === 'match.end');
        expect(end).toBeGreaterThan(stored);
        expect(conn.last('match.end')!.d).toEqual({ end: 'complete', step: 13, outcome: h.persistence.results[0]!.outcome, seed: SEED });
      }
      // After the end a command is answered NOT_RUNNING, and sync shows the end.
      const late = await h.command(a, 'act', { step: 13, action: { bid: 1 } });
      expect(a.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'NOT_RUNNING' } }]);
      await h.command(spectator, 'sync');
      expect(spectator.last('match.sync')!.d).toMatchObject({ phase: 'finished', end: { how: 'complete' }, mine: null });
    });

    it('stores an abort before match.end: every human left before anyone acted', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await h.command(a, 'resign');
      const release = h.persistence.hold('abort');
      const last = h.send(b, 'resign');
      await new Promise((resolve) => setImmediate(resolve));
      expect(a.of('match.end')).toHaveLength(0);
      release();
      await last.done;
      expect(h.persistence.aborts).toMatchObject([{ reason: 'never-started' }]);
      expect(a.last('match.end')!.d).toEqual({ end: 'aborted', reason: 'never-started' });
      expect(h.timers.size).toBe(0);
    });
  });

  describe('spectators', () => {
    it('with no delay gives a joining spectator the live public picture', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      await h.command(a, 'act', { step: 1, action: { bid: lowestCard(a) } });
      const s = h.conn('s', 'u7');
      expect(await h.join(s)).toEqual({ ok: true, role: 'spectator' });
      const seen = s.last('match.sync')!.d;
      await h.command(b, 'sync');
      const live = b.last('match.sync')!.d;
      expect(seen).toMatchObject({ phase: live.phase, step: live.step, decision: live.decision, seats: live.seats, locked: live.locked, mine: null });
      expect(seen.locked).toContain(0);
      expect(viewOf(s.last('match.sync')!)).toMatchObject({ seat: null, hand: null });
    });

    it('with a delay of 2 shows each step two steps late, a joining spectator only what was released, and the rest at the end', async () => {
      const { h, a, b } = await seatedRoom({ spectatorDelaySteps: 2 });
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.command(a, 'start');
      // Step 0 is released at once.
      expect(s.of('match.step').map((m) => m.d.step)).toEqual([0]);
      for (let round = 1; round <= 5; round += 1) {
        await playRound(h, [a, b]);
        expect(Math.max(...s.of('match.step').map((m) => m.d.step))).toBe(Math.max(0, round - 2));
        // A lock of the open decision is not shown before its step is.
        expect(s.of('match.locked').every((m) => m.d.step <= Math.max(0, round - 2))).toBe(true);
      }
      const late = h.conn('s2', 'u8');
      await h.join(late);
      expect(late.last('match.sync')!.d.step).toBe(3);
      await playToEnd(h, [a, b]);
      const steps = s.of('match.step').map((m) => m.d.step);
      expect(steps).toEqual([0, ...Array.from({ length: 13 }, (_, i) => i + 1)]);
      const lastStep = s.inbox.findLastIndex((m) => m.t === 'match.step');
      const end = s.inbox.findIndex((m) => m.t === 'match.end');
      expect(end).toBeGreaterThan(lastStep);
    });
  });

  describe('what the room reads and logs', () => {
    it('never reads the game state: it uses the host only through startHost, reduceHost, resumeHost and hostSync', () => {
      const source = readFileSync(fileURLToPath(new URL('../../src/match/room.ts', import.meta.url)), 'utf8');
      const code = source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      const engineValues = /import\s*\{([^}]*)\}\s*from\s*'@chosen8\/engine'/.exec(code)![1]!.split(',').map((name) => name.trim()).filter(Boolean).sort();
      expect(engineValues).toEqual(['hostSync', 'reduceHost', 'resumeHost', 'startHost']);
      expect(code).not.toMatch(/hostGameState|(?<!lobby)\.state\b|\.view\(|definition\.view|#def\.view|initialState|applyStep/);
    });

    it('logs no submission, no view, no seed and no snapshot over a whole match', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await playToEnd(h, [a, b]);
      const text = h.lines.join('\n');
      expect(text).not.toContain(SEED);
      expect(text).not.toMatch(/bid|hand|view|snapshot|"action"/);
      for (const line of h.lines) {
        const fields = Object.keys(JSON.parse(line) as object);
        for (const field of fields) expect(['level', 'msg', 'matchId', 'end', 'step', 'reason', 'fn', 'code', 'effect', 'cause', 'error', 'seat']).toContain(field);
      }
    });
  });
});
