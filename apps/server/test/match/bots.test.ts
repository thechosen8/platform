import { createRng } from '@chosen8/engine';
import type { BotDefinition, GameTypes } from '@chosen8/engine';
import { refbidV1, type AnyGameEntry } from '@chosen8/games-registry';
import { describe, expect, it } from 'vitest';
import { carryOutBot, type RunBotEffect } from '../../src/match/bots.ts';

// T018: carrying out `runBot` (research R19). The bots here are made up; the view is made up too
// and holds a marker that must never reach a log line.

const RNG_SEED = 'b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b07b';
const SECRET = 'hand-marker-7f3a';

interface Call { view: unknown; seat: number; draws: number[]; budgetMs: number }

function harness(decide: BotDefinition<GameTypes>['decide']) {
  const calls: Call[] = [];
  const lines: string[] = [];
  const deferred: (() => void)[] = [];
  let clock = 50_000;
  const recorder: BotDefinition<GameTypes> = {
    label: 'Recorder',
    strength: 1,
    decide(view, seat, rng, budgetMs) {
      calls.push({ view, seat, draws: [rng.next(), rng.next(), rng.int(100)], budgetMs });
      return decide(view, seat, rng, budgetMs);
    },
  };
  const entry: AnyGameEntry = { ...(refbidV1 as AnyGameEntry), bots: { ...refbidV1.bots, recorder } };
  const runner = {
    now: () => clock,
    defer: (task: () => void) => { deferred.push(task); },
    log: (line: string) => { lines.push(line); },
  };
  return {
    calls, lines, entry, runner,
    advance: (ms: number) => { clock += ms; },
    runDeferred: () => { while (deferred.length > 0) deferred.shift()!(); },
  };
}

const effect = (over: Partial<RunBotEffect> = {}): RunBotEffect => ({
  t: 'runBot', seat: 2, step: 4, bot: 'recorder', view: { seat: 2, hand: [3, 5], note: SECRET }, rngSeed: RNG_SEED, budgetMs: 2000, ...over,
});

describe('carrying out runBot (T018)', () => {
  it('runs the bot on a later turn, never inside the call', async () => {
    const h = harness(() => ({ bid: 3 }));
    const answer = carryOutBot(h.entry, effect(), h.runner, 'm1');
    expect(h.calls).toHaveLength(0);
    h.runDeferred();
    await expect(answer).resolves.toEqual({ action: { bid: 3 }, at: 50_000 });
  });

  it('gives the bot exactly the effect\'s view and seat, a random source from its seed and its budget', async () => {
    const h = harness(() => null);
    const given = effect({ seat: 1, view: { seat: 1, hand: [7], note: SECRET }, budgetMs: 1234 });
    const answer = carryOutBot(h.entry, given, h.runner, 'm1');
    h.runDeferred();
    await answer;
    const rng = createRng(RNG_SEED);
    expect(h.calls).toEqual([{ view: given.view, seat: 1, draws: [rng.next(), rng.next(), rng.int(100)], budgetMs: 1234 }]);
    // A copy: a bot that writes to its view changes nothing the room holds.
    expect(h.calls[0]!.view).not.toBe(given.view);
  });

  it('reports the time the bot finished, so a bot past its budget is late for the host', async () => {
    const h = harness(() => {
      h.advance(2500);
      return { bid: 5 };
    });
    const answer = carryOutBot(h.entry, effect(), h.runner, 'm1');
    h.runDeferred();
    await expect(answer).resolves.toEqual({ action: { bid: 5 }, at: 52_500 });
  });

  it('answers nothing for a bot that throws, and logs no part of the view or the error', async () => {
    const h = harness(() => {
      throw new Error(`bad view ${SECRET}`);
    });
    const answer = carryOutBot(h.entry, effect(), h.runner, 'm1');
    h.runDeferred();
    await expect(answer).resolves.toBeNull();
    expect(h.lines).toHaveLength(1);
    expect(JSON.parse(h.lines[0]!)).toEqual({ level: 'warn', msg: 'bot_failed', matchId: 'm1', seat: 2, step: 4 });
    expect(h.lines.join('\n')).not.toContain(SECRET);
  });

  it('answers nothing for a bot the entry does not have, and a pass for an undefined answer', async () => {
    const h = harness(() => undefined as unknown as null);
    const unknown = carryOutBot(h.entry, effect({ bot: 'nobody' }), h.runner, 'm1');
    const passing = carryOutBot(h.entry, effect(), h.runner, 'm1');
    h.runDeferred();
    await expect(unknown).resolves.toBeNull();
    await expect(passing).resolves.toEqual({ action: null, at: 50_000 });
    expect(JSON.parse(h.lines[0]!)).toMatchObject({ level: 'error', msg: 'bot_unknown' });
  });
});
