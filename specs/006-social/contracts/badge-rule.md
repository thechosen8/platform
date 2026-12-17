# Contract: Badge Rule Declaration

Types in `packages/platform/src/badges/types.ts`. The platform declares its rules in `platform-badges.ts`; each game exports `badges: BadgeRule[]` from its rules package (or a sibling `badges.ts`) and the `games-registry` entry lists them. Adding a game badge needs no platform change (FR-026).

```ts
type PlatformEvent =
  | { type: 'match.settled'; id: number; at: string; matchId: string; gameId: string; rated: boolean;
      endReason: string;   // the host's end kind: 'complete', 'cap' or 'all-left' (002, 005)
      seats: { seat: number; userId: string | null; placement: number; humans: number; facts: unknown }[] }
  | { type: 'rating.changed'; id: number; at: string; userId: string; poolKey: string;
      displayBefore: number; displayAfter: number; provisional: boolean }
  | { type: 'friend.accepted'; id: number; at: string; userIds: [string, string] }
  | { type: 'account.upgraded'; id: number; at: string; userId: string }
  | { type: 'account.verified'; id: number; at: string; userId: string };

interface BadgeContext<F = unknown> {
  userId: string;                    // the player being evaluated
  progress: number;                  // this badge's stored progress for the player (0 if none)
  seat?: { placement: number; facts: F; humans: number };   // for match.settled: this player's seat
  stats: { ratedGames: number; topHalf: number; wins: number; streak: number };  // as of this event
}

type BadgeResult = { award?: true; progress?: number } | null;

interface BadgeRule<F = unknown> {
  id: string;                        // 'platform:…' or '<gameId>:…', unique, never reused
  scope: 'platform' | string;        // a game id for game badges
  name: string; description: string; tier: 1 | 2 | 3; hidden: boolean;
  ratedOnly: boolean;                // default true; checked by the evaluator before evaluate()
  ruleVersion: number;               // bump when evaluate() changes meaning
  progressTarget?: number;
  on: PlatformEvent['type'][];
  evaluate(ev: PlatformEvent, ctx: BadgeContext<F>): BadgeResult;
}
```

## Rules for authors

1. `evaluate` is pure: no I/O, no clock, no randomness, no reading of current ratings or other players' data. Everything it needs is in the event, the context, or the game's `facts` stored with the match.
2. Game badges subscribe to `match.settled` and the evaluator calls them only when `ev.gameId === scope`. A game's facts type `F` is the type its `facts` function returns (002).
3. Returning `{ progress }` stores the new value; returning `{ award: true }` awards once. Returning both stores progress and awards.
4. `stats` are the player's values including this event, computed from stored history, so backfill sees the same numbers.
5. Ids are permanent. Retiring a badge sets `retired_at`; it is never deleted.

## Helpers (`helpers.ts`)

| Helper | Meaning |
|---|---|
| `countAtLeast(type, n, where?)` | Progress counter over matching events; awards at `n`. |
| `fact(path, op, value)` | Awards when this player's match facts satisfy the comparison. |
| `ratingReached(poolKey, display)` | Awards on `rating.changed` when `displayAfter >= display` and not provisional. |
| `placementStreak(maxPlace, n)` | Awards after `n` consecutive rated finishes at or above `maxPlace`. |

## Evaluator guarantees

- Events are processed in outbox id order; per event, all subscribed rules run; awards, progress and `processed_events` are written in one transaction.
- Backfill runs the same function over the same events in the same order into shadow tables and must equal the live tables (SC-002).

## Example (Lanternreach, defined in 008)

```ts
const fullHeartring: BadgeRule<LanternreachFacts> = {
  id: 'conquest:full-heartring', scope: 'conquest', name: 'Ringkeeper',
  description: 'Hold every Heartring shard when a Bell rings.',
  tier: 2, hidden: false, ratedOnly: true, ruleVersion: 1, on: ['match.settled'],
  evaluate: (_ev, ctx) => (ctx.seat && ctx.seat.facts.maxHeartringAtBell === HEARTRING_SIZE ? { award: true } : null),
};
```
