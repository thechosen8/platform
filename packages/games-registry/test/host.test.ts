// Refbid under the real match host: whole bots-only matches through `startHost` and `reduceHost`
// with the registry entry's bots, the way a shell runs them. This is a small check that the entry
// and the host fit together; the full driver with simulated time is the property kit's.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { checkConfig, checkOutcome, createRng, reduceHost, startHost } from '@chosen8/engine';
import type { HostEffect, MatchConfig, MatchResult } from '@chosen8/engine';
import type { RefbidOptions, RefbidTypes } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { refbidV1 } from '../src/index.ts';

const T0 = 1_800_000_000_000;
const SEED = '5eed00112233445566778899aabbccddeeff00112233445566778899aabbccdd';   // made up

/** A config with a bot in every seat, alternating the entry's two bots. */
function configOf(options: RefbidOptions, teams: readonly (number | null)[]): MatchConfig<RefbidOptions> {
  return {
    v: 1,
    gameId: refbidV1.definition.id,
    rulesVersion: refbidV1.definition.rulesVersion,
    seats: teams.map((team, seat) => ({ seat, team, occupant: { kind: 'bot', bot: seat % 2 === 0 ? 'heuristic' : 'random' } })),
    options,
    clock: { ...refbidV1.definition.clockPresets['standard']! },
    seed: SEED,
    standInBot: refbidV1.standInBot,
    settings: {
      countdownMs: 0, botBudgetMs: 2000, resumeMinMs: 15000, botReactMs: 1200, forfeitMissed: 2, forfeitOfflineMs: 180000, snapshotEvery: 25,
    },
  };
}

/** Runs the match as a shell would: every `runBot` effect is answered by that bot, at once. */
function run(config: MatchConfig<RefbidOptions>): { effects: HostEffect<RefbidTypes>[]; result: MatchResult<RefbidTypes> | null; aborted: string | null } {
  const def = refbidV1.definition;
  const started = startHost(def, { config, connected: [], now: T0 });
  let h = started.h;
  const effects = [...started.effects];
  for (let i = 0; i < effects.length; i++) {
    const effect = effects[i]!;
    if (effect.t !== 'runBot') continue;
    const action = refbidV1.bots[effect.bot]!.decide(effect.view, effect.seat, createRng(effect.rngSeed), effect.budgetMs);
    const next = reduceHost(h, { t: 'botAction', now: h.now, seat: effect.seat, step: effect.step, action }, def);
    h = next.h;
    effects.push(...next.effects);
  }
  const finish = effects.find((effect) => effect.t === 'finish');
  const abort = effects.find((effect) => effect.t === 'abort');
  return { effects, result: finish?.t === 'finish' ? finish.result : null, aborted: abort?.t === 'abort' ? abort.reason : null };
}

describe('refbid under the match host', () => {
  const tables: { options: RefbidOptions; teams: (number | null)[] }[] = [
    { options: { variant: 'sealed', teams: false }, teams: [null, null] },
    { options: { variant: 'sealed', teams: false }, teams: [null, null, null, null, null, null, null, null] },
    { options: { variant: 'sequential', teams: false }, teams: [null, null, null, null, null] },
    { options: { variant: 'sealed', teams: true }, teams: [0, 1, 0, 1] },
    { options: { variant: 'sequential', teams: true }, teams: [0, 0, 1, 1, 2, 2] },
  ];

  for (const { options, teams } of tables) {
    it(`${options.variant}, ${teams.length} seats${options.teams ? ' in teams' : ''}: plays to the end with no bot answer refused`, () => {
      const config = configOf(options, teams);
      expect(checkConfig(refbidV1, config)).toEqual({ ok: true });
      const { result, aborted } = run(config);
      expect(aborted).toBeNull();
      expect(result).not.toBeNull();
      expect(result!.end).toBe('complete');
      expect(result!.step).toBe(refbidV1.definition.maxSteps({ seats: config.seats, options }));
      expect(result!.outcome.reason).toBe('complete');
      expect(checkOutcome(result!.outcome, config.seats)).toEqual({ ok: true });
      expect(result!.seats.map((seat) => seat.incidents)).toEqual(teams.map(() => 0));
      expect(result!.facts).toHaveLength(teams.length);
      expect(result!.facts!.reduce((sum, fact) => sum + fact!.score, 0)).toBeGreaterThan(0);
    });
  }

  it('sends the card of a sequential bid to its bidder alone', () => {
    const { effects } = run(configOf({ variant: 'sequential', teams: true }, [0, 0, 1, 1]));
    let cards = 0;
    for (const effect of effects) {
      if (effect.t !== 'send' || effect.msg.t !== 'step') continue;
      for (const event of effect.msg.events) {
        if (event.type !== 'card') continue;
        cards++;
        expect(effect.to).toBe(event.seat);
      }
    }
    expect(cards).toBe(13 * 4);
  });

  it('a config whose option teams and seats disagree passes checkConfig and is aborted at start as a game fault', () => {
    for (const config of [
      configOf({ variant: 'sealed', teams: true }, [null, null, null]),
      configOf({ variant: 'sealed', teams: false }, [0, 1, 0, 1]),
    ]) {
      // The engine checks teams for all seats or none; that they agree with a game's option is the game's to say.
      expect(checkConfig(refbidV1, config)).toEqual({ ok: true });
      const { result, aborted, effects } = run(config);
      expect(result).toBeNull();
      expect(aborted).toBe('game-fault');
      expect(effects.some((effect) => effect.t === 'runBot' || effect.t === 'persistStep')).toBe(false);
    }
  });
});
