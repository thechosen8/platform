import type { ConnectResponse, ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoplay, ScriptedClient } from './client.ts';
import { SEALED, SEQUENTIAL, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable } from './tables.ts';

// T014: what a seat, a visitor and a spectator must not see, and what a client must not be able to
// send (FR-012, FR-014, FR-015; contracts/realtime-protocol.md sections 4 to 6). The game's views are
// checked frame by frame against who the connection is.

type Message = ServerMessage;

interface View {
  seat: number | null;
  hand: number[] | null;
  ownBid: number | null;
  secrets: unknown;
}

interface GameEvent {
  type: string;
  seat?: number;
  card?: number;
}

/** Every view and every game event a client received, with the frame it came in. */
function viewsOf(client: ScriptedClient): { views: View[]; events: GameEvent[]; mines: unknown[] } {
  const views: View[] = [];
  const events: GameEvent[] = [];
  const mines: unknown[] = [];
  for (const frame of client.frames) {
    if (frame.t === 'match.step') {
      if (frame.d.view !== null) views.push(frame.d.view as View);
      events.push(...(frame.d.events as GameEvent[]));
    } else if (frame.t === 'match.sync') {
      if (frame.d.view !== null) views.push(frame.d.view as View);
      mines.push(frame.d.mine);
    }
  }
  return { views, events, mines };
}

/** A seat's frames show its own seat's view only: its own hand, no other seat's card, no secrets. */
function expectOnlyOwnSeat(client: ScriptedClient, seat: number): void {
  const { views, events } = viewsOf(client);
  expect(views.length).toBeGreaterThan(0);
  for (const view of views) {
    expect(view.seat, `${client.name}: the seat of a view`).toBe(seat);
    expect(view.secrets, `${client.name}: secrets`).toBeNull();
    expect(Array.isArray(view.hand)).toBe(true);
  }
  for (const event of events) {
    if (event.type === 'card') expect(event.seat, `${client.name}: a card event`).toBe(seat);
    // That a seat has bid is public; which card is not.
    if (event.type === 'bid') expect(Object.keys(event).sort()).toEqual(['seat', 'type']);
  }
  for (const frame of client.frames) {
    if (frame.t === 'match.sync') expect(frame.d.you).toMatchObject({ seat, role: 'player' });
  }
}

/** A spectator's frames show the spectator's view only: no hand, no face-down bid, no secrets, no `mine`. */
function expectSpectatorOnly(client: ScriptedClient): void {
  const { views, events, mines } = viewsOf(client);
  expect(views.length).toBeGreaterThan(0);
  for (const view of views) {
    expect(view.seat).toBeNull();
    expect(view.hand).toBeNull();
    expect(view.ownBid).toBeNull();
    expect(view.secrets).toBeNull();
  }
  for (const mine of mines) expect(mine).toBeNull();
  expect(events.filter((event) => event.type === 'card')).toEqual([]);
  for (const event of events) if (event.type === 'bid') expect(Object.keys(event).sort()).toEqual(['seat', 'type']);
  for (const frame of client.frames) {
    if (frame.t === 'match.sync') expect(frame.d.you).toMatchObject({ seat: null, role: 'spectator' });
  }
}

/** The seed in no frame before `match.end`. */
function expectSeedOnlyAtEnd(client: ScriptedClient, seed: string): void {
  const endAt = client.raw.findIndex((text) => text.includes('"match.end"'));
  expect(endAt).toBeGreaterThanOrEqual(0);
  for (const text of client.raw.slice(0, endAt)) expect(text).not.toContain(seed);
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('what a connection may see and send on %s (T014)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    // A long turn: no human here is timed out while a test looks at the match.
    server = await startLiveServer(runtime, { turnMs: 15_000 });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('a seat sees its own hand, bids and cards only; a spectator sees no hand at all; the seed comes with the end and never in the output', async () => {
    const table = await seatTable(server, { humans: 2, bots: 2, options: SEQUENTIAL });
    // A visitor in the waiting room, who becomes a spectator at the start.
    const visitor = await ScriptedClient.open(server, await server.player(), table.room.matchId);
    expect((await visitor.waitFor('lobby.state')).d.you).toMatchObject({ role: 'visitor', seat: null, host: false });
    await startTable(table);
    // And one who comes in while the match runs.
    const late = await ScriptedClient.open(server, await server.player(), table.room.matchId);
    expect((await late.waitFor('match.sync')).d.you).toMatchObject({ role: 'spectator', seat: null });

    const ends = await Promise.all(table.seats.map((client) => autoplay(client)));
    const end = ends[0]!;
    if (end.d.end === 'aborted') throw new Error('the match was aborted');
    await visitor.waitFor('match.end');
    await late.waitFor('match.end');

    for (const [seat, client] of table.seats.entries()) {
      expectOnlyOwnSeat(client, seat);
      // The cards a seat is told of are its own bids, one per round.
      const cards = viewsOf(client).events.filter((event) => event.type === 'card');
      expect(cards).toHaveLength(13);
    }
    expectSpectatorOnly(visitor);
    expectSpectatorOnly(late);
    for (const client of [...table.seats, visitor, late]) {
      expectSeedOnlyAtEnd(client, end.d.seed);
      expect(client.invalid).toEqual([]);
    }
    expect(server.output()).not.toContain(end.d.seed);

    // A sync of the ended match is followed by its stored end.
    const syncAt = table.host.frames.length;
    expect((await table.host.request('sync')).t).toBe('ack');
    await table.host.waitUntil(() => table.host.frames.slice(syncAt).some((frame) => frame.t === 'match.end'), 'the stored end');
    const order = table.host.frames.slice(syncAt).filter((frame) => frame.t === 'match.sync' || frame.t === 'match.end');
    expect(order.map((frame) => frame.t)).toEqual(['match.sync', 'match.end']);
    expect(order[1]!.d).toEqual(end.d);
    // An ended match is not connected to again, by a player or anyone else, while its room is still held.
    for (const player of [table.host.player, await server.player()]) {
      const refused = await server.connect(player, table.room.matchId);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: 'MATCH_OVER' });
    }
    await closeAll([...table.seats, visitor, late]);
  }, 120_000);

  it('a pending sealed bid is its own seat\'s alone: others and spectators get the lock, never the card', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    await startTable(table);
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    const watcher = await ScriptedClient.open(server, await server.player(), table.room.matchId);
    await watcher.waitFor('match.sync');
    const hand = ((await decisionAt(a, 0)).d.view as View).hand!;
    const card = hand[hand.length - 1]!;

    // An extra `seat` naming b is no way to act for b: the connection's own seat is the one that acts.
    a.socket.send(JSON.stringify({ id: 'as-other', t: 'act', d: { step: 0, action: { bid: card }, seat: 1 } }));
    await a.waitUntil(() => a.answersTo('as-other').length === 1, 'the answer');
    expect(a.answersTo('as-other')[0]!.t).toBe('ack');
    await b.waitFor('match.locked', (message) => message.d.seats.includes(0));

    const syncs = await Promise.all([a, b, watcher].map(async (client) => {
      const from = client.frames.length;
      await client.request('sync');
      return client.waitFor('match.sync', () => true, { from });
    }));
    const [syncA, syncB, syncWatcher] = syncs as [Extract<Message, { t: 'match.sync' }>, Extract<Message, { t: 'match.sync' }>, Extract<Message, { t: 'match.sync' }>];
    expect(syncA.d.mine).toEqual({ bid: card });
    expect(syncB.d.mine).toBeNull();
    expect(syncWatcher.d.mine).toBeNull();
    expect(syncB.d.locked).toContain(0);
    expect(syncB.d.locked).not.toContain(1);
    for (const sync of [syncB, syncWatcher]) expect(sync.d.view).toMatchObject({ hand: sync === syncB ? expect.any(Array) : null, secrets: null });

    // b still holds its own decision, and its own card goes in as its own.
    const handB = ((await decisionAt(b, 0)).d.view as View).hand!;
    expect((await b.request('act', { step: 0, action: { bid: handB[0] } })).t).toBe('ack');
    const next = await decisionAt(a, 1);
    expect((next.d.view as View).hand).not.toContain(card);
    expect(((await decisionAt(b, 1)).d.view as View).hand).not.toContain(handB[0]);
    expectOnlyOwnSeat(a, 0);
    expectOnlyOwnSeat(b, 1);
    expectSpectatorOnly(watcher);
    await closeAll([a, b, watcher]);
  }, 60_000);

  it('a visitor cannot play, run the room or take a removed seat; a spectator cannot act, resign or reclaim', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEQUENTIAL });
    const [host, b] = table.seats as [ScriptedClient, ScriptedClient];
    const visitor = await ScriptedClient.open(server, await server.player(), table.room.matchId);
    await visitor.waitFor('lobby.state');

    // In the waiting room nothing runs: match commands are NOT_RUNNING for a visitor and a player alike.
    for (const client of [visitor, b]) {
      expect((await client.request('act', { step: 0, action: { bid: 1 } })).d).toMatchObject({ code: 'NOT_RUNNING' });
      expect((await client.request('resign')).d).toMatchObject({ code: 'NOT_RUNNING' });
      expect((await client.request('reclaim')).d).toMatchObject({ code: 'NOT_RUNNING' });
      expect((await client.request('chat.send', { channel: 'players', phrase: 'gl' })).d).toMatchObject({ code: 'NOT_RUNNING' });
    }

    // Only the host runs the room.
    for (const client of [visitor, b]) {
      expect((await client.request('start')).d).toMatchObject({ code: 'NOT_HOST' });
      expect((await client.request('lobby.bot', { seat: 2, botId: null })).d).toMatchObject({ code: 'NOT_HOST' });
      expect((await client.request('lobby.remove', { userId: host.player.userId })).d).toMatchObject({ code: 'NOT_HOST' });
      expect((await client.request('lobby.settings', { spectatorsAllowed: false })).d).toMatchObject({ code: 'NOT_HOST' });
    }
    expect(host.latest('lobby.state')!.d.spectatorsAllowed).toBe(true);

    // A seat empty: the start is refused.
    expect((await host.request('lobby.bot', { seat: 2, botId: null })).t).toBe('ack');
    expect((await host.request('start')).d).toMatchObject({ code: 'SEATS_EMPTY' });

    // The visitor takes the seat; the host removes them; they never sit here again.
    expect((await visitor.request('lobby.seat', { seat: 2 })).t).toBe('ack');
    expect((await host.request('lobby.remove', { userId: visitor.player.userId })).t).toBe('ack');
    await visitor.waitUntil(() => visitor.latest('lobby.state')?.d.you.removed === true, 'the removal');
    expect(visitor.latest('lobby.state')!.d.you).toMatchObject({ seat: null, role: 'visitor' });
    expect((await visitor.request('lobby.seat', { seat: 2 })).d).toMatchObject({ code: 'REMOVED' });

    expect((await host.request('lobby.bot', { seat: 2, botId: 'heuristic' })).t).toBe('ack');
    await startTable(table);
    // The step-0 `match.step` takes the place of a `match.sync` at the start (contract section 5).
    await visitor.waitFor('match.step');
    const syncFrom = visitor.frames.length;
    await visitor.request('sync');
    const spectatorSync = await visitor.waitFor('match.sync', () => true, { from: syncFrom });
    expect(spectatorSync.d.you).toMatchObject({ role: 'spectator', seat: null });
    expect(spectatorSync.d.mine).toBeNull();

    // Once started, the room is no longer changed by anyone.
    for (const client of [host, b, visitor]) {
      expect((await client.request('lobby.seat', { seat: 2 })).d).toMatchObject({ code: expect.stringMatching(/^(MATCH_STARTED|REMOVED)$/) });
      expect((await client.request('lobby.bot', { seat: 2, botId: null })).d).toMatchObject({ code: 'MATCH_STARTED' });
      expect((await client.request('start')).d).toMatchObject({ code: 'MATCH_STARTED' });
    }
    expect((await b.request('lobby.seat', { seat: 2 })).d).toMatchObject({ code: 'MATCH_STARTED' });

    // The spectator controls no seat.
    expect((await visitor.request('act', { step: 0, action: { bid: 1 } })).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect((await visitor.request('resign')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect((await visitor.request('reclaim')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    // Every answer of a spectator is its own: the same refused id gets the same refusal again.
    expect((await visitor.request('resign', {}, 'again')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect((await visitor.request('resign', {}, 'again')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });

    // In the sequential variant only the bidder acts. The bot bids at once, so wait for a human's turn.
    const humanTurn = await host.waitFor('match.step', (message) => message.d.decision !== null && message.d.startsAt === undefined && message.d.decision.seats[0]! < 2);
    const bidder = humanTurn.d.decision!.seats[0]!;
    const other = table.seats[1 - bidder]!;
    const otherStep = await other.waitFor('match.step', (message) => message.d.decision?.step === humanTurn.d.decision!.step);
    const hand = (otherStep.d.view as View).hand!;
    expect((await other.request('act', { step: humanTurn.d.decision!.step, action: { bid: hand[0] } })).d).toMatchObject({ code: 'NOT_YOUR_TURN' });
    // Nobody resigned or acted for anyone: every seat is still as it was.
    const sync = await (async () => {
      const from = host.frames.length;
      await host.request('sync');
      return host.waitFor('match.sync', () => true, { from });
    })();
    expect(sync.d.seats.map((seat) => seat.left)).toEqual([null, null, null]);
    expect(sync.d.seats.slice(0, 2).map((seat) => seat.controller)).toEqual(['human', 'human']);
    expect(visitor.invalid).toEqual([]);
    await closeAll([host, b, visitor]);
  }, 60_000);

  it('with spectators off, visitors are closed with 1000 at the start and later ones get no ticket', async () => {
    const table = await seatTable(server, { humans: 2, bots: 0, spectatorsAllowed: false });
    const visitorPlayer = await server.player();
    const visitor = await ScriptedClient.open(server, visitorPlayer, table.room.matchId);
    await visitor.waitFor('lobby.state');
    // A ticket asked for before the start and used after it.
    const early = await server.connect(await server.player(), table.room.matchId);
    expect(early.status).toBe(200);
    const unused = (await early.json()) as ConnectResponse;

    await startTable(table);
    expect((await visitor.closed).code).toBe(1000);
    expect(visitor.frames.filter((frame) => frame.t.startsWith('match.'))).toEqual([]);

    const refused = await server.connect(visitorPlayer, table.room.matchId);
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ code: 'SPECTATORS_OFF' });
    expect(body).not.toHaveProperty('ticket');

    const latecomer = await ScriptedClient.openTicket(visitorPlayer, unused.url, unused.ticket);
    expect((await latecomer.closed).code).toBe(1000);
    expect(latecomer.frames.filter((frame) => frame.t.startsWith('match.'))).toEqual([]);

    // The players are not touched by it.
    for (const client of table.seats) expect(client.closeCode).toBeNull();
    await closeAll(table.seats);
  }, 60_000);

  it('a command id is remembered per identity: another identity with the same id gets its own answer', async () => {
    const [hostPlayer, aPlayer, bPlayer] = [await server.player(), await server.player(), await server.player()];
    const room = await server.newRoom(hostPlayer, { seatCount: 3 });
    const host = await ScriptedClient.open(server, hostPlayer, room.matchId);
    const a = await ScriptedClient.open(server, aPlayer, room.matchId);
    const b = await ScriptedClient.open(server, bPlayer, room.matchId);
    await Promise.all([host, a, b].map((client) => client.waitFor('lobby.state')));
    expect((await a.request('lobby.seat', { seat: 1 }, 'same-id')).t).toBe('ack');
    // b's command with a's id is b's own: the seat is taken, and b is told so.
    expect((await b.request('lobby.seat', { seat: 1 }, 'same-id')).d).toMatchObject({ code: 'SEAT_TAKEN' });
    // And the other way: b's own seat is b's, with the id a has used.
    expect((await b.request('lobby.seat', { seat: 2 }, 'other-id')).t).toBe('ack');
    expect((await a.request('lobby.seat', { seat: 2 }, 'other-id')).d).toMatchObject({ code: 'SEAT_TAKEN' });
    await b.waitUntil(() => b.seat() === 2, 'b seated');
    await a.waitUntil(() => a.seat() === 1, 'a seated');
    await startTable({ room, seats: [host, a, b], host });

    // In the match: the same id from two seats is two submissions.
    const handA = ((await decisionAt(a, 0)).d.view as View).hand!;
    const handB = ((await decisionAt(b, 0)).d.view as View).hand!;
    expect((await a.request('act', { step: 0, action: { bid: handA[0] } }, 'act-id')).t).toBe('ack');
    expect((await b.request('act', { step: 0, action: { bid: handB[1] } }, 'act-id')).t).toBe('ack');
    const locked = await host.waitFor('match.locked', (message) => message.d.seats.includes(1) && message.d.seats.includes(2));
    expect(locked.d.seats).toEqual([1, 2]);
    await closeAll([host, a, b]);
  }, 60_000);

  it('a server message, a broken payload or a wrong type from a client is BAD_MESSAGE and changes nothing', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    await startTable(table);
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    await decisionAt(a, 0);
    for (const t of ['match.step', 'match.end', 'match.locked', 'lobby.state', 'ack', 'err', 'pong', 'chat.msg']) {
      expect((await a.request(t, { step: 0, seats: [1], events: [], view: null })).d, t).toMatchObject({ code: 'BAD_MESSAGE' });
    }
    expect((await a.request('act', { step: '0', action: { bid: 1 } })).d).toMatchObject({ code: 'BAD_MESSAGE' });
    expect((await a.request('act', { step: 0.5, action: { bid: 1 } })).d).toMatchObject({ code: 'BAD_MESSAGE' });
    expect((await a.request('act', { action: { bid: 1 } })).d).toMatchObject({ code: 'BAD_MESSAGE' });
    expect((await a.request('lobby.seat', { seat: -1 })).d).toMatchObject({ code: expect.stringMatching(/^(BAD_MESSAGE|MATCH_STARTED)$/) });
    // A card a seat does not hold is the game's refusal, and tells nothing of other hands.
    const refused = await a.request('act', { step: 0, action: { bid: 99 } });
    expect(refused.d).toMatchObject({ code: expect.stringMatching(/^(ILLEGAL|BAD_MESSAGE)$/) });
    // Nothing above reached b or changed the match.
    expect(b.all('match.locked').filter((message) => message.d.seats.includes(0))).toEqual([]);
    expect(b.all('match.step').at(-1)!.d.decision!.step).toBe(0);
    expect(a.invalid).toEqual([]);
    expect(a.closeCode).toBeNull();
    await closeAll(table.seats);
  }, 60_000);
});
