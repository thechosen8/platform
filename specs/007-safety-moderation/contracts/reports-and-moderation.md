# Contract: Reports and Moderation Interface

HTTP routes on `apps/server` with Zod-validated bodies; the typed client comes from the server's Hono types. All moderation routes require a `moderator` or `admin` role, checked on every request.

## Player routes

| Method and path | Body | Result |
|---|---|---|
| `POST /api/reports` | `{ contextKind: 'message' \| 'profile' \| 'match', contextId: string, reason, note? }` | `201 { id }`; `409 REPORT_DUPLICATE`; `422 REPORT_SELF` / `REPORT_BOT`; `429 RATE_LIMITED` |
| `GET /api/me/sanctions` | | `{ active: [{ action, scope, reasonCategory, expiresAt }] }` |
| `GET /legal/privacy`, `GET /legal/terms` | | SSR pages, current version; `?v=N` for older versions |
| `POST /api/me/policies/accept` | `{ kind: 'terms' \| 'privacy', version }` | `204` |

## Moderator routes

| Method and path | Body | Result |
|---|---|---|
| `GET /api/mod/queue?kind=&before=` | | open reports and flags grouped by target, oldest first; excludes items about the caller |
| `GET /api/mod/targets/:userId` | | profile, earlier reports, actions, active sanctions, pair stats |
| `POST /api/mod/reports/:id/assign` | | `in_review`, `assigned_to = caller`; refused if the report is about the caller |
| `POST /api/mod/actions` | `{ targetId, action, scope?, reason, reportId?, flagId?, durationMs? }` | `201 { id }`; effects applied after commit; `403 MOD_SELF` if target is the caller |
| `POST /api/mod/actions/:id/reverse` | `{ reason }` | `201 { id }` (a new `reverse` row) |
| `GET /api/mod/log?target=&moderator=&before=` | | append-only log, newest first |
| `PUT /api/admin/roles/:userId` | `{ role: 'moderator' \| 'admin' \| null, reason }` | admin only; logged |
| `PUT /api/admin/word-list` | `{ add?: [...], remove?: [...] }` | admin only; logged; broadcast to filters |
| `PUT /api/admin/settings/chat.lobby.public` | `{ value: boolean }` | admin only; refused while the launch checks in quickstart step 5 are not recorded as passed |

## Effects of actions

| Action | Effect, read through `sanctions.ts` |
|---|---|
| `warn` | notification only |
| `mute` | chat send refused with `CHAT_MUTED` until expiry (all chat kinds) |
| `chat_ban` | as mute, no default expiry; quick phrases also refused |
| `rating_freeze` | settlement keeps the player's rating unchanged (005, `rating_events.frozen = true`) |
| `ban` | sessions revoked, sockets closed with `sys.revoked`, sign-in refused, queue entry removed; a running match seat goes to a bot (004) |
| `hide_message` | `messages.hidden_by` set; `chat.hidden` broadcast (006) |
| `reset_name` / `reset_avatar` | handle replaced by a generated one / avatar seed regenerated (003) |
| `void_results` | the account is added to the exclusion list of the affected pools; 005 recomputes those pools from the first affected match with the account's seats treated as bots; the account's own badges from those matches are removed; reversal recomputes without the exclusion |
| `require_human_check` | sets `needs_check`; the next rated queue join needs a passed human check |

## Automated play (spec US7)

### Interaction summary sent with rated actions

The official client adds `ix` to every `act` (match socket, 004) in a rated match. Schema in `packages/protocol/src/match/act.ts` (Zod), all fields optional integers, counted since the start of planning for that step:

```ts
ix?: {
  pointerDowns: number; keyDowns: number; focusChanges: number;   // counts only; no positions, no key identities
  msToFirstInput: number; msToSubmit: number; edits: number;     // timings in ms, number of order edits
  v: 1;                                                          // summary format version
}
```

The server never rejects an `act` because `ix` is missing or odd (that would only teach a program what to send); it stores the summary in `decision_evidence` with a plausibility flag. Spectators, unrated and private matches send and store nothing.

### Game hook for the agreement signal

Optional member of the game's `GameEntry`, not of its `GameDefinition`: it runs a bot, and only the entry may join rules and bots (002 engine contract, sections 7 and 13). It is an additive change to the engine contract, used only by the worker after settlement:

```ts
decisionAgreement?(view: G['view'], seat: Seat, action: G['action'], rng: Rng): { agreement: number; size: number };
// agreement in 0..1: how far `action` equals the game's strong reference bot's choice from `view`
// size: the decision's size, for the timing signal
// pure; rng derived by the platform from (matchId, step, seat); never called while the match runs
```

### Human check

| Method and path | Body | Result |
|---|---|---|
| `GET /api/human-check/challenge?purpose=signup\|rated_queue` | | challenge payload from the adapter |
| `POST /api/human-check/solve` | `{ purpose, solution }` | `204` and a `human_checks` row; `422 CHECK_FAILED` |

Queue join error (005 queue contract): `QUEUE_HUMAN_CHECK` with `d.challengeUrl` when `needs_check` is set.

### Moderator view

`GET /api/mod/targets/:userId` adds `automation: { profile, flags, recentDecisions: [{ matchId, step, ix, ixPlausible, receivedMs, size, agreement }] }` with links to the replays; `strength` is shown as weak (one signal) or strong (two or more).

## Notifications sent (through 006)

`moderation.notice` to the target for warn, mute, chat_ban, rating_freeze, ban (with reason category and `expiresAt`); `report.received` and `report.closed` to the reporter (no outcome details).
