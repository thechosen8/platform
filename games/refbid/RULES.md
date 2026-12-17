# Refbid: rules

Refbid is the platform's reference game: a small bidding game for 2 to 8 seats that exists to exercise the engine contract (simultaneous and one-at-a-time decisions, hidden information, ties, teams, bots). It is an internal game and is not marketed.

This file is the source of truth for the rule numbers. Each numbered rule has a focused test in `rules/test/rules.test.ts` named after it. The rules below are **version 1 (draft)**: they are frozen when the version is published (engine contract, section 9).

## Words

| Word | Meaning |
|---|---|
| Bid card | A card a seat bids with. Every seat starts with thirteen, valued 1 to 13. |
| Hand | The bid cards a seat has not bid yet. |
| Prize card | A card seats bid for. There are thirteen, valued 1 to 13. |
| Prize deck | The prize cards not yet turned up, face down, in an order nobody knows. |
| Round | One prize card turned up, one bid from every seat, one reveal. |
| Side | A team, or a seat alone when the match has no teams. |

## Options

| Option | Values | Meaning |
|---|---|---|
| `variant` | `'sealed'`, `'sequential'` | How the bids of a round are collected (rules 9 to 11). |
| `teams` | `true`, `false` | Whether seats play in teams (rule 14). |

## Setup

**R1. Table.** A match has 2 to 8 seats. With the option `teams` on, every seat belongs to a team; with it off, no seat does. A table that disagrees with the option is refused when the match is set up.

**R2. Hands.** Every seat starts with thirteen bid cards, valued 1 to 13. A bid card is bid once and is then out of the match.

**R3. Prize deck.** The thirteen prize cards are shuffled into a face-down deck. Nobody knows its order. All scores start at 0.

## A round

**R4. A round.** The top card of the prize deck is turned face up for everyone to see; it is the round's prize. Then every seat bids exactly one card from its hand, face down. A seat may bid only a card it still holds.

**R5. No bid.** A seat that gives no bid in a round bids the lowest card in its hand.

**R6. Reveal.** When every seat has bid, all bids of the round are turned face up at the same moment. The bid cards leave the match; which cards a seat has bid is public from then on.

**R7. Winning the prize.** The highest bid that no other seat matched wins: that seat adds the prize's value to its score. A bid is matched when at least one other seat bid the same value in this round. Matched bids are out of the running, however high.

**R8. Nobody wins.** If every bid of the round is matched, nobody scores. The prize leaves the match and is not carried over.

## Variants

**R9. Sealed.** All seats bid at the same time. A seat may change its bid until the last seat has bid. Nothing of a bid is shown to anyone else before the reveal.

**R10. Sequential.** Seats bid one at a time, starting with the round's first bidder and going up in seat order, wrapping from the highest seat to seat 0. A bid is final once placed. It lies face down: the other seats see that the seat has bid, not which card. The reveal follows the bid of the round's last seat.

**R11. First bidder.** In the sequential variant, the first bidder of round 1 is drawn at random and is known to everyone from the start. In each later round the first bidder is the next seat up, wrapping from the highest seat to seat 0. The sealed variant has no first bidder.

## The end

**R12. End.** The match ends after the thirteenth round, when the prize deck and every hand are empty.

**R13. Ranking.** Seats are ranked by score, highest first. Seats with equal scores share a place, and the places after them are skipped: 1, 2, 2, 4. There is no tie-break.

**R14. Teams.** With teams, a side's score is the sum of its seats' scores. Sides are ranked as in R13 and teammates share their side's place; the places after a side are skipped by its number of seats, so two teams of four finish 1, 1, 1, 1, 5, 5, 5, 5. Teammates bid on their own: they do not see each other's hands or face-down bids, and equal bids of two teammates match each other under R7.

**R15. Stopped early.** A match stopped before its end is ranked by the scores at that moment, under R13 and R14.

## Who sees what

**R16. Hidden and public.**

- A seat sees its own hand and, in the sequential variant, its own face-down bid of the current round.
- Of every other seat it sees the number of cards in hand and, in the sequential variant, whether that seat has bid in the current round.
- A spectator sees what a seat sees of the others, and no hand and no face-down bid at all.
- Everyone sees the options, the teams, the scores, the current prize, the number of cards left in the prize deck, the first and the next bidder, and every finished round: its prize, every seat's revealed bid and the winner.
- Nobody sees the order of the prize deck below the current prize while the match runs.

Since revealed bids are public (R6), a seat's remaining hand can be worked out from the finished rounds. What stays hidden is the choice a seat has made in the round being played, and the prizes to come.

## Under the engine contract

How these rules sit on the contract (`specs/002-engine-core/contracts/engine-contract.md`). This table describes the code; it adds no rule.

| | Sealed | Sequential |
|---|---|---|
| Decision | Every seat, resolved when all have answered, revisable | The next bidder alone, not revisable |
| Step | One per round | One per bid; the step of the round's last bidder reveals and scores |
| Steps in a match | 13 | 13 × seats |
| Events | `reveal` to all, then `prize` to all while prizes are left | `bid` to all and `card` to the bidder; with the round's last bid also `reveal` and `prize` to all |

- **Action:** `{ bid: n }`, a whole number from 1 to 13.
- **Randomness:** the prize deck is shuffled with the secret setup source; the first bidder is drawn with the public one. No step draws anything.
- **Refusal codes of `validate`:** `BAD_ACTION` (not `{ bid: whole number }`), `NO_SUCH_CARD` (not a value from 1 to 13), `CARD_PLAYED` (a card the seat has already bid), `NOT_YOUR_TURN` (sequential: another seat bids now), `MATCH_OVER`, `NOT_SEATED` (the view shows no hand).
- **Default action:** the lowest card in hand, which is also what R5 plays for a seat missing from a batch.
- **Outcome reason:** `complete` after the thirteenth round, `unfinished` before it.
