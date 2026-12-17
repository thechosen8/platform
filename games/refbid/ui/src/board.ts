// What the refbid board says, worked out from one viewer's view and nothing else (RULES.md R16): a
// client holds only what `view()` gave it. These helpers are plain functions, so they are tested
// without a browser; Board.svelte draws what they return.
import { CARDS, refbid } from '@chosen8/refbid-rules';
import type { RefbidRefusal, RefbidView, RoundResult } from '@chosen8/refbid-rules';

/** The view, if the value the shell passed through has the shape of one; null otherwise. */
export function asView(value: unknown): RefbidView | null {
  if (typeof value !== 'object' || value === null) return null;
  const view = value as Partial<RefbidView>;
  const lists = [view.teams, view.scores, view.handSizes, view.hasBid, view.rounds];
  if (!lists.every(Array.isArray) || typeof view.options !== 'object' || view.options === null) return null;
  if (view.hand !== null && !Array.isArray(view.hand)) return null;
  return value as RefbidView;
}

/** The card of a submission `{ bid }` as the server holds it for this seat, or null. */
export function bidOfMine(mine: unknown): number | null {
  if (typeof mine !== 'object' || mine === null) return null;
  const bid = (mine as { bid?: unknown }).bid;
  return typeof bid === 'number' && Number.isInteger(bid) ? bid : null;
}

const REFUSALS: Readonly<Record<RefbidRefusal, string>> = {
  NOT_SEATED: 'You hold no seat in this match.',
  MATCH_OVER: 'The match is over.',
  NOT_YOUR_TURN: 'It is not your turn to bid.',
  BAD_ACTION: 'That is not a bid.',
  NO_SUCH_CARD: `Bid cards run from 1 to ${CARDS}.`,
  CARD_PLAYED: 'You have already bid that card.',
};

/** The reader's text for one of the game's refusal codes; a general sentence for a code not known here. */
export function refusalText(code: string): string {
  return (REFUSALS as Record<string, string | undefined>)[code] ?? 'That bid is not allowed.';
}

/**
 * Whether the seat may bid this card now, judged by the game's own `validate` on the seat's own view:
 * the same rule the server applies, so the answer is there before the bid is sent.
 */
export function previewBid(view: RefbidView, seat: number, bid: number): { ok: true } | { ok: false; text: string } {
  const verdict = refbid.validate(view, seat, { bid });
  return verdict.ok ? { ok: true } : { ok: false, text: refusalText(verdict.code) };
}

/** What a seat is doing in the round being played. */
export type RoundStatus = 'bid' | 'bidding' | 'choosing' | 'waiting' | 'over';

/**
 * Sealed: who has submitted is the host's to tell (`locked`). Sequential: the view says who has bid
 * and whose turn it is. Never which card.
 */
export function roundStatus(view: RefbidView, seat: number, locked: readonly number[]): RoundStatus {
  if (view.over) return 'over';
  if (view.options.variant === 'sealed') return locked.includes(seat) ? 'bid' : 'choosing';
  if (view.hasBid[seat] === true) return 'bid';
  return view.nextBidder === seat ? 'bidding' : 'waiting';
}

export const ROUND_STATUS_TEXT: Readonly<Record<RoundStatus, string>> = {
  bid: 'Bid placed, face down',
  bidding: 'Bidding now',
  choosing: 'Choosing',
  waiting: 'Waiting for its turn',
  over: 'Done',
};

/** Whether another seat bid the same value in a finished round (R7): such bids are out of the running. */
export function matched(round: RoundResult, seat: number): boolean {
  return round.bids.some((bid, other) => other !== seat && bid === round.bids[seat]);
}

/** A side's score is the sum of its seats' scores (R14). Null without teams. */
export function sideScores(view: RefbidView): { team: number; score: number; seats: number[] }[] | null {
  if (!view.options.teams) return null;
  const sides = new Map<number, { team: number; score: number; seats: number[] }>();
  view.teams.forEach((team, seat) => {
    if (team === null) return;
    const side = sides.get(team) ?? { team, score: 0, seats: [] };
    side.score += view.scores[seat] ?? 0;
    side.seats.push(seat);
    sides.set(team, side);
  });
  return [...sides.values()].sort((a, b) => a.team - b.team);
}

/** A finished round in a sentence or two, for the summary and for a screen reader. */
export function describeRound(round: RoundResult, number: number, nameOf: (seat: number) => string): string {
  const bids = round.bids.map((bid, seat) => `${nameOf(seat)} bid ${bid}`).join(', ');
  const result = round.winner === null
    ? 'Every bid was matched by another, so nobody wins the prize.'
    : `${nameOf(round.winner)} wins ${round.prize} with the highest bid that nobody matched.`;
  return `Round ${number}, prize ${round.prize}: ${bids}. ${result}`;
}
