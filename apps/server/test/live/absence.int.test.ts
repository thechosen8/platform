import type { ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedClient } from './client.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable, type Table } from './tables.ts';

// T041: a player who goes quiet, goes away or gives up (story 4, scenarios 1 to 6; SC-007), with
// short host settings. The test persistence waits 25 ms before storing each leave, and every
// `match.seat` that says a seat has left is checked against `match_leaves` the moment it arrives:
// the leave is stored before anyone is told (T042).

type Step = Extract<ServerMessage, { t: 'match.step' }>;
type SeatMessage = Extract<ServerMessage, { t: 'match.seat' }>;
type End = Extract<ServerMessage, { t: 'match.end' }>;

const handOf = (step: Step): number[] => (step.d.view as { hand: number[] }).hand;

async function act(client: ScriptedClient, n: number): Promise<void> {
  const step = await decisionAt(client, n);
  const answer = await client.request('act', { step: n, action: { bid: handOf(step)[0] } });
  expect(answer.t, `${client.name} at step ${n}: ${JSON.stringify(answer)}`).toBe('ack');
}

function seatSaid(client: ScriptedClient, seat: number, test: (message: SeatMessage) => boolean): Promise<SeatMessage> {
  return client.waitFor('match.seat', (message) => message.d.seat === seat && test(message));
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('absence on %s (T041)', (runtime) => {
  // Short turns for missed decisions; a long offline limit, so only missed decisions count here.
  let quick: LiveServer;
  // Long turns and a short offline limit: only the offline limit forfeits here, and nobody runs out of time.
  let patient: LiveServer;
  const leaveChecks: Promise<{ matchId: string; seat: number; found: boolean }>[] = [];

  function watchLeaves(server: LiveServer, table: Table, clients: readonly ScriptedClient[]): void {
    for (const client of clients) {
      client.listeners.push((message) => {
        if (message.t !== 'match.seat' || message.d.left === null) return;
        const seat = message.d.seat;
        leaveChecks.push(
          server.accounts.sql<{ n: number }[]>`select count(*)::int as n from match_leaves where match_id = ${table.room.matchId} and seat = ${seat}`.then((rows) => ({
            matchId: table.room.matchId,
            seat,
            found: rows[0]?.n === 1,
          })),
        );
      });
    }
  }

  beforeAll(async () => {
    [quick, patient] = await Promise.all([
      startLiveServer(runtime, { turnMs: 2000, bankMs: 0, persistDelayMs: 25, hostSettings: { forfeitMissed: 2, forfeitOfflineMs: 60_000 } }),
      startLiveServer(runtime, { turnMs: 20_000, bankMs: 0, persistDelayMs: 25, hostSettings: { forfeitMissed: 2, forfeitOfflineMs: 1500 } }),
    ]);
  }, 60_000);

  afterAll(async () => {
    // SC-007: no match of this file is left running.
    for (const server of [quick, patient]) {
      if (server === undefined) continue;
      const open = await server.accounts.sql<{ id: string; status: string }[]>`select id, status from matches where status in ('countdown', 'running')`;
      expect(open).toEqual([]);
    }
    const checks = await Promise.all(leaveChecks);
    expect(checks.filter((check) => !check.found)).toEqual([]);
    await Promise.all([quick?.stop(), patient?.stop()]);
  }, 30_000);

  it('one missed decision puts the seat on autopilot for everyone to see; reclaim gives it back from the next decision', async () => {
    const table = await seatTable(quick, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    const watcher = await ScriptedClient.open(quick, await quick.player(), table.room.matchId);
    await watcher.waitFor('lobby.state');
    watchLeaves(quick, table, [a, b, watcher]);
    await startTable(table);
    await act(a, 0);
    await act(b, 0);
    // Step 1: b misses.
    await act(a, 1);
    for (const client of [a, b, watcher]) {
      const said = await seatSaid(client, 1, (message) => message.d.controller === 'autopilot');
      expect(said.d).toEqual({ seat: 1, controller: 'autopilot', connected: true, left: null });
    }
    // Step 2 opened with the stand-in in b's place: taking control back counts from the next one.
    const two = await decisionAt(b, 2);
    expect((await b.request('reclaim')).t).toBe('ack');
    for (const client of [a, b, watcher]) await seatSaid(client, 1, (message) => message.d.controller === 'human');
    expect((await b.request('act', { step: 2, action: { bid: handOf(two)[0] } })).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    await act(a, 2);
    await act(b, 3);
    const locked = await a.waitFor('match.locked', (message) => message.d.step === 3 && message.d.seats.includes(1));
    expect(locked.d.seats).toContain(1);
    // A reclaim by a seat already in control is accepted and changes nothing.
    const seatsBefore = a.all('match.seat').length;
    expect((await b.request('reclaim')).t).toBe('ack');
    expect(a.all('match.seat').slice(seatsBefore).filter((message) => message.d.seat === 1 && message.d.controller !== 'human')).toEqual([]);

    for (const client of [a, b]) await client.request('resign');
    await a.waitFor('match.end');
    await closeAll([a, b, watcher]);
  }, 60_000);

  it('two missed decisions in a row while away forfeit the seat to a bot; the player still receives the match and cannot act', async () => {
    const table = await seatTable(quick, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    watchLeaves(quick, table, [a]);
    await startTable(table);
    await act(a, 0);
    await act(b, 0);
    b.close();
    await b.closed;
    await seatSaid(a, 1, (message) => !message.d.connected);
    // Steps 1 and 2 go by without b.
    await act(a, 1);
    await seatSaid(a, 1, (message) => message.d.controller === 'autopilot');
    await act(a, 2);
    const forfeited = await seatSaid(a, 1, (message) => message.d.left !== null);
    expect(forfeited.d).toMatchObject({ seat: 1, controller: 'bot', left: 'forfeited' });

    // b comes back: the match is still shown, the seat is not b's.
    const back = await ScriptedClient.open(quick, b.player, table.room.matchId);
    const sync = await back.waitFor('match.sync');
    expect(sync.d.you).toMatchObject({ seat: 1, role: 'player' });
    expect(sync.d.seats.find((seat) => seat.seat === 1)).toMatchObject({ controller: 'bot', left: 'forfeited' });
    expect(sync.d.view).toMatchObject({ seat: 1 });
    const step = sync.d.step;
    const hand = (sync.d.view as { hand: number[] }).hand;
    expect((await back.request('act', { step, action: { bid: hand[0] } })).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect((await back.request('reclaim')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect((await back.request('resign')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    // It keeps receiving steps (a, now quiet too, is played by its stand-in).
    await back.waitFor('match.step', (message) => message.d.step > step);

    await a.request('resign');
    const end = await back.waitFor('match.end');
    expect(end.d.end).toBe('all-left');
    await closeAll([a, back]);
  }, 60_000);

  it('the offline limit forfeits a seat that is away, even with no decision missed', async () => {
    const table = await seatTable(patient, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    watchLeaves(patient, table, [a]);
    await startTable(table);
    await act(a, 0);
    await act(b, 0);
    await act(a, 1);
    b.close();
    await b.closed;
    const away = await seatSaid(a, 1, (message) => !message.d.connected);
    const forfeited = await seatSaid(a, 1, (message) => message.d.left !== null);
    expect(forfeited.d).toMatchObject({ seat: 1, controller: 'bot', left: 'forfeited' });
    expect(forfeited.now - away.now).toBeGreaterThanOrEqual(1500);
    expect(forfeited.now - away.now).toBeLessThan(10_000);
    // The stand-in answers for the forfeited seat: step 1 resolves without b.
    await decisionAt(a, 2);
    await a.request('resign');
    await a.waitFor('match.end');
    await closeAll([a]);
  }, 60_000);

  it('a first decision without a move is a no-show; resign hands the seat to a bot', async () => {
    const table = await seatTable(quick, { humans: 3, bots: 0, options: SEALED });
    const [a, b, c] = table.seats as [ScriptedClient, ScriptedClient, ScriptedClient];
    watchLeaves(quick, table, [a, b, c]);
    await startTable(table);
    await act(a, 0);
    await act(c, 0);
    // b never moves: at its deadline it is a no-show.
    for (const client of [a, b, c]) {
      const said = await seatSaid(client, 1, (message) => message.d.left !== null);
      expect(said.d).toMatchObject({ seat: 1, controller: 'bot', left: 'noShow' });
    }
    const one = await decisionAt(a, 1);
    expect(one.d.timedOut).toEqual([1]);
    // c resigns: a bot has the seat at once.
    expect((await c.request('resign')).t).toBe('ack');
    for (const client of [a, b, c]) {
      const said = await seatSaid(client, 2, (message) => message.d.left !== null);
      expect(said.d).toMatchObject({ seat: 2, controller: 'bot', left: 'resigned' });
    }
    // A second resign is no longer the player's to give.
    expect((await c.request('resign')).d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    await a.request('resign');
    await a.waitFor('match.end');
    await closeAll([a, b, c]);
  }, 60_000);

  it('when the last human leaves after someone has acted the match ends at once, later leavers placed higher', async () => {
    const table = await seatTable(patient, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    watchLeaves(patient, table, [a, b]);
    await startTable(table);
    await act(a, 0);
    await act(b, 0);
    await decisionAt(a, 1);
    expect((await a.request('resign')).t).toBe('ack');
    await seatSaid(b, 0, (message) => message.d.left === 'resigned');
    // b leaves a step later than a, so b is placed above a; leaving at the same step would share.
    await act(b, 1);
    await decisionAt(b, 2);
    const before = Date.now();
    expect((await b.request('resign')).t).toBe('ack');
    const ends = (await Promise.all([a, b].map((client) => client.waitFor('match.end')))) as [End, End];
    // At once: no turn of 20 s ran out, and no step resolved after the last leave.
    expect(ends[1].now - before).toBeLessThan(10_000);
    const end = ends[0].d;
    if (end.end === 'aborted') throw new Error('the match was aborted');
    expect(end.end).toBe('all-left');
    expect(end.step).toBe(2);
    expect(end.seed).toMatch(/^[0-9a-f]{64}$/);
    const place = (seat: number) => (end.outcome as { placements: { seat: number; place: number }[] }).placements.find((entry) => entry.seat === seat)!.place;
    expect(place(1)).toBeLessThan(place(0));
    const [row] = await patient.accounts.sql<{ status: string }[]>`select status from matches where id = ${table.room.matchId}`;
    expect(row?.status).toBe('finished');
    await closeAll([a, b]);
  }, 60_000);

  it('when nobody ever acted the match ends aborted, never-started, with no outcome', async () => {
    const table = await seatTable(patient, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    watchLeaves(patient, table, [a, b]);
    await startTable(table);
    await decisionAt(a, 0);
    expect((await a.request('resign')).t).toBe('ack');
    expect((await b.request('resign')).t).toBe('ack');
    const end = await b.waitFor('match.end');
    expect(end.d).toEqual({ end: 'aborted', reason: 'never-started' });
    const endText = b.raw.find((text) => text.includes('"match.end"'))!;
    expect(endText).not.toContain('outcome');
    expect(endText).not.toContain('seed');
    const [row] = await patient.accounts.sql<{ status: string }[]>`select status from matches where id = ${table.room.matchId}`;
    expect(row?.status).toBe('aborted');
    // The room is still held for its grace, and `connect` already says the match is over (review of
    // PR #48, finding 8), for a seat and for anyone else.
    for (const who of [a.player, await patient.player()]) {
      const late = await patient.connect(who, table.room.matchId);
      expect(late.status).toBe(409);
      expect(((await late.json()) as { code: string }).code).toBe('MATCH_OVER');
    }
    await closeAll([a, b]);
  }, 60_000);
});
