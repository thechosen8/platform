# Data Model: Engine Core

**Feature**: 002-engine-core | **Date**: 2026-12-17

These are in-memory data shapes defined by the engine. Nothing here is a database table; 004 stores matches, steps, leaves and snapshots using these shapes. All values are plain JSON (constitution I). Field names follow version 1 of the [engine contract](./contracts/engine-contract.md) and the [match state machine](./contracts/match-state-machine.md); where this page and the contracts differ, the contracts win.

## MatchConfig

Stored once per match; server-only until the match ends.

| Field | Type | Rules |
|---|---|---|
| `v` | `1` | Engine protocol version: the generator, its domains, the batch order and what each rules function is given (engine contract, section 9). |
| `gameId` | string | Registered game id. |
| `rulesVersion` | integer ≥ 1 | Frozen published version. |
| `seats` | array of `{ seat: 0..7, team: integer \| null, occupant: { kind: 'human' } \| { kind: 'bot', bot } }` | Length within the game's `seats.min..max`; seat numbers unique and contiguous from 0; `team` null for free-for-all, otherwise every seat has a team. No user ids: the host only needs to know whether a seat is a human or which bot it is (`bot` is a key of the entry's `bots`). |
| `options` | object | The output of the game's `optionsSchema`, stored as parsed. |
| `clock` | `ClockSpec` | One of the game's presets, copied in full. |
| `seed` | 64 lower-case hex chars (256 bits) | Created by the shell from a cryptographic source; secret until the match ends. The public seed is not stored: it is derived when needed as `publicSeedOf(seed)` (spec FR-005a). |
| `standInBot` | string | Copied from the `GameEntry`: the bot that plays for a player on autopilot and takes over a seat that was left. |
| `settings` | `HostSettings` | Host configuration, the same for the whole match. |

`checkConfig(entry, config)` checks a config against its game entry; `startHost` throws on a config that fails it.

## HostSettings

| Field | Type | Default |
|---|---|---|
| `countdownMs` | integer ≥ 0 | 5000; 0 opens the first decision at once. |
| `botBudgetMs` | integer > 0 | 2000; a bot answer later than this is replaced by the default action. |
| `resumeMinMs` | integer ≥ 0 | 15000; after a restart the reopened decision runs at least this long. |
| `botReactMs` | integer ≥ 0 | 1200; delay before a bot's answer counts in an `'any'` window. |
| `forfeitMissed` | integer > 0 | 2. |
| `forfeitOfflineMs` | integer > 0 | 180000. |
| `snapshotEvery` | integer > 0 | 25. |

## ClockSpec

| Field | Type | Rules |
|---|---|---|
| `turnMs` | integer > 0 | Default time per decision. |
| `bankMs` | integer ≥ 0 | Per-seat reserve for the whole match, used after turn time runs out. |
| `incrementMs` | integer ≥ 0 | Added to a seat's bank after each decision it answered itself. |
| `firstTurnMs` | integer > 0, optional | Turn time for a seat's first decision on the clock (while its player has not acted yet), when longer than `turnMs`. Also the no-show window. |
| `matchCapMs` | integer > 0, optional | The match is stopped this long after its first decision opened and ranked by the game's `outcome` on the current state. |

## Decision

| Field | Type | Rules |
|---|---|---|
| `seats` | Seat[] | Non-empty, ascending, no repeats, every seat exists. Public: depends only on what every viewer may know. |
| `resolveWhen` | `'all' \| 'any'` | |
| `revisable` | boolean | Only meaningful with `'all'` and more than one seat. |
| `turnMs` | integer > 0, optional | Time for this decision instead of the clock's turn time. |

## HostState

Opaque to shells: read through `hostSync`, stored only inside snapshots.

| Field | Type | Rules |
|---|---|---|
| `v` | `1` | Format of this object. |
| `config` | MatchConfig | Unchanged after `startHost`. |
| `phase` | `'countdown' \| 'running' \| 'finished' \| 'aborted'` | No waiting phase: the lobby is 004's. See transitions below. |
| `now` | epoch ms | Latest time seen; an input with an earlier `now` is handled as arriving at this time. |
| `startedAt` | epoch ms | When `startHost` ran. |
| `runningSince` | epoch ms \| null | When the first decision opened; the match cap counts from here. |
| `step` | integer ≥ 0 | Steps resolved so far; the open decision is "decision `step`". |
| `state` | game state | Plain JSON. |
| `seats` | array of SeatState | One per seat. |
| `open` | OpenDecision \| null | The open decision with one slot per listed seat; null outside `running` and in snapshots. |
| `replies` | record cmdId → `{ step, reply }` | Replies to commands of the current step and the one before, so a repeated command gets its first reply. |
| `end` | `{ how: 'complete' \| 'cap' \| 'all-left' \| 'aborted', reason, at }` \| null | Set when the match finishes or is aborted. |

## OpenDecision and Slot

| Field | Type | Rules |
|---|---|---|
| `decision` | Decision | As the game returned it. |
| `openedAt` | epoch ms | |
| `slots` | array of Slot | One per seat in `decision.seats`. |

Slot:

| Field | Type | Rules |
|---|---|---|
| `seat` | 0..7 | |
| `actor` | `'player' \| 'bot'` | Who answers for the seat in this decision. A stand-in that took the slot over turns it to `bot`. |
| `timedOut` | boolean | The player's time ran out and the stand-in took the slot. |
| `turnEndsAt` | epoch ms | Free time ends. |
| `dueAt` | epoch ms | Turn time and bank end: `turnEndsAt + bankMs`, fixed when the decision opens. For a bot slot `now + botBudgetMs`; in a window the moment it closes. |
| `answer` | `{ by: 'player' \| 'bot' \| 'default', action \| null, cmdId \| null, at }` \| null | `action` null is a pass. Hidden from every other seat until the step resolves. For a bot's answer held in a window, `at` is when it starts to count. |

## SeatState

The durable part (`SeatLedger`) is written with every step; the rest is not stored.

| Field | Type | Rules |
|---|---|---|
| `seat` | 0..7 | Ledger. |
| `controller` | `'human' \| 'autopilot' \| 'bot'` | Ledger. `bot` is permanent: a seat that started as a bot stays one, and a left seat is never given back. |
| `bankMs` | integer ≥ 0 | Ledger. |
| `missed` | integer ≥ 0 | Ledger. Decisions in a row not answered by the player; `reclaim` sets it to 0. |
| `missedTotal` | integer ≥ 0 | Ledger. All missed decisions in the match. |
| `hasActed` | boolean | Ledger. The player has had a submission of their own accepted (no-show rule). |
| `incidents` | integer ≥ 0 | Ledger. Bot answers that were late or illegal. |
| `connected` | boolean | From `conn` inputs; ignored for seats whose occupant is a bot. |
| `offlineSince` | epoch ms \| null | Set when the connection goes down, cleared when it comes up. |
| `left` | `{ how: 'resigned' \| 'forfeited' \| 'noShow', step, at }` \| null | Set once, never cleared. `step` is the number of steps resolved when the player left. Written at once as a LeaveRecord. |

## StepRecord

What the `persistStep` effect writes. A replay is `MatchConfig` plus all StepRecords in order; the result also needs the LeaveRecords.

| Field | Type | Rules |
|---|---|---|
| `step` | integer ≥ 1 | Unique per match, gap-free. |
| `at` | epoch ms | When the step resolved. |
| `batch` | array of `{ seat, action, by: 'player' \| 'bot' \| 'default' }` | Ascending seat; exactly what `resolve` was given. One entry or none for an `'any'` window; a passing seat is missing. |
| `seats` | array of SeatLedger | Every seat's ledger after this step. |

## LeaveRecord

What the `persistLeave` effect writes, at once, because leaves decide placements.

| Field | Type | Rules |
|---|---|---|
| `seat` | 0..7 | At most one record per seat; applying it twice changes nothing. |
| `how` | `'resigned' \| 'forfeited' \| 'noShow'` | |
| `step` | integer ≥ 0 | Steps resolved when the player left. Players who left in the same step share a place. |
| `at` | epoch ms | |

## Snapshot

`{ step, host: HostState }` at step 0 and every `snapshotEvery` steps (25 by default), with `host.open` null: a snapshot holds no open decision and no unresolved submission. `resumeHost` takes the newest snapshot, the step records after it and every leave record of the match; the result must equal continuous play (property kit).

## Outcome

What the game's `outcome(state)` returns, for any state.

| Field | Type | Rules |
|---|---|---|
| `placements` | array of `{ seat, place }` | One per seat; `place` 1-based; a seat's place is 1 plus the number of seats placed strictly better (1, 2, 2, 4); teammates share a place. Checked by `checkOutcome`. |
| `reason` | string | The game's own short code (for example `complete`, `deck-empty`). How the host ended the match is not here. |

## MatchResult

What the `finish` effect carries. It may arrive more than once (after a restart) and is the same each time apart from `at`.

| Field | Type | Rules |
|---|---|---|
| `end` | `'complete' \| 'cap' \| 'all-left'` | How the host ended the match: `decision` returned null, the match cap was reached, or no human seat was left after some human had acted (spec FR-025). |
| `at` | epoch ms | |
| `step` | integer | Steps resolved. |
| `outcome` | Outcome | The final placements: the game's order, with seats on sides whose players all left moved below the others by leave step (host contract, section 9). `reason` is the game's. |
| `facts` | array by seat \| null | From `facts(state, outcome)` with the final placements; null when the game has no `facts`. |
| `seats` | array of SeatLedger with `left` | Who controlled each seat at the end, and its leave. |
| `seed` | 64 hex chars | The match seed, public from now on. |

A match that ends without a result emits `abort` with a reason instead: `never-started` (every human seat left and no human ever acted, spec FR-025a), `game-fault` (a rules function failed), or the reason given with `cancel`.

## SimulationRun (tools/sim output)

| Field | Type | Rules |
|---|---|---|
| `gameId`, `rulesVersion`, `options`, `seatCount` | | |
| `matches` | integer | |
| `seed` | string | Run seed; match `i` uses `deriveSeed(runSeed, 100, i)` (engine contract, section 5). |
| `runtime` | `'bun' \| 'node'` + version | |
| `hashes` | array of `{ match, sha256 }` | Written to a file for cross-runtime comparison. |
| `stats` | object | Finish rate, places per seat, mean/max steps, rejected bot actions, autopilot uses. |
| `failures` | array of `{ match, property, seed, step, reproduce }` | `reproduce` is a one-line command. |

## Phase transitions

```text
startHost                      --> countdown
countdown --countdown ends (at once when countdownMs is 0)--> running
running   --a step resolves and decision() returns null--> finished (complete)
running   --match cap reached--> finished (cap)
countdown|running --last human seat left, some human had acted--> finished (all-left, placed by leave step)
countdown|running --last human seat left, no human ever acted--> aborted (never-started)
countdown|running --cancel--> aborted (the given reason)
countdown|running --a rules function fails--> aborted (game-fault)
finished|aborted  --any input--> unchanged (commands answered NOT_RUNNING)
```

## Seat controller transitions

```text
human     --time runs out on an 'all' decision, player has acted before--> autopilot
human     --time runs out on the seat's first decision (never acted)--> bot (left: noShow)
autopilot --reclaim while connected--> human (from the next decision that opens)
autopilot --a step resolves while offline and missed >= forfeitMissed--> bot (left: forfeited)
human|autopilot --offline for forfeitOfflineMs without a break--> bot (left: forfeited)
human|autopilot --resign--> bot (left: resigned)
bot       --anything--> bot (a seat that started as a bot stays one; a left seat is never given back)
```
