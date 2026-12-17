// Carrying out the host's `runBot` effect (specs/004-live-play/tasks.md T018; research R19; 002 host
// contract, section 7). Bots run in the server process, on a later turn of the event loop and never
// inside the room's effect loop. A bot gets only what the effect carries: the seat's view, the seat,
// a random source made from the effect's seed and the budget. Its answer goes back to the host as
// `botAction` with the time the bot finished, so a bot that runs past its budget is judged late by
// the host (the seat gets the default action), not by this code. A bot that throws answers nothing;
// the host's deadline for the slot then gives the seat the default action.

import { createRng } from '@chosen8/engine';
import type { GameTypes, HostEffect } from '@chosen8/engine';
import type { AnyGameEntry } from '@chosen8/games-registry';

export type RunBotEffect = Extract<HostEffect<GameTypes>, { t: 'runBot' }>;

/** A bot's answer: its action (`null`: a pass) and the server time at which it was given. */
export interface BotAnswer {
  action: unknown;
  at: number;
}

export interface BotRunner {
  /** The server's clock, read when the bot has finished. */
  now(): number;
  /** Runs a task on a later turn of the event loop. */
  defer(task: () => void): void;
  /** One JSON log line. */
  log(line: string): void;
}

/**
 * Runs the bot an effect names, on a later turn, and resolves with its answer, or with null when the
 * entry has no such bot or the bot threw. Never rejects. Nothing of the view, the action or the
 * error's text is logged: a bot's error can quote the view it was given.
 */
export function carryOutBot(entry: AnyGameEntry, effect: RunBotEffect, runner: BotRunner, matchId: string): Promise<BotAnswer | null> {
  return new Promise((resolve) => {
    runner.defer(() => {
      const bot = Object.hasOwn(entry.bots, effect.bot) ? entry.bots[effect.bot] : undefined;
      if (bot === undefined) {
        runner.log(JSON.stringify({ level: 'error', msg: 'bot_unknown', matchId, seat: effect.seat, step: effect.step }));
        resolve(null);
        return;
      }
      try {
        // A copy, so that a bot that writes to its view cannot change a message the room still holds.
        const view: unknown = structuredClone(effect.view);
        const action = bot.decide(view, effect.seat, createRng(effect.rngSeed), effect.budgetMs);
        resolve({ action: action ?? null, at: runner.now() });
      } catch {
        runner.log(JSON.stringify({ level: 'warn', msg: 'bot_failed', matchId, seat: effect.seat, step: effect.step }));
        resolve(null);
      }
    });
  });
}
