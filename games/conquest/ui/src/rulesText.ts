// Rule numbers and rule sentences for the interface, generated from a match's parameters so a
// tuning change needs no text edit. Pass the match state when there is one (its own params);
// screens without a match (title) use DEFAULT_PARAMS.
import {
  BELLS,
  DEFAULT_PARAMS,
  MAX_DRIFT_AND_BRACE,
  REACH_SIZE,
  SEATS,
  SPARK_CAP,
  bellAfterTide,
  bellMultiplier,
  matchTides,
  paramsOf,
  tidesPerBell,
} from '@chosen8/conquest-rules';
import type { MatchState, RuleParams } from '@chosen8/conquest-rules';

export { BELLS, MAX_DRIFT_AND_BRACE, REACH_SIZE, SEATS, SPARK_CAP };

export function rulesOf(state?: MatchState | null): RuleParams {
  return state ? paramsOf(state) : DEFAULT_PARAMS;
}

export const tidesIn = (p: RuleParams): number => matchTides(p);
export const bellAfter = (p: RuleParams, tide: number): number | null => bellAfterTide(p, tide);
export const isLastBell = (bell: number): boolean => bell === BELLS;
export const multiplierOf = (p: RuleParams, bell: number): number => bellMultiplier(p, bell);
/** "×2" for a Bell that does not count once, else "". */
export const multiplierTag = (p: RuleParams, bell: number): string => (bellMultiplier(p, bell) === 1 ? '' : `×${bellMultiplier(p, bell)}`);

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const numberWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);
const ORDINAL_WORDS = ['', '', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "after every second Tide" (or "after every Tide"). */
export function bellRhythm(p: RuleParams): string {
  const per = tidesPerBell(p);
  return per === 1 ? 'after every Tide' : `after every ${ORDINAL_WORDS[per] ?? `${per}th`} Tide`;
}

/** Bells that count more than once, e.g. "Bell 8 counts double". Empty when every Bell counts once. */
export function weightedBells(p: RuleParams): string {
  const parts: string[] = [];
  for (let b = 1; b <= BELLS; b++) {
    const m = bellMultiplier(p, b);
    if (m !== 1) parts.push(`Bell ${b} counts ${m === 2 ? 'double' : m === 3 ? 'triple' : `×${m}`}`);
  }
  return parts.join(', ');
}

export const dimScoresNothing = (p: RuleParams): boolean => p.unlit !== 'off';
export const tollOn = (p: RuleParams): boolean => p.bellTollFrom > 0 && p.bellTollAmount > 0;

/** Sparks a shard keeps after the toll. */
export function afterToll(p: RuleParams, sparks: number): number {
  if (!tollOn(p) || sparks < Math.max(1, p.bellTollFrom)) return sparks;
  return Math.max(0, sparks - p.bellTollAmount);
}

export function incomeRule(p: RuleParams): string {
  const parts = [`${p.baseIncome}`, `1 per ${p.incomeDivisor} shards you hold${p.unlit === 'glow-and-income' ? ' (lit ones only)' : ''}`];
  if (p.reachIncomeBonus) parts.push(`${p.reachIncomeBonus} per complete Reach`);
  if (p.heartringIncomeBonus) parts.push(`${p.heartringIncomeBonus} per Heartring shard`);
  return `Each Tide: ${parts.join(' + ')}.`;
}

/** Sparks an Adrift guild comes back with when it Rekindles: the base income. */
export const rekindleSparks = (p: RuleParams): number => p.baseIncome;

/** Why the income line shows a Tailwind part, with the amount this seat gets. */
export function tailwindReason(amount: number): string {
  return `Your Glow is in the bottom half of the table, so the Tailwind adds ${amount} income.`;
}

export function tailwindRule(p: RuleParams): string | null {
  if (!p.catchUpIncome) return null;
  return `Once a Bell has rung, a guild in the bottom half of the Glow table gets +${p.catchUpIncome} more, the Tailwind.`;
}

export function scoringRule(p: RuleParams): string {
  const who = dimScoresNothing(p) ? 'lit shard (1 spark or more)' : 'shard';
  const reach = dimScoresNothing(p) ? `Reach whose ${numberWord(REACH_SIZE)} shards are all lit` : 'complete Reach';
  let s = `${p.shardGlow} Glow per ${who}, +${p.heartringGlowBonus} per ${dimScoresNothing(p) ? 'lit ' : ''}Heartring shard, +${p.reachGlowBonus} per ${reach}.`;
  if (dimScoresNothing(p)) s += ' Dim shards (0 sparks) score nothing.';
  const w = weightedBells(p);
  if (w) s += ` ${w}.`;
  return s;
}

export function tollRule(p: RuleParams): string | null {
  if (!tollOn(p)) return null;
  const from = p.bellTollFrom > 1 ? ` holding ${p.bellTollFrom} or more` : '';
  return `After a Bell scores, every lit shard you hold${from} gives ${plural(p.bellTollAmount, 'spark')} to the Bell; a shard left at 0 goes Dim.`;
}

export function braceRule(p: RuleParams): string {
  return `Costs ${p.braceCost} income. The shard defends with an extra +1 and half its sparks, but its sparks can't drift this Tide.`;
}
