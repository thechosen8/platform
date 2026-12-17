import type { ServerMessage } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoplay, type ScriptedClient } from './client.ts';
import { SEALED, SEQUENTIAL, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable, type Table } from './tables.ts';

// T013: whole matches of the reference game through the real server, on Bun and on Node, with
// scripted clients and bots, from the lobby to `match.end`. The test persistence waits 25 ms before
// storing each step, so a step message sent before its step is stored would be seen here.

type End = Extract<ServerMessage, { t: 'match.end' }>;
type Placements = { placements: { seat: number; place: number }[] };

/** Every command sent got exactly one answer per sending (FR-009). */
function expectOneAnswerEach(client: ScriptedClient): void {
  for (const [id, times] of client.sent) {
    expect(client.answersTo(id).length, `${client.name}: answers to ${id}`).toBe(times);
  }
  expect(client.invalid, `${client.name}: frames the protocol refuses`).toEqual([]);
}

/** Places as the ranking gives them: 1 plus the number of seats placed better; equal ones share. */
function expectSharedPlaces(outcome: Placements): void {
  for (const { seat, place } of outcome.placements) {
    const better = outcome.placements.filter((other) => other.place < place).length;
    expect(place, `the place of seat ${seat}`).toBe(better + 1);
  }
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('a whole match through the server on %s (T013)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { persistDelayMs: 25 });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  /**
   * Checks, on every step message as it arrives, that the step is already in PostgreSQL (FR-013).
   * The query is sent the moment the message is read.
   */
  function watchStored(table: Table): () => Promise<void> {
    const checks: Promise<{ step: number; found: boolean }>[] = [];
    for (const client of table.seats) {
      client.listeners.push((message) => {
        if (message.t !== 'match.step' || message.d.step === 0) return;
        const step = message.d.step;
        checks.push(
          server.accounts.sql<{ n: number }[]>`select count(*)::int as n from match_steps where match_id = ${table.room.matchId} and step = ${step}`.then((rows) => ({
            step,
            found: rows[0]?.n === 1,
          })),
        );
      });
    }
    return async () => {
      const results = await Promise.all(checks);
      expect(results.length).toBeGreaterThan(0);
      expect(results.filter((result) => !result.found)).toEqual([]);
    };
  }

  async function playToEnd(table: Table): Promise<End[]> {
    const ends = await Promise.all(table.seats.map((client) => autoplay(client)));
    for (const end of ends) expect(end.d).toEqual(ends[0]!.d);
    return ends;
  }

  for (const [variant, options] of [['sealed', SEALED], ['sequential', SEQUENTIAL]] as const) {
    it(`two players and two bots play a ${variant} match to the end`, async () => {
      const table = await seatTable(server, { humans: 2, bots: 2, options });
      const stored = watchStored(table);
      await startTable(table);
      const [end] = await playToEnd(table);
      expect(end!.d.end).toBe('complete');
      if (end!.d.end !== 'aborted') {
        expect(end!.d.seed).toMatch(/^[0-9a-f]{64}$/);
        expectSharedPlaces(end!.d.outcome as Placements);
      }
      await stored();
      for (const client of table.seats) expectOneAnswerEach(client);
      const [row] = await server.accounts.sql<{ status: string; step: number }[]>`select status, step from matches where id = ${table.room.matchId}`;
      expect(row?.status).toBe('finished');
      expect(row?.step).toBe(variant === 'sealed' ? 13 : 13 * 4);
      await closeAll(table.seats);
    }, 120_000);

    it(`eight players play a ${variant} match to the end`, async () => {
      const table = await seatTable(server, { humans: 8, options });
      const stored = watchStored(table);
      await startTable(table);
      const [end] = await playToEnd(table);
      expect(end!.d.end).toBe('complete');
      await stored();
      for (const client of table.seats) expectOneAnswerEach(client);
      await closeAll(table.seats);
    }, 180_000);
  }

  it('a repeated command id gets its first answer and is applied once; another step is stale; locks name seats only', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED });
    await startTable(table);
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    const opened = await decisionAt(a, 0);
    const hand = (opened.d.view as { hand: number[] }).hand;
    const [first, second] = [hand[0]!, hand[1]!];

    // FR-011: a step that is not the open one is stale, before and after.
    expect((await a.request('act', { step: 1, action: { bid: first } })).d).toMatchObject({ code: 'STALE_STEP' });
    expect((await a.request('act', { step: 99, action: { bid: first } })).d).toMatchObject({ code: 'STALE_STEP' });

    // FR-010: the same id twice; the second, with another card, gets the first answer and changes nothing.
    const firstAnswer = await a.request('act', { step: 0, action: { bid: first } }, 'repeat-me');
    expect(firstAnswer.t).toBe('ack');
    const again = await a.request('act', { step: 0, action: { bid: second } }, 'repeat-me');
    expect(again.t).toBe(firstAnswer.t);
    expect(again.d).toEqual(firstAnswer.d);

    // FR-012: b sees that seat 0 has answered, and nothing of what.
    const locked = await b.waitFor('match.locked', (message) => message.d.seats.includes(a.seat()!));
    expect(Object.keys(locked.d).sort()).toEqual(['seats', 'step']);
    const lockedText = b.raw.filter((text) => text.includes('"match.locked"'));
    for (const text of lockedText) expect(Object.keys((JSON.parse(text) as { d: object }).d).sort()).toEqual(['seats', 'step']);

    const handB = (await decisionAt(b, 0)).d.view as { hand: number[] };
    expect((await b.request('act', { step: 0, action: { bid: handB.hand[0] } })).t).toBe('ack');
    // The step resolves with seat 0's first card: the second card is still in its hand.
    const next = await decisionAt(a, 1);
    const handAfter = (next.d.view as { hand: number[] }).hand;
    expect(handAfter).not.toContain(first);
    expect(handAfter).toContain(second);
    // And the repeat is still answered the same once the step has moved on.
    const late = await a.request('act', { step: 0, action: { bid: second } }, 'repeat-me');
    expect(late.d).toEqual(firstAnswer.d);

    for (const client of table.seats) expectOneAnswerEach(client);
    await closeAll(table.seats);
  }, 60_000);

  it('the final ranking of a team match shows teammates sharing their place', async () => {
    const table = await seatTable(server, { humans: 2, bots: 2, options: { variant: 'sealed', teams: true } });
    await startTable(table);
    const [end] = await playToEnd(table);
    if (end!.d.end === 'aborted') throw new Error('the match was aborted');
    const outcome = end!.d.outcome as Placements;
    expectSharedPlaces(outcome);
    // Teams alternate by seat: 0 and 2 against 1 and 3.
    const place = (seat: number) => outcome.placements.find((entry) => entry.seat === seat)!.place;
    expect(place(0)).toBe(place(2));
    expect(place(1)).toBe(place(3));
    await closeAll(table.seats);
  }, 120_000);
});
