import type { HostInput } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { describe, expect, it, vi } from 'vitest';
import { CLOSE_RESTARTING } from '../../src/match/room.ts';
import { T0, harness, lowestCard, openStep, seatedRoom, type FakeConnection, type Harness } from './fakes.ts';

// T017 after review round 1 of PR #46: game faults, `cancel`, rebuilds that meet a match already
// ended in storage, a joining seat during a rebuild, `dispose`, connections that throw, and what the
// room remembers of lobby answers. Identities, handles, the seed and the fault text are made up.

// Every input the room feeds the host, in order (as in room.test.ts).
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

/** The text a faulty rules function throws: it stands for hidden state a fault message can quote. */
const SECRET = 'fixture-hidden-fault-text-7f3a';

/** The reference game, with a `setup` and a `resolve` that throw while armed. */
function faultyEntry() {
  const armed = { setup: false, resolve: 0 };
  const base = refbidV1 as AnyGameEntry;
  const def = base.definition;
  const definition: AnyGameEntry['definition'] = {
    ...def,
    setup: (...args: Parameters<typeof def.setup>) => {
      if (armed.setup) throw new Error(SECRET);
      return def.setup(...args);
    },
    resolve: (...args: Parameters<typeof def.resolve>) => {
      if (armed.resolve > 0) {
        armed.resolve -= 1;
        throw new Error(SECRET);
      }
      return def.resolve(...args);
    },
  };
  return { entry: { ...base, definition } as AnyGameEntry, armed };
}

const logs = (h: Harness) => h.lines.map((line) => JSON.parse(line) as Record<string, unknown>);

function expectNoSecret(h: Harness): void {
  expect(h.lines.join('\n')).not.toContain(SECRET);
  for (const event of h.events) if (event.k === 'send') expect(JSON.stringify(event.msg)).not.toContain(SECRET);
}

const connInputs = (seat: number) => fed.filter((input) => input.t === 'conn' && input.seat === seat).map((input) => (input.t === 'conn' ? input.up : null));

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

describe('the room after review round 1 (T017)', () => {
  describe('a game fault', () => {
    it('at setup: the start is answered, the abort is stored with its fault, every connection gets the end and the picture of the seats', async () => {
      const { entry, armed } = faultyEntry();
      const { h, a, b } = await seatedRoom({ entry });
      const s = h.conn('s', 'u7');
      await h.join(s);
      armed.setup = true;
      await h.command(a, 'start', {}, 'go');
      expect(a.answerTo('go')).toMatchObject([{ t: 'ack' }]);
      expect(h.persistence.count('start')).toBe(0);
      expect(h.persistence.aborts).toEqual([{ reason: 'game-fault', at: T0, fault: { fn: 'setup', message: expect.stringContaining(SECRET) as unknown } }]);
      for (const conn of [a, b, s]) expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'game-fault' }]);
      expect(h.room.status).toBe('ended');
      expect(h.timers.size).toBe(0);
      // No state was ever made: a player's picture, like a spectator's, is the seats and the end.
      const late = h.conn('s2', 'u8');
      await h.join(late);
      await h.command(a, 'sync');
      for (const conn of [a, late]) {
        expect(conn.last('match.sync')!.d).toMatchObject({
          phase: 'aborted',
          step: 0,
          view: null,
          decision: null,
          startsAt: null,
          locked: [],
          mine: null,
          end: { how: 'aborted', reason: 'game-fault' },
          seats: [
            { seat: 0, controller: 'human', left: null },
            { seat: 1, controller: 'human', left: null },
            { seat: 2, controller: 'bot', left: null },
          ],
        });
      }
      expect(logs(h)).toContainEqual({ level: 'error', msg: 'match_aborted', matchId: h.room.matchId, reason: 'game-fault', fn: 'setup' });
      expectNoSecret(h);
    });

    it('in resolve mid-match: nothing of the step is stored or sent, the abort is stored with its fault, then the end', async () => {
      const { entry, armed } = faultyEntry();
      const { h, a, b } = await seatedRoom({ entry });
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      armed.resolve = 1;
      await playRound(h, [a, b]);
      expect(h.persistence.steps.map((step) => step.step)).toEqual([1]);
      expect(h.persistence.aborts).toMatchObject([{ reason: 'game-fault', fault: { fn: 'resolve' } }]);
      expect(h.persistence.aborts[0]!.fault!.message).toContain(SECRET);
      for (const conn of [a, b, s]) {
        expect(conn.of('match.step').some((m) => m.d.step === 2)).toBe(false);
        expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'game-fault' }]);
      }
      expect(h.room.status).toBe('ended');
      expect(logs(h)).toContainEqual({ level: 'error', msg: 'match_aborted', matchId: h.room.matchId, reason: 'game-fault', fn: 'resolve' });
      expectNoSecret(h);
    });
  });

  describe('cancel', () => {
    it('ends a running match without a result: stored, then the end to everyone; nothing in a waiting room or after the end', async () => {
      const { h, a, b } = await seatedRoom();
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.room.cancel('operator');
      expect(h.room.status).toBe('waiting');
      expect(h.persistence.count('abort')).toBe(0);
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      const release = h.persistence.hold('abort');
      const cancelled = h.room.cancel('operator');
      await new Promise((resolve) => setImmediate(resolve));
      expect(a.of('match.end')).toHaveLength(0);
      release();
      await cancelled;
      expect(h.persistence.aborts).toEqual([{ reason: 'operator', at: T0 }]);
      for (const conn of [a, b, s]) expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'operator' }]);
      expect(h.room.status).toBe('ended');
      expect(h.timers.size).toBe(0);
      expect(logs(h)).toContainEqual({ level: 'info', msg: 'match_aborted', matchId: h.room.matchId, reason: 'operator' });
      await h.room.cancel('operator');
      expect(h.persistence.count('abort')).toBe(1);
      const late = await h.command(a, 'act', { step: 1, action: { bid: 1 } });
      expect(a.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'NOT_RUNNING' } }]);
    });
  });

  describe('a rebuild and storage', () => {
    it('feeds a cancel again when its abort write failed: the match ends once', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      h.persistence.failNext('abort');
      await h.room.cancel('operator');
      expect(h.persistence.count('load')).toBe(1);
      expect(h.persistence.count('abort')).toBe(2);
      expect(h.persistence.aborts).toMatchObject([{ reason: 'operator' }]);
      for (const conn of [a, b]) expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'operator' }]);
      expect(h.room.status).toBe('ended');
      expect(h.timers.size).toBe(0);
    });

    it('ends from storage when an abort was stored and its answer lost, and writes no step after it', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      h.persistence.loseAnswer('abort');
      await h.room.cancel('operator');
      expect(h.persistence.count('load')).toBe(1);
      expect(h.persistence.aborts).toMatchObject([{ reason: 'operator' }]);
      for (const conn of [a, b]) expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'operator' }]);
      expect(h.room.status).toBe('ended');
      const steps = h.persistence.count('persistStep');
      const late = await h.command(a, 'act', { step: 1, action: { bid: lowestCard(a) } });
      expect(a.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'NOT_RUNNING' } }]);
      await h.advance(10 * 60 * 1000);
      expect(h.persistence.count('persistStep')).toBe(steps);
      expect(h.persistence.count('load')).toBe(1);
      expect(h.timers.size).toBe(0);
    });

    it('ends from storage when a game fault\'s abort was stored and its answer lost, though nothing feeds it again', async () => {
      const { entry, armed } = faultyEntry();
      const { h, a, b } = await seatedRoom({ entry });
      await h.command(a, 'start');
      await playRound(h, [a, b]);
      // The bot answers last: the abort comes from its input, which is not fed again after a rebuild.
      armed.resolve = 1;
      h.persistence.loseAnswer('abort');
      await playRound(h, [a, b]);
      expect(h.persistence.count('load')).toBe(1);
      expect(h.persistence.aborts).toMatchObject([{ reason: 'game-fault', fault: { fn: 'resolve' } }]);
      for (const conn of [a, b]) expect(conn.of('match.end').map((m) => m.d)).toEqual([{ end: 'aborted', reason: 'game-fault' }]);
      expect(h.room.status).toBe('ended');
      const late = await h.command(a, 'act', { step: 1, action: { bid: lowestCard(a) } });
      expect(a.answerTo(late)).toMatchObject([{ t: 'err', d: { code: 'NOT_RUNNING' } }]);
      await h.advance(10 * 60 * 1000);
      expect(h.persistence.steps.map((step) => step.step)).toEqual([1]);
      expect(h.persistence.count('persistStep')).toBe(1);
      expectNoSecret(h);
    });

    it('keeps a joining seat connected when a step resolved by its connection fails to store', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      // Decision 0: both players answer and seat 1 goes offline; the bot's run is not carried out,
      // so its slot falls due with no answer.
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } });
      await h.room.leave(b);
      expect(h.persistence.count('persistStep')).toBe(0);
      const [due] = [...h.timers.values()].map((timer) => timer.at);
      h.setNow(due!);
      h.persistence.failNext('persistStep');
      fed.length = 0;
      const b2 = h.conn('b2', 'u1', 'player-one');
      expect(await h.join(b2)).toEqual({ ok: true, role: 'player' });
      // The join's `conn` settled the bot's slot, which resolved the step; its write failed and the
      // match was rebuilt while the connection was joining.
      expect(h.persistence.calls.filter((call) => call.what === 'persistStep').map((call) => (call.args[1] as { step: number }).step)).toEqual([1]);
      expect(h.persistence.count('load')).toBe(1);
      expect(connInputs(1)).toEqual([true, true]);
      expect(b2.last('match.sync')!.d.seats[1]!.connected).toBe(true);
      await h.command(a, 'sync');
      expect(a.last('match.sync')!.d.seats[1]!.connected).toBe(true);
      // Nothing reports it down later, and it is not forfeited for being offline.
      await h.flush();
      await h.advance(200_000);
      expect(connInputs(1)).toEqual([true, true]);
      expect(h.persistence.leaves.filter((leave) => leave.how === 'forfeited')).toEqual([]);
    });

    it('reports every connected seat up again: the pictures after a rebuild show them connected', async () => {
      const { h, a, b } = await seatedRoom();
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.command(a, 'start');
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } });
      h.persistence.failNext('persistStep');
      fed.length = 0;
      await h.flush();
      expect(h.persistence.count('load')).toBe(1);
      expect([connInputs(0), connInputs(1)]).toEqual([[true], [true]]);
      for (const conn of [a, b, s]) {
        expect(conn.last('match.sync')!.d.seats.map((seat) => [seat.seat, seat.connected])).toEqual([[0, true], [1, true], [2, false]]);
      }
    });

    it('gives an answered command no second answer after the rebuild', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      await h.flush();   // the bot answers decision 0
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      h.persistence.failNext('persistStep');
      await h.command(b, 'act', { step: 0, action: { bid: lowestCard(b) } }, 'last');
      expect(h.persistence.count('load')).toBe(1);
      // The host answered before the step's write failed; that answer stands, alone.
      const answered = h.events.findIndex((e) => e.k === 'send' && (e.msg.t === 'ack' || e.msg.t === 'err') && e.msg.re === 'last');
      const failed = h.events.findIndex((e) => e.k === 'send' && e.conn === 'b' && e.msg.t === 'match.sync');
      expect(answered).toBeGreaterThanOrEqual(0);
      expect(answered).toBeLessThan(failed);
      expect(b.answerTo('last').map((m) => m.t)).toEqual(['ack']);
      expect(b.last('match.sync')!.d).toMatchObject({ step: 0, mine: null });
    });

    it('drops a bot answer started before the rebuild', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      expect(h.deferredCount).toBe(1);   // the bot's run for decision 0, not carried out yet
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      h.persistence.failNext('persistLeave');
      fed.length = 0;
      await h.command(b, 'resign', {}, 'bye');
      expect(h.persistence.count('load')).toBe(1);
      await h.flush();
      // The rebuilt host asked the bot again; only that answer reaches it.
      expect(fed.filter((input) => input.t === 'botAction' && input.seat === 2)).toHaveLength(1);
    });

    it('with a spectator delay keeps the held seat message of a stored leave across a rebuild', async () => {
      const { h, a, b } = await seatedRoom({ spectatorDelaySteps: 2 });
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.command(a, 'start');
      for (let round = 0; round < 3; round += 1) await playRound(h, [a, b]);
      await h.command(b, 'resign');
      await h.room.leave(b);
      expect(h.persistence.leaves).toMatchObject([{ seat: 1, how: 'resigned' }]);
      expect(s.of('match.seat').some((m) => m.d.seat === 1)).toBe(false);   // held
      await h.command(a, 'act', { step: 3, action: { bid: lowestCard(a) } });
      h.persistence.failNext('persistStep');
      await h.flush();
      expect(h.persistence.count('load')).toBe(1);
      await playToEnd(h, [a]);
      expect(h.room.status).toBe('ended');
      expect(s.of('match.seat').map((m) => m.d)).toContainEqual({ seat: 1, controller: 'bot', connected: false, left: 'resigned' });
    });
  });

  describe('dispose', () => {
    it('is final: no input is taken, a queued one included, and no timer is armed again', async () => {
      const { h, a } = await seatedRoom();
      await h.command(a, 'start');
      const [timer] = [...h.timers.values()];
      const queued = h.send(a, 'act', { step: 0, action: { bid: lowestCard(a) } }, 'queued');
      h.room.dispose();
      expect(h.timers.size).toBe(0);
      const set = h.timersSet;
      fed.length = 0;
      await queued.done;
      const after = await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } }, 'after');
      expect([...a.answerTo('queued'), ...a.answerTo(after)]).toEqual([]);
      timer!.fire();
      await h.flush();
      await h.advance(10 * 60 * 1000);
      expect(fed).toEqual([]);
      expect(h.timersSet).toBe(set);
      expect(await h.room.join(h.conn('late', 'u7'))).toEqual({ ok: false, code: 'ROOM_CLOSED' });
    });
  });

  describe('a connection that throws', () => {
    it('on send is dropped with 1012 and logged; the match goes on for the others', async () => {
      const { h, a, b } = await seatedRoom();
      const s = h.conn('s', 'u7');
      await h.join(s);
      await h.command(a, 'start');
      s.failSend = true;
      await playToEnd(h, [a, b]);
      expect(h.room.status).toBe('ended');
      expect(h.persistence.results).toHaveLength(1);
      expect(s.closed).toBe(CLOSE_RESTARTING);
      expect([a.closed, b.closed]).toEqual([null, null]);
      expect(a.of('match.end')).toHaveLength(1);
      expect(logs(h).filter((line) => line['msg'] === 'connection_failed')).toEqual([
        { level: 'warn', msg: 'connection_failed', matchId: h.room.matchId, reason: 'send', error: 'Error' },
      ]);
    });

    it('on send, as a seat\'s last connection, reports the seat down', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      fed.length = 0;
      b.failSend = true;
      await h.command(a, 'act', { step: 0, action: { bid: lowestCard(a) } });
      await h.room.settled();
      expect(connInputs(1)).toEqual([false]);
      expect(a.last('match.seat')!.d).toEqual({ seat: 1, controller: 'human', connected: false, left: null });
      expect(h.room.status).toBe('live');
    });

    it('on close does not stop the room from failing cleanly, and no input rejects', async () => {
      const { h, a, b } = await seatedRoom();
      await h.command(a, 'start');
      a.failClose = true;
      h.persistence.failNext('persistLeave');
      h.persistence.failNext('load');
      await expect(h.room.command(b, { id: 'bye', t: 'resign', d: {} })).resolves.toBeUndefined();
      expect(h.room.status).toBe('failed');
      expect(b.closed).toBe(CLOSE_RESTARTING);
      expect(logs(h).map((line) => line['msg'])).toEqual(expect.arrayContaining(['connection_failed', 'room_failed']));
      await expect(h.room.command(a, { id: 'later', t: 'sync', d: {} })).resolves.toBeUndefined();
      await expect(h.room.settled()).resolves.toBeUndefined();
    });

    it('a log or a manager that throws does not stop the match', async () => {
      const { h, a, b } = await seatedRoom();
      h.deps.log = () => {
        throw new Error('fake log failure');
      };
      h.deps.onDone = () => {
        throw new Error('fake manager failure');
      };
      await h.command(a, 'start');
      await playToEnd(h, [a, b]);
      expect(h.room.status).toBe('ended');
      expect(a.of('match.end')).toHaveLength(1);
    });
  });

  describe('remembered lobby answers', () => {
    it('are kept per identity, across its connections', async () => {
      const h = harness();
      const a = h.conn('a', 'u0');
      const a2 = h.conn('a2', 'u0');
      await h.join(a);
      await h.join(a2);
      await h.command(a, 'lobby.bot', { seat: 1, botId: 'heuristic' }, 'x');
      await h.command(a2, 'lobby.bot', { seat: 2, botId: 'heuristic' }, 'x');
      expect(a2.answerTo('x').map((m) => m.t)).toEqual(['ack']);
      expect(h.persistence.count('saveLobby')).toBe(1);
      expect(h.persistence.lobby!.seats[2]!.occupant).toBeNull();
    });

    it('are the 32 newest per identity', async () => {
      const h = harness();
      const a = h.conn('a', 'u0');
      await h.join(a);
      // 33 changes, each one stored: spectators off, on, off, ... (the 33rd leaves them off).
      for (let i = 1; i <= 33; i += 1) await h.command(a, 'lobby.settings', { spectatorsAllowed: i % 2 === 0 }, `set-${i}`);
      expect(h.persistence.count('saveLobby')).toBe(33);
      // The second is still remembered: answered again, nothing changes.
      await h.command(a, 'lobby.settings', { spectatorsAllowed: true }, 'set-2');
      expect(h.persistence.count('saveLobby')).toBe(33);
      // The first is forgotten: handled as a new command, it changes the lobby.
      await h.command(a, 'lobby.settings', { spectatorsAllowed: true }, 'set-1');
      expect(h.persistence.count('saveLobby')).toBe(34);
    });

    it('are kept for the seated only from the start, and for nobody after the end', async () => {
      const { h, a, b } = await seatedRoom();
      const v = h.conn('v', 'u9');
      await h.join(v);
      await h.command(v, 'lobby.bot', { seat: 2, botId: 'random' }, 'vx');
      expect(v.answerTo('vx')).toMatchObject([{ t: 'err', d: { code: 'NOT_HOST' } }]);
      await h.command(a, 'start', {}, 'go');
      // The spectator's earlier answer is gone: the same id is a new command, refused as the match runs.
      await h.command(v, 'lobby.bot', { seat: 2, botId: 'random' }, 'vx');
      expect(v.answerTo('vx').map((m) => m.t === 'err' && m.d.code)).toEqual(['NOT_HOST', 'MATCH_STARTED']);
      // The host's start is still remembered while the match runs.
      await h.command(a, 'start', {}, 'go');
      expect(a.answerTo('go').map((m) => m.t)).toEqual(['ack', 'ack']);
      await playToEnd(h, [a, b]);
      expect(h.room.status).toBe('ended');
      await h.command(a, 'start', {}, 'go');
      expect(a.answerTo('go').map((m) => (m.t === 'err' ? m.d.code : m.t))).toEqual(['ack', 'ack', 'MATCH_STARTED']);
    });
  });

  describe('the engine\'s default host settings', () => {
    it('play a match with the 5 s countdown', async () => {
      const { h, a, b } = await seatedRoom({ engineDefaults: true });
      await h.command(a, 'start');
      expect(a.last('match.step')!.d).toMatchObject({ step: 0, decision: null, startsAt: T0 + 5000 });
      expect([...h.timers.values()].map((timer) => timer.at)).toEqual([T0 + 5000]);
      expect(openStep(a)).toBeNull();
      await h.advance(4999);
      expect(openStep(a)).toBeNull();
      await h.advance(1);
      expect(openStep(a)).toBe(0);
      await playToEnd(h, [a, b]);
      expect(h.room.status).toBe('ended');
      expect(h.persistence.results).toHaveLength(1);
    });
  });
});
