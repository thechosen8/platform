import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScriptedClient } from './client.ts';
import { ReconnectingPlayer } from './reconnecting.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { decisionAt, seatTable, startTable } from './tables.ts';

// T046 (story 5) with T048: a server asked to stop (SIGTERM; on Windows the test entry takes the
// line `SIGTERM` on its input for it) closes every connection with 1012, releases its leases, and
// exits within 5 s; the next start, on another NODE_ID, takes the rooms over at once. The lease
// keeps its real 15 s here: had it not been released, the new process could not take the room.

async function act(client: ScriptedClient, n: number): Promise<void> {
  const step = await decisionAt(client, n);
  const bid = (step.d.view as { hand: number[] }).hand[0]!;
  expect((await client.request('act', { step: n, action: { bid } })).t).toBe('ack');
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('shutdown on %s (T046)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { turnMs: 20_000 });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('closes connections with 1012, releases the leases, exits within 5 s, and the next start takes the room at once', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    const matchId = table.room.matchId;
    await startTable(table);
    for (const client of table.seats) await act(client, 0);
    expect(await server.redis.get(`room:${matchId}`)).toBe('a');
    const closes = table.seats.map((client) => client.closed);
    const players = table.seats.map((client) => ReconnectingPlayer.adopt(server, client, matchId));

    const askedAt = Date.now();
    const code = await server.process.askToStop();
    expect(code).toBe(0);
    expect(Date.now() - askedAt).toBeLessThan(5000);
    expect((await Promise.all(closes)).map((close) => close.code)).toEqual([1012, 1012]);
    expect(await server.redis.get(`room:${matchId}`)).toBeNull();
    const [row] = await server.accounts.sql<{ nodeId: string | null; status: string }[]>`select node_id as "nodeId", status from matches where id = ${matchId}`;
    expect(row).toEqual({ nodeId: null, status: 'running' });
    expect(server.output()).toContain('"msg":"server_stopping","signal":"SIGTERM"');
    expect(server.output()).not.toContain('server_shutdown_timeout');

    const startedAt = Date.now();
    const next = await server.startAgain({ NODE_ID: 'b' });
    const boot = next.getStdout().split('\n').find((line) => line.includes('"recovery_done"'));
    expect(JSON.parse(boot!)).toMatchObject({ taken: 1, elsewhere: 0, failed: 0 });
    expect(await server.redis.get(`room:${matchId}`)).toBe('b');

    // The players come back by themselves to the room on its new node and play on.
    for (const player of players) {
      const client = await player.waitForSocket(2);
      expect(client.url).toContain(`/ws/m/b/${matchId}`);
      expect(client.latest('match.sync')!.d).toMatchObject({ phase: 'running', step: 1 });
    }
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    for (const player of players) expect(await player.request('resign')).toBe('ack');
    await players[0]!.current.waitFor('match.end');
    await Promise.all(players.map((player) => player.close()));
  }, 90_000);
});
