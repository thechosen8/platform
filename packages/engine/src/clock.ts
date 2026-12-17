// Clock arithmetic of the match host (host contract, sections 6, 7, 9 and 11; research R10).
// Every time is an integer number of milliseconds since the Unix epoch, and every deadline is absolute
// and fixed when its decision opens: nothing is recomputed while time passes.

import type { ClockSpec, Decision } from './contract.ts';

/**
 * The turn time of a player's slot: the decision's own time if the game set one, otherwise the
 * clock's first-turn time while the seat's player has not acted yet, otherwise the clock's turn time.
 * After a restart the reopened decision runs at least `atLeastMs` (`resumeMinMs`).
 */
export function turnTime(clock: ClockSpec, decision: Decision, hasActed: boolean, atLeastMs = 0): number {
  const turn = decision.turnMs ?? (hasActed ? clock.turnMs : clock.firstTurnMs ?? clock.turnMs);
  return Math.max(turn, atLeastMs);
}

/** A player's slot in an 'all' decision: free time ends after the turn time, the bank ends after that. */
export function playerSlotTimes(now: number, turnMs: number, bankMs: number): { turnEndsAt: number; dueAt: number } {
  const turnEndsAt = now + turnMs;
  return { turnEndsAt, dueAt: turnEndsAt + bankMs };
}

/** A bot's slot in an 'all' decision: one deadline, the budget. */
export function botSlotTimes(now: number, botBudgetMs: number): { turnEndsAt: number; dueAt: number } {
  return { turnEndsAt: now + botBudgetMs, dueAt: now + botBudgetMs };
}

/** How long an 'any' window stays open. Nobody's first-turn time or bank applies to a window. */
export function windowTime(clock: ClockSpec, decision: Decision, atLeastMs = 0): number {
  return Math.max(decision.turnMs ?? clock.turnMs, atLeastMs);
}

/** Every slot of an 'any' window: the moment the window closes. */
export function windowSlotTimes(now: number, windowMs: number): { turnEndsAt: number; dueAt: number } {
  return { turnEndsAt: now + windowMs, dueAt: now + windowMs };
}

/**
 * The bank of a seat that answered an 'all' decision itself: it pays the time its last submission
 * took beyond the turn time, then gains the increment.
 */
export function bankAfterAnswer(bankMs: number, answeredAt: number, turnEndsAt: number, incrementMs: number): number {
  return Math.max(0, bankMs - Math.max(0, answeredAt - turnEndsAt)) + incrementMs;
}

/** When a bot's answer starts to count in a window: after the reaction delay, at most half the window. */
export function botCountsAt(openedAt: number, windowMs: number, botReactMs: number): number {
  return openedAt + Math.min(botReactMs, Math.floor(windowMs / 2));
}

/** When the match is stopped and ranked, or null without a cap or before the first decision opened. */
export function capAt(clock: ClockSpec, runningSince: number | null): number | null {
  return clock.matchCapMs === undefined || runningSince === null ? null : runningSince + clock.matchCapMs;
}

/** The earliest of the given moments, skipping those that do not apply. */
export function earliest(moments: readonly (number | null)[]): number | null {
  let first: number | null = null;
  for (const moment of moments) if (moment !== null && (first === null || moment < first)) first = moment;
  return first;
}
