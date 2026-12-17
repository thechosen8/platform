# Contract: Settlement Transaction

`settleMatch(matchId: string, result: MatchResult, now: Date): Promise<SettleResult>` in `packages/platform/src/settlement/settle.ts`. Called by the match room when the host emits `finish` (002/004), by the boot recovery when `resumeHost` emits `finish` again for a match whose `status` is still `running`, and by tests. `$end` below is the host's end kind from that `finish` (`complete`, `cap` or `all-left`). Safe to call any number of times concurrently.

```ts
type SettleResult =
  | { kind: 'settled'; ratingDeltas: { userId: string; displayBefore: number; displayAfter: number }[] }
  | { kind: 'already-settled' };   // the guard found no running match; the caller reads the stored result
```

## Steps (one database transaction, isolation READ COMMITTED)

1. **Guard.** `UPDATE matches SET status='finished', ended_at=$now, end_reason=$end, settled_at=$now WHERE id=$matchId AND status='running' RETURNING rated, pool_id, game_id, rules_version`. No row → `ROLLBACK`, return `already-settled`.
2. **Placements.** Validate `outcome.placements`: one entry per seat, places 1-based, ties share a place, the next place after a tie skips (1, 2, 2, 4). Seats with `left_at_step` set must be below every seat still playing at that step. When `end_reason = 'all-left'` (the 002 host's end kind: no human controlled any seat, and the host ended the match at once), the human placements must follow leave order: a larger `left_at_step` places higher, equal steps share a place; seats that were bots from the start are above every leaver, in the game's order (002 host contract, section 9); `rated` is unchanged. On violation: `ROLLBACK` and raise (a bug; the match stays `running` and is retried after the fix). Write `match_seats.placement`, `controller_final`, `facts`.
3. **Rated set.** If `rated`: take seats with a verified human `user_id` and `rated = true`; drop bots; close up places, keeping ties (example: places 1, 2, 2, 4, 5 with a bot at 2 → humans 1, 2, 3, 4 with the remaining tie preserved). If fewer than 3 remain (cannot happen when FR-011 held at start, because leavers stay rated), skip ratings and log.
4. **Lock.** `SELECT … FROM ratings WHERE pool_id=$pool AND user_id = ANY($ids) ORDER BY user_id FOR UPDATE`; insert missing rows with model defaults first (`INSERT … ON CONFLICT DO NOTHING`, then the select).
5. **Rate.** Build teams of one player in ascending seat order with their closed-up ranks; call the model under the pool's `algo_version`. Frozen players (`ratings.frozen`) take part in the calculation but their new values are discarded.
6. **Write ratings.** For each rated player: update `mu`, `sigma`, `ordinal`, `display`, `provisional`, `games + 1`, `last_played_at`; insert `rating_events` with before/after values `ON CONFLICT (match_id, user_id, algo_version, run_id) DO NOTHING`.
7. **Stats.** Update `user_game_stats` for every human seat (rated and casual).
8. **Outbox.** `INSERT INTO outbox (topic, key, payload) VALUES ('match.settled', $matchId, $payload) ON CONFLICT (topic, key) DO NOTHING`.
9. **Commit.** Only after commit may the room broadcast `match.end { outcome, ratingDeltas }`.

## Guarantees

| Situation | Result |
|---|---|
| Called twice in parallel | One transaction passes the guard; the other blocks on the row lock, then finds `status='finished'` and returns `already-settled`. |
| Crash before commit | Nothing is stored; the match is still `running`; boot recovery calls `settleMatch` again. |
| Crash after commit, before broadcast | Stored once; reconnecting clients get `match.sync` with the stored result. |
| Downstream consumer fails | It retries from the outbox; `processed_events (consumer, event_id)` written in the consumer's transaction makes each effect happen once. |

## Tests that bind this contract

- Parallel double call: exactly one `rating_events` row per rated player.
- Kill the server process immediately after COMMIT (fault-injection hook in test builds), restart: still one row per player, outbox row processed once per consumer.
- Kill before COMMIT: match `running` after restart, settled exactly once by recovery.
- Placement invariant violation raises and stores nothing.
- All humans leave a rated match: settled once with `end_reason = 'all-left'`, humans ranked by leave order, `rated` still true, one rating event per human.
- Bots and ties: closed-up ranks equal the expected arrays for a table of cases.
