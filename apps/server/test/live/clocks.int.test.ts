import type { ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedClient } from './client.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable } from './tables.ts';

// T029: the clocks as the client sees them (story 2; story 1, scenario 4). The server and the test
// run on one machine, so the server's `now` and the test's `Date.now()` are the same clock.

type Step = Extract<ServerMessage, { t: 'match.step' }>;

// Generous, so that a loaded machine still answers in time where the test means it to.
const TURN_MS = 2000;
const BANK_MS = 3000;

const sleepUntil = (at: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));

function clockOf(step: Step, seat: number): { turnEndsAt: number; dueAt: number } {
  const clock = step.d.decision!.clocks.find((entry) => entry.seat === seat);
  if (clock === undefined) throw new Error(`no clock for seat ${seat}`);
  return clock;
}

const handOf = (step: Step): number[] => (step.d.view as { hand: number[] }).hand;

describe.skipIf(skipLiveTests).each(selectedRuntimes())('clocks on %s (T029)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { turnMs: TURN_MS, bankMs: BANK_MS });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('gives every message the time, each seat its deadlines, resolves at once when all answer, and plays a silent seat at its deadline', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    const watcher = await ScriptedClient.open(server, await server.player(), table.room.matchId);
    await watcher.waitFor('lobby.state');
    const received = new Map<ScriptedClient, Array<{ now: number; at: number }>>();
    for (const client of [a, b, watcher]) {
      const times: Array<{ now: number; at: number }> = [];
      received.set(client, times);
      client.listeners.push((message) => times.push({ now: message.now, at: Date.now() }));
    }
    await startTable(table);

    // Step 0: each seat's clock is its turn, then its bank, from when the decision opened.
    const zero = await decisionAt(a, 0);
    const opened = zero.d.decision!.openedAt;
    for (const seat of [0, 1]) expect(clockOf(zero, seat)).toEqual({ seat, turnEndsAt: opened + TURN_MS, dueAt: opened + TURN_MS + BANK_MS });
    expect((await decisionAt(b, 0)).d.decision).toEqual(zero.d.decision);
    expect((await decisionAt(watcher, 0)).d.decision).toEqual(zero.d.decision);

    // Everyone answers at once: the step resolves without waiting for any deadline.
    expect((await a.request('act', { step: 0, action: { bid: handOf(zero)[0] } })).t).toBe('ack');
    expect((await b.request('act', { step: 0, action: { bid: handOf(await decisionAt(b, 0))[0] } })).t).toBe('ack');
    const one = await decisionAt(a, 1);
    expect(one.now).toBeLessThan(clockOf(zero, 0).turnEndsAt);
    expect(one.d.timedOut).toEqual([]);

    // Step 1: b answers well into its bank, so its bank is smaller than a's from now on.
    expect((await a.request('act', { step: 1, action: { bid: handOf(one)[0] } })).t).toBe('ack');
    await sleepUntil(clockOf(one, 1).turnEndsAt + 2000);
    expect((await b.request('act', { step: 1, action: { bid: handOf(await decisionAt(b, 1))[0] } })).t).toBe('ack');

    // Step 2: b says nothing. Its deadline comes before a's, so the decision is still open after it.
    const two = await decisionAt(b, 2);
    const dueB = clockOf(two, 1).dueAt;
    const dueA = clockOf(two, 0).dueAt;
    expect(dueA - clockOf(two, 0).turnEndsAt).toBe(BANK_MS);
    expect(dueB - clockOf(two, 1).turnEndsAt).toBeLessThanOrEqual(BANK_MS - 1900);
    expect(dueA - dueB).toBeGreaterThan(1500);

    // 1 ms late: the seat is no longer the player's.
    await sleepUntil(dueB + 1);
    const late = await b.request('act', { step: 2, action: { bid: handOf(two)[0] } });
    expect(late.d).toMatchObject({ code: 'SEAT_NOT_CONTROLLED' });
    expect(late.now).toBeGreaterThan(dueB);

    // The stand-in took b's seat at its deadline, and everyone was told.
    for (const client of [a, b, watcher]) {
      const seat = await client.waitFor('match.seat', (message) => message.d.seat === 1 && message.d.controller === 'autopilot');
      expect(seat.now).toBeGreaterThanOrEqual(dueB);
      expect(seat.d.left).toBeNull();
      const locked = await client.waitFor('match.locked', (message) => message.d.step === 2 && message.d.seats.includes(1));
      expect(locked.now).toBeGreaterThanOrEqual(dueB);
    }
    // a answers in time; the step resolves, and every viewer is told b was timed out.
    expect((await a.request('act', { step: 2, action: { bid: handOf(await decisionAt(a, 2))[0] } })).t).toBe('ack');
    for (const client of [a, b, watcher]) {
      const three = await client.waitFor('match.step', (message) => message.d.step === 3);
      expect(three.d.timedOut).toEqual([1]);
      expect(three.now).toBeLessThan(dueA);
    }

    // Every message carried the server's time, and it was the time it was sent.
    for (const times of received.values()) {
      expect(times.length).toBeGreaterThan(5);
      for (const { now, at } of times) {
        expect(now).toBeLessThanOrEqual(at + 5);
        expect(at - now).toBeLessThan(5000);
      }
    }
    for (const client of [a, b, watcher]) {
      for (const text of client.raw) expect(typeof (JSON.parse(text) as { now?: unknown }).now).toBe('number');
      expect(client.invalid).toEqual([]);
    }
    for (const client of [a, b]) await client.request('resign');
    await closeAll([a, b, watcher]);
  }, 60_000);
});
