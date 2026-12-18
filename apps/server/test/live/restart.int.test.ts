import type { ConnectResponse, ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SpawnedServer } from '../helpers/spawn-server.ts';
import { ScriptedClient } from './client.ts';
import { ReconnectingPlayer } from './reconnecting.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer, type Player } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable } from './tables.ts';

// T045 (story 5; FR-021, FR-022, FR-023) with T047 and T048: the server is a real process that is
// killed, as a crash would, and started again over the same database and Redis. Clients come back by
// themselves (test/live/reconnecting.ts). The lease lives 3 s and is renewed every second here, so
// that another node can take a room over within a test. Every process a test starts is stopped by
// `afterAll`, also when a test fails (test/helpers/accounts-server.ts keeps them all).

type Picture = Extract<ServerMessage, { t: 'match.step' | 'match.sync' }>;
interface RefView {
  seat: number | null;
  hand: number[] | null;
  rounds: { bids: number[] }[];
}

const TURN_MS = 6000;
const RESUME_MIN_MS = 15_000;
const LEASE = { TEST_LEASE_TTL_MS: '3000', TEST_LEASE_RENEW_MS: '1000' };

const viewOf = (client: ScriptedClient): RefView => {
  const picture = client.frames.filter((frame): frame is Picture => frame.t === 'match.step' || frame.t === 'match.sync').at(-1);
  if (picture === undefined) throw new Error(`${client.name} has no picture`);
  return picture.d.view as RefView;
};

async function act(client: ScriptedClient, n: number): Promise<number> {
  const step = await decisionAt(client, n);
  const bid = (step.d.view as RefView).hand![0]!;
  const answer = await client.request('act', { step: n, action: { bid } });
  expect(answer.t, `${client.name} at step ${n}: ${JSON.stringify(answer)}`).toBe('ack');
  return bid;
}

/** Acts on the newest socket of a player who came back, from the hand its picture shows. */
async function actAgain(player: ReconnectingPlayer, n: number): Promise<void> {
  const bid = viewOf(player.current).hand![0]!;
  expect(await player.request('act', { step: n, action: { bid } })).toBe('ack');
}

/** The lines of a process's output that are JSON logs with this `msg`. */
function logged(output: string, msg: string): Record<string, unknown>[] {
  return output
    .split('\n')
    .filter((line) => line.includes(`"msg":"${msg}"`))
    .map((line) => JSON.parse(line.slice(line.indexOf('{'))) as Record<string, unknown>);
}

async function waitFor<T>(read: () => Promise<T> | T, test: (value: T) => boolean, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (test(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function endMatch(players: readonly ReconnectingPlayer[]): Promise<void> {
  for (const player of players) expect(await player.request('resign')).toBe('ack');
  await players[0]!.current.waitFor('match.end');
  await Promise.all(players.map((player) => player.close()));
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('restart on %s (T045, T047, T048)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { turnMs: TURN_MS, env: LEASE });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  const statusOf = async (matchId: string): Promise<{ status: string; nodeId: string | null; endedAt: Date | null; outcome: unknown; result: unknown }> => {
    const [row] = await server.accounts.sql<{ status: string; nodeId: string | null; endedAt: Date | null; outcome: unknown; result: unknown }[]>`
      select status, node_id as "nodeId", ended_at as "endedAt", outcome, result from matches where id = ${matchId}`;
    return row!;
  };

  it('a killed server comes back: the match goes on from its last step, the decision reopens with at least 15 s, and a move acknowledged before the kill counts from the pending store', async () => {
    const table = await seatTable(server, { humans: 3, options: SEALED });
    const matchId = table.room.matchId;
    await startTable(table);
    for (const client of table.seats) await act(client, 0);
    const [a] = table.seats as [ScriptedClient];
    const bid = await act(a, 1);
    // The pending store has it (T038), as the data model gives it.
    const kept = await server.redis.hgetall(`m:${matchId}:pending`);
    const atStep1 = Object.entries(kept).filter(([field, text]) => field !== '#seq' && (JSON.parse(text) as { step: number }).step === 1);
    expect(atStep1.map(([field]) => field.split(':')[0])).toEqual(['0']);
    expect(JSON.parse(atStep1[0]![1])).toMatchObject({ step: 1, action: { bid } });
    expect(await server.redis.pttl(`m:${matchId}:pending`)).toBeGreaterThan(9 * 60_000);

    const players = table.seats.map((client) => ReconnectingPlayer.adopt(server, client, matchId));
    const killedAt = Date.now();
    await server.restart();
    const output = server.output();
    expect(logged(output, 'recovery_done')[0]).toMatchObject({ open: 1, taken: 1, elsewhere: 0, failed: 0 });
    expect(logged(output, 'pending_refed')[0]).toMatchObject({ matchId, count: 1, step: 1 });

    const clients = await Promise.all(players.map((player) => player.waitForSocket(2)));
    const syncs = clients.map((client) => client.latest('match.sync')!);
    for (const [seat, sync] of syncs.entries()) {
      expect(sync.d).toMatchObject({ phase: 'running', step: 1, locked: [0] });
      expect(sync.d.view).toMatchObject({ seat, rounds: [{}] });
      const decision = sync.d.decision!;
      expect(decision.step).toBe(1);
      expect(decision.openedAt).toBeGreaterThanOrEqual(killedAt);
      for (const clock of decision.clocks) expect(clock.dueAt - decision.openedAt).toBeGreaterThanOrEqual(RESUME_MIN_MS);
    }
    expect(syncs[0]!.d.mine).toEqual({ bid });
    expect(syncs[1]!.d.mine).toBeNull();
    // The kept move outlives the reopened decision by the grace, so a second restart finds it too.
    const dueAt = Math.max(...syncs[0]!.d.decision!.clocks.map((clock) => clock.dueAt));
    await waitFor(() => server.redis.pttl(`m:${matchId}:pending`), (ttl) => Date.now() + ttl >= dueAt + 10 * 60_000 - 2000, 'the expiry moved to the new deadline');
    // Nothing had to be sent again: the server kept it.
    expect(players.flatMap((player) => player.resent)).toEqual([]);

    const [, b, c] = players as [ReconnectingPlayer, ReconnectingPlayer, ReconnectingPlayer];
    await actAgain(b, 1);
    await actAgain(c, 1);
    const resolved = await players[0]!.current.waitFor('match.step', (message) => message.d.step === 2);
    expect((resolved.d.view as RefView).rounds[1]?.bids[0]).toBe(bid);
    await endMatch(players);
  }, 120_000);

  it('with the pending store emptied too, the client sends its acknowledged move again and it counts once', async () => {
    const table = await seatTable(server, { humans: 3, options: SEALED });
    const matchId = table.room.matchId;
    await startTable(table);
    for (const client of table.seats) await act(client, 0);
    const players = table.seats.map((client) => ReconnectingPlayer.adopt(server, client, matchId));
    const [a, b, c] = players as [ReconnectingPlayer, ReconnectingPlayer, ReconnectingPlayer];
    await decisionAt(a.current, 1);
    const bid = viewOf(a.current).hand![0]!;
    expect(await a.request('act', { step: 1, action: { bid } }, 'kept-act')).toBe('ack');

    await server.process.kill();
    expect(await server.redis.del(`m:${matchId}:pending`)).toBe(1);
    await server.startAgain();
    expect(server.output()).not.toContain('"pending_refed"');

    const back = await a.waitForSocket(2);
    expect(back.latest('match.sync')!.d).toMatchObject({ step: 1, mine: null, locked: [] });
    await a.waitUntil(() => a.resent.includes('kept-act') && back.answersTo('kept-act').length === 1, 'the move sent again');
    expect(back.answersTo('kept-act')[0]?.t).toBe('ack');
    await b.waitForSocket(2);
    await c.waitForSocket(2);
    await actAgain(b, 1);
    await actAgain(c, 1);
    const resolved = await back.waitFor('match.step', (message) => message.d.step === 2);
    expect((resolved.d.view as RefView).rounds).toHaveLength(2);
    expect((resolved.d.view as RefView).rounds[1]?.bids[0]).toBe(bid);
    expect(back.answersTo('kept-act')).toHaveLength(1);
    await endMatch(players);
  }, 120_000);

  it('a restart during the countdown starts the countdown again; a waiting room keeps its seats, bots, settings and code', async () => {
    const countdown = { TEST_HOST_SETTINGS: JSON.stringify({ countdownMs: 8000 }) };
    await server.restart(countdown);

    // A waiting room: a host, a second player, a bot and a clock preset changed from the one it was made with.
    const host = await server.player();
    const room = await server.newRoom(host, { options: SEALED, seatCount: 4, spectatorsAllowed: false });
    const hostClient = await ScriptedClient.open(server, host, room.matchId);
    await hostClient.waitFor('lobby.state');
    const guest = await ScriptedClient.open(server, await server.player(), room.matchId);
    await guest.waitFor('lobby.state');
    expect((await guest.request('lobby.seat', { seat: 1 })).t).toBe('ack');
    expect((await hostClient.request('lobby.bot', { seat: 2, botId: 'heuristic' })).t).toBe('ack');
    expect((await hostClient.request('lobby.settings', { clockPreset: 'standard' })).t).toBe('ack');
    await hostClient.waitFor('lobby.state', (message) => message.d.clockPreset === 'standard' && message.d.seats[2]?.occupant !== null);
    const { you: _you, closesAt: _closesAt, ...before } = hostClient.latest('lobby.state')!.d;

    // A match counting down.
    const table = await seatTable(server, { humans: 2, options: SEALED });
    expect((await table.host.request('start')).t).toBe('ack');
    for (const client of table.seats) await client.waitFor('match.step', (message) => message.d.startsAt !== undefined);

    const lobby = [hostClient, guest].map((client) => ReconnectingPlayer.adopt(server, client, room.matchId));
    const players = table.seats.map((client) => ReconnectingPlayer.adopt(server, client, table.room.matchId));
    const killedAt = Date.now();
    await server.restart(countdown);
    expect(logged(server.output(), 'recovery_done')[0]).toMatchObject({ open: 2, taken: 2, failed: 0 });

    const hostBack = await lobby[0]!.waitForSocket(2);
    const { you, closesAt: _again, ...after } = hostBack.latest('lobby.state')!.d;
    expect(after).toEqual(before);
    expect(you).toMatchObject({ seat: 0, host: true });
    expect(after.clockPreset).toBe('standard');
    expect(after.seats.map((seat) => seat.occupant?.kind ?? null)).toEqual(['human', 'human', 'bot', null]);
    expect((await server.lookup(host, room.code)).status).toBe(200);

    for (const player of players) {
      const sync = (await player.waitForSocket(2)).latest('match.sync')!;
      expect(sync.d.phase).toBe('countdown');
      expect(sync.d.startsAt).toBeGreaterThanOrEqual(killedAt + 8000);
    }
    for (const player of players) await decisionAt(player.current, 0);

    await endMatch(players);
    await Promise.all(lobby.map((player) => player.close()));
    await server.restart();
  }, 120_000);

  it('a match whose last step was stored but whose end was not is finished on boot with the same result, stored once', async () => {
    await server.restart({ TEST_HOLD_FINISH: '1' });
    const table = await seatTable(server, { humans: 2, options: SEALED });
    const matchId = table.room.matchId;
    await startTable(table);
    for (const client of table.seats) await act(client, 0);
    // Both resign: the leaves are stored, the end is not (the test persistence holds it).
    for (const client of table.seats) expect((await client.request('resign')).t).toBe('ack');
    const held = await waitFor(() => logged(server.output(), 'test_finish_held'), (lines) => lines.length > 0, 'the held finish');
    expect(held[0]).toMatchObject({ matchId, end: 'all-left' });
    expect((await statusOf(matchId)).status).toBe('running');

    await server.restart({ TEST_HOLD_FINISH: '0' });
    const done = await waitFor(() => statusOf(matchId), (row) => row.status === 'finished', 'the stored end');
    expect(done.outcome).toEqual(held[0]!['outcome']);
    expect((done.result as { end: string }).end).toBe('all-left');
    expect(logged(server.output(), 'recovery_done')[0]).toMatchObject({ failed: 0 });

    // Stored once: another restart does not take the match up again and changes nothing.
    await server.restart();
    expect(logged(server.output(), 'room_resumed').filter((line) => line['matchId'] === matchId)).toEqual([]);
    expect(await statusOf(matchId)).toEqual(done);
    await closeAll(table.seats);
  }, 120_000);

  it('two server processes with different NODE_ID never both run one room; a session ended on one closes its sockets on the other', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    const matchId = table.room.matchId;
    await startTable(table);
    // One step resolved, so the match taken up goes on running rather than counting down again.
    for (const client of table.seats) await act(client, 0);
    const nodeA = server.process;
    const nodeB: SpawnedServer = await server.sibling({ NODE_ID: 'b' });
    // Every open room (this match, and the waiting room of an earlier test) is A's: B takes none.
    const bootB = logged(nodeB.getStdout(), 'recovery_done')[0]!;
    expect(bootB).toMatchObject({ taken: 0, failed: 0 });
    expect(bootB['elsewhere']).toBe(bootB['open']);

    // Through B, connect names A; a socket at B for the match is refused while A holds it.
    const connectVia = (node: SpawnedServer) => (who: Player, id: string) =>
      fetch(`${node.url}/api/matches/${encodeURIComponent(id)}/connect`, {
        method: 'POST',
        headers: { origin: server.webOrigin, cookie: who.cookie, 'x-forwarded-for': who.address },
      });
    const [a] = table.seats as [ScriptedClient];
    const answer = (await (await connectVia(nodeB)(a.player, matchId)).json()) as ConnectResponse;
    expect(answer.url).toContain(`/ws/m/a/${matchId}`);
    const second = (await (await connectVia(nodeB)(a.player, matchId)).json()) as ConnectResponse;
    const atB = `ws://127.0.0.1:${nodeB.port}/ws/m/b/${matchId}`;
    await expect(ScriptedClient.openTicket(a.player, atB, second.ticket)).rejects.toThrow();
    expect(nodeB.getStdout()).toContain('"reason":"room"');
    expect(await server.redis.get(`room:${matchId}`)).toBe('a');

    // A proxy sends `/ws/m/b/…` to B and `/ws/m/a/…` to A.
    const toNode = (url: string): string => (url.includes('/ws/m/b/') ? url.replace(`:${nodeA.port}/`, `:${nodeB.port}/`) : url);
    const players = table.seats.map((client) => ReconnectingPlayer.adopt(server, client, matchId));
    for (const player of players) player.route = { connect: connectVia(nodeB), socketUrl: toNode };

    // A dies: once its lease has run out, B takes the room up from storage.
    await nodeA.kill();
    for (const player of players) {
      const client = await player.waitForSocket(2, 30_000);
      expect(client.url).toContain(`:${nodeB.port}/ws/m/b/`);
      expect(client.latest('match.sync')!.d).toMatchObject({ phase: 'running', step: 1 });
    }
    expect(await server.redis.get(`room:${matchId}`)).toBe('b');
    expect(logged(nodeB.getStdout(), 'room_resumed').filter((line) => line['matchId'] === matchId)).toHaveLength(1);

    // A starts again and leaves the room to B.
    const again = await server.startAgain();
    expect(logged(again.getStdout(), 'recovery_done')[0]).toMatchObject({ failed: 0 });
    expect(logged(again.getStdout(), 'recovery_done')[0]!['elsewhere']).toBeGreaterThanOrEqual(1);
    const viaA = (await (await server.connect(a.player, matchId)).json()) as ConnectResponse;
    expect(viaA.url).toContain(`/ws/m/b/${matchId}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(logged(again.getStdout(), 'room_resumed').filter((line) => line['matchId'] === matchId)).toEqual([]);
    expect(await server.redis.get(`room:${matchId}`)).toBe('b');

    // a signs out through A: its socket on B is closed at once (T048, Redis pub/sub), not at its next command.
    const [pa, pb] = players as [ReconnectingPlayer, ReconnectingPlayer];
    pa.stopComingBack();
    const signedOutAt = Date.now();
    expect((await server.accounts.post('/api/auth/sign-out', {}, a.player.cookie, { 'x-forwarded-for': a.player.address })).status).toBe(200);
    expect((await pa.current.closed).code).toBe(1008);
    expect(Date.now() - signedOutAt).toBeLessThan(5000);
    expect(pb.current.closeCode).toBeNull();

    expect(await pb.request('resign')).toBe('ack');
    await pb.close();
    await nodeB.stop();
  }, 150_000);
});
