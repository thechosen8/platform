import type { ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedClient } from './client.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable } from './tables.ts';

// T034: a player who comes back (story 3, scenarios 1 to 4; FR-017, FR-018, FR-019). The server keeps
// the seat; the new connection's first frame is a `match.sync` with the step, the clocks, its own
// view and its own submission (`mine`), never another seat's; a command sent again with the same id is
// answered once on the new connection and applied once; a seat with two connections is down only
// when the last one closes. T037: a socket that sends nothing for the liveness time is closed with 1008.

type Step = Extract<ServerMessage, { t: 'match.step' }>;

const handOf = (step: Step): number[] => (step.d.view as { hand: number[] }).hand;

async function act(client: ScriptedClient, n: number): Promise<number> {
  const step = await decisionAt(client, n);
  const bid = handOf(step)[0]!;
  const answer = await client.request('act', { step: n, action: { bid } });
  expect(answer.t, `${client.name} at step ${n}: ${JSON.stringify(answer)}`).toBe('ack');
  return bid;
}

/** Pings every 400 ms until the socket closes, as a client does every 20 s. */
function keepAlive(client: ScriptedClient): () => void {
  const timer = setInterval(() => {
    if (client.closeCode === null) client.send('ping', { t0: Date.now() });
  }, 400);
  void client.closed.then(() => clearInterval(timer));
  return () => clearInterval(timer);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(skipLiveTests).each(selectedRuntimes())('reconnect on %s (T034, T037)', (runtime) => {
  // Long turns: nothing times out while a test reconnects.
  let steady: LiveServer;
  // Short turns, and a seat that misses a decision goes on autopilot without being forfeited.
  let quick: LiveServer;
  // A liveness time of 1.5 s instead of 40 s.
  let quiet: LiveServer;

  beforeAll(async () => {
    [steady, quick, quiet] = await Promise.all([
      startLiveServer(runtime, { turnMs: 20_000 }),
      startLiveServer(runtime, { turnMs: 1500, hostSettings: { forfeitMissed: 10, forfeitOfflineMs: 60_000 } }),
      startLiveServer(runtime, { turnMs: 20_000, env: { TEST_LIVENESS_MS: '1500' } }),
    ]);
  }, 90_000);

  afterAll(async () => {
    await Promise.all([steady?.stop(), quick?.stop(), quiet?.stop()]);
  }, 30_000);

  it('a seat that comes back gets one match.sync first, with its clocks, its own view and its own acknowledged action; another seat gets its own', async () => {
    const table = await seatTable(steady, { humans: 3, options: SEALED });
    const [a, b, c] = table.seats as [ScriptedClient, ScriptedClient, ScriptedClient];
    await startTable(table);
    const bid = await act(a, 0);
    a.close();
    await a.closed;
    await b.waitFor('match.seat', (message) => message.d.seat === 0 && !message.d.connected);

    const back = await ScriptedClient.open(steady, a.player, table.room.matchId);
    const sync = await back.waitFor('match.sync');
    expect(back.frames[0]?.t).toBe('match.sync');
    expect(back.all('match.sync')).toHaveLength(1);
    expect(sync.d.you).toMatchObject({ seat: 0, role: 'player' });
    expect(sync.d.phase).toBe('running');
    expect(sync.d.step).toBe(0);
    expect(sync.d.view).toMatchObject({ seat: 0 });
    expect(sync.d.decision?.step).toBe(0);
    expect(sync.d.decision?.clocks.map((clock) => clock.seat)).toEqual([0, 1, 2]);
    expect(sync.d.locked).toEqual([0]);
    expect(sync.d.mine).toEqual({ bid });
    expect(sync.d.seats.find((seat) => seat.seat === 0)).toMatchObject({ controller: 'human', connected: true, left: null });
    await b.waitFor('match.seat', (message) => message.d.seat === 0 && message.d.connected);

    // b, who has not acted, comes back too: its own view, nothing of a's.
    b.close();
    await b.closed;
    const bBack = await ScriptedClient.open(steady, b.player, table.room.matchId);
    const bSync = await bBack.waitFor('match.sync');
    expect(bSync.d.you).toMatchObject({ seat: 1, role: 'player' });
    expect(bSync.d.view).toMatchObject({ seat: 1 });
    expect(bSync.d.mine).toBeNull();
    expect(bSync.d.locked).toEqual([0]);
    expect((bSync.d.view as { ownBid: unknown }).ownBid).toBeNull();
    expect(bBack.raw.join('\n')).not.toContain('"mine":{');

    for (const client of [back, bBack, c]) await client.request('resign');
    await c.waitFor('match.end');
    await closeAll([back, bBack, c]);
  }, 60_000);

  it('an act sent again with the same id after a reconnect is answered once there and applied once', async () => {
    const table = await seatTable(steady, { humans: 3, options: SEALED });
    const [a, b, c] = table.seats as [ScriptedClient, ScriptedClient, ScriptedClient];
    await startTable(table);
    const first = await decisionAt(a, 0);
    const bid = handOf(first)[0]!;
    // Sent, and the socket closed before the answer is read: the client does not know whether it arrived.
    a.send('act', { step: 0, action: { bid } }, 'lost-act-1');
    a.close();
    await a.closed;

    const back = await ScriptedClient.open(steady, a.player, table.room.matchId);
    const sync = await back.waitFor('match.sync');
    const answer = await back.request('act', { step: 0, action: { bid } }, 'lost-act-1');
    expect(answer.t).toBe('ack');
    await wait(300);
    expect(back.answersTo('lost-act-1')).toHaveLength(1);
    // Applied once: b saw seat 0 lock step 0 once, whether the first send or the second did it.
    const lockedBy0 = b.all('match.locked').filter((message) => message.d.step === 0 && message.d.seats.includes(0));
    expect(lockedBy0).toHaveLength(1);
    expect(sync.d.mine === null || JSON.stringify(sync.d.mine) === JSON.stringify({ bid })).toBe(true);

    // The other two act; the step resolves once, with a's one bid.
    await act(b, 0);
    await act(c, 0);
    const resolved = await back.waitFor('match.step', (message) => message.d.step === 1);
    const rounds = (resolved.d.view as { rounds: { bids: number[] }[] }).rounds;
    expect(rounds).toHaveLength(1);
    expect(rounds[0]?.bids[0]).toBe(bid);

    for (const client of [back, b, c]) await client.request('resign');
    await c.waitFor('match.end');
    await closeAll([back, b, c]);
  }, 60_000);

  it('a seat with two connections gets every message on both, and is down only when the last one closes', async () => {
    const table = await seatTable(steady, { humans: 3, options: SEALED });
    const [a, b, c] = table.seats as [ScriptedClient, ScriptedClient, ScriptedClient];
    await startTable(table);
    const second = await ScriptedClient.open(steady, a.player, table.room.matchId);
    const sync = await second.waitFor('match.sync');
    expect(sync.d.you).toMatchObject({ seat: 0, role: 'player' });

    const bid = await act(a, 0);
    for (const client of [a, second]) await client.waitFor('match.locked', (message) => message.d.step === 0 && message.d.seats.includes(0));
    // The other connection sees what the seat did.
    const again = await ScriptedClient.open(steady, a.player, table.room.matchId);
    expect((await again.waitFor('match.sync')).d.mine).toEqual({ bid });
    again.close();
    await again.closed;

    const seatMessages = (): number => b.all('match.seat').filter((message) => message.d.seat === 0 && !message.d.connected).length;
    a.close();
    await a.closed;
    await wait(500);
    expect(seatMessages()).toBe(0);
    second.close();
    await second.closed;
    await b.waitFor('match.seat', (message) => message.d.seat === 0 && !message.d.connected);

    const back = await ScriptedClient.open(steady, a.player, table.room.matchId);
    await back.waitFor('match.sync');
    for (const client of [back, b, c]) await client.request('resign');
    await c.waitFor('match.end');
    await closeAll([back, b, c]);
  }, 60_000);

  it('a seat away for several steps gets the newest step in one match.sync, without the steps it missed', async () => {
    const table = await seatTable(quick, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    await startTable(table);
    await act(a, 0);
    a.close();
    await a.closed;
    // a's seat misses step 1 and goes on autopilot; b plays on.
    for (let n = 0; n < 4; n += 1) await act(b, n);
    const reached = (await decisionAt(b, 4)).d.step;

    const back = await ScriptedClient.open(quick, a.player, table.room.matchId);
    const sync = await back.waitFor('match.sync');
    expect(back.frames[0]?.t).toBe('match.sync');
    expect(sync.d.step).toBeGreaterThanOrEqual(reached);
    expect(sync.d.view).toMatchObject({ seat: 0 });
    expect(sync.d.seats.find((seat) => seat.seat === 0)).toMatchObject({ controller: 'autopilot', connected: true });
    expect(back.all('match.step').filter((message) => message.d.step < sync.d.step)).toEqual([]);

    for (const client of [back, b]) await client.request('resign');
    await b.waitFor('match.end');
    await closeAll([back, b]);
  }, 60_000);

  it('a socket that sends nothing for the liveness time is closed with 1008; one that pings stays open', async () => {
    const host = await quiet.player();
    const room = await quiet.newRoom(host, { options: SEALED, seatCount: 2 });
    const pinging = await ScriptedClient.open(quiet, host, room.matchId);
    await pinging.waitFor('lobby.state');
    const stop = keepAlive(pinging);
    const silent = await ScriptedClient.open(quiet, await quiet.player(), room.matchId);
    await silent.waitFor('lobby.state');

    const opened = Date.now();
    const { code } = await silent.closed;
    expect(code).toBe(1008);
    expect(Date.now() - opened).toBeGreaterThanOrEqual(1000);
    expect(quiet.output()).toContain('"reason":"silent"');
    await wait(2500);
    expect(pinging.closeCode).toBeNull();
    expect(pinging.all('pong').length).toBeGreaterThan(3);

    stop();
    expect((await pinging.closed).code).toBe(1008);
  }, 30_000);
});
