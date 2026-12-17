# Contract: Queue Messages on the Home Socket

Envelope, ids, `ack`/`err` and reconnect rules come from the home socket protocol (004 / `packages/protocol`). These messages are added; schemas live in `packages/protocol/src/home/queue.ts` (Zod).

## Client to server

| `t` | `d` | Result |
|---|---|---|
| `queue.join` | `{ pool: string, queue: 'ranked' \| 'casual' }` | `ack` then `queue.status`; or `err` with a code below |
| `queue.leave` | `{}` | `ack`; the entry is removed (no error if absent) |

## Server to client

| `t` | `d` |
|---|---|
| `queue.status` | `{ pool, queue, waitedMs, humansRequired, ratingRange: [lo, hi] \| null, queuedInPool: number }`, sent on join and every 5 s while waiting |
| `queue.matched` | `{ matchId, rated: boolean, humans: number, bots: number }`; the entry is removed; the client opens the match socket (004) |
| `queue.removed` | `{ reason: 'left' \| 'timeout' \| 'not-enough-players' }` |

## Error codes

| Code | When |
|---|---|
| `QUEUE_NOT_VERIFIED` | ranked join by a guest or unverified account |
| `QUEUE_ALREADY` | already in a queue (any tab) |
| `QUEUE_IN_MATCH` | a running match exists for this user |
| `QUEUE_HUMAN_CHECK` | ranked join while 007 requires a human check (`d.challengeUrl`) |
| `QUEUE_UNKNOWN_POOL` | pool does not exist or has no queue of that kind |
| `RATE_LIMITED` | 007 limit (10 joins per minute at launch) |

`humansRequired` and `ratingRange` come from the same pure schedule the matchmaker uses, so the text the player sees matches what the matchmaker does.
