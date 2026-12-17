# Contract: Rate Limits

One table of buckets in `packages/platform/src/limits/buckets.ts`, applied by `apps/server/src/middleware/rate-limit.ts` (HTTP) and `apps/server/src/ws/guard.ts` (WebSocket commands). Values are the launch values from the architecture draft; changing one is a one-line change reviewed like code.

| Bucket | Subject | Capacity | Refill | Fail policy if Redis is down |
|---|---|---|---|---|
| `signin` | account and network hash (both checked) | 5 | 5 per minute | closed |
| `guest.create` | network hash | 3 | 3 per hour | closed |
| `ws.cmd` | connection (in process) | 20 | 20 per second | not applicable (in process) |
| `chat.short` | user | 1 | 1 per 1.5 s | open, in-process fallback bucket |
| `chat.long` | user | 5 | 5 per 10 s | open, in-process fallback bucket |
| `report` | user | 10 | 10 per day | closed |
| `queue.join` | user | 10 | 10 per minute | open |
| `dm.open` | user | 20 | 20 per hour (starting value set by this plan) | open |
| `friend.request` | user | 20 | 20 per hour (starting value set by this plan) | open |
| `human-check` | network hash | 10 | 10 per hour (starting value set by this plan) | closed |

Activity beyond human limits (rated matches per 24 h, unbroken hours) is a moderation signal (research R10), not a bucket: a limit would only tell a program where the line is.

DMs to non-friends are off by default (006, FR-017); this is a setting, not a bucket.

## Refusal shape

HTTP: status `429`, header `Retry-After` in seconds, body `{ "error": "RATE_LIMITED", "bucket": "<name>", "retryAfterMs": <int> }`.

WebSocket: `err { re: <cmd id>, code: "RATE_LIMITED", d: { bucket, retryAfterMs } }`. A connection that exceeds `ws.cmd` 5 times within a minute is closed with code 4008 and may reconnect after `retryAfterMs`.

## Normal-play guarantee (FR-018)

A recorded human session (a full Lanternreach match: up to 16 Tides of planning with order edits, chat at the fastest allowed pace, a reconnect) replayed at real speed must produce zero refusals. The recording lives in `tools/sim/load/fixtures/normal-session.json` and runs in CI.
