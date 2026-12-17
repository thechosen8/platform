# Contract: Match State Machine (`reduceHost`)

**Feature**: 002-engine-core | **Date**: 2026-12-17

**Status: draft v0, reviewed.** Types below are from the architecture draft, followed by the behaviour the spec requires and review notes. **The project lead writes the final state machine at implementation time**; this is the starting point, not a commitment.

Lives in `packages/engine/src/match-core.ts`. Pure: no I/O, no clock reads, no randomness except through the engine's `rngFor`. The live server's `MatchRoom` (004) and the simulator (`tools/sim`) are thin shells that feed it inputs and carry out its effects.

## Draft v0 (from the architecture draft)

```ts
type Phase = 'waiting' | 'countdown' | 'running' | 'finished' | 'aborted';
type Controller = 'human' | 'autopilot' | 'bot' | 'gone';
type HostInput = { t: 'submit'; seat: Seat; step: number; action: unknown; cmdId: string }
  | { t: 'tick'; now: number } | { t: 'conn'; seat: Seat; up: boolean; now: number }
  | { t: 'resign'; seat: Seat } | { t: 'reclaim'; seat: Seat };
type HostEffect = { t: 'persistStep'; step: number; batch: unknown } | { t: 'snapshot' }
  | { t: 'broadcast' } | { t: 'schedule'; at: number } | { t: 'runBot'; seat: Seat }
  | { t: 'finish'; outcome: Outcome } | { t: 'abort'; reason: string };
reduceHost(h: HostState, i: HostInput, def: GameDefinition): { h: HostState; effects: HostEffect[] };
```

## Inputs

| Input | Meaning | Proposed change |
|---|---|---|
| `start` | 004's lobby hands over the final seat list (seat, team, player or bot id), options, clock preset, seed and `now`. Phase becomes `countdown`. | **Add** (note 1). |
| `submit` | A seat's action for `step`, with the client's command id. | Add `now` so revisions and arrival order are timed. |
| `tick` | Time has reached a scheduled wake-up. | None. |
| `conn` | A seat's connection went down or came up. | None. |
| `resign` | The player gives up the seat. | Add `now`. |
| `reclaim` | A connected player takes back an autopilot seat. | Add `now`. |
| `botAction` | The shell returns a bot's chosen action and the time it took. | **Add** (note 2). |

## Effects

Effects are returned in order and the shell MUST carry them out in that order, awaiting each `persistStep` before any later `broadcast` (spec FR-014).

| Effect | Shell's job | Proposed change |
|---|---|---|
| `persistStep { step, batch }` | Write the resolved step durably. | Add `resolvedAt`. |
| `snapshot` | Write the full host state at the current step (at start and every 25 steps). | Add `step`. |
| `broadcast` | Send every connected viewer their own `view` and the events addressed to them. | Add `kind: 'step' \| 'locked' \| 'seat'` so the shell knows which message to send. |
| `schedule { at }` | Arrange a `tick` at absolute time `at` (replaces any earlier schedule). | None. |
| `runBot { seat }` | Run the seat's bot (or autopilot) on the seat's view and return `botAction`. | Add `bot` id and `budgetMs`. |
| `finish { outcome }` | Hand the outcome to settlement (005) and close the room. | None. |
| `abort { reason }` | End without result. | Kept only for spec FR-025a: the match never started properly (cancelled before its first step, or every human seat was a no-show). |
| `reply { cmdId, ok \| code }` | Acknowledge or reject a command. | **Add** (note 3). |

## Host state (summary; full fields in [data-model.md](../data-model.md))

Phase, step, game state, current decision and its deadline, public seed, per-seat records (controller, connected, disconnected-since, bank remaining, consecutive missed, pending submission, leave record), seen command ids for the current step, match seed, clock spec.

## Required behaviour

| Situation | Result |
|---|---|
| Countdown deadline reached | Phase `running`; first decision opened; deadline = `now + (firstTurnMs ?? turnMs)` per seat; `snapshot`; `broadcast`; `schedule`. |
| Valid `submit` for the open decision | Stored as pending (replacing an earlier one if `revisable`); `reply ok`; `broadcast kind:'locked'` (who has submitted, never what). If the decision is now complete (`all` and every listed seat has submitted, or `any`), resolve. |
| `submit` for another step | `reply STALE_STEP`; state unchanged. |
| `submit` from a seat not in the decision, or controlled by bot/autopilot | `reply NOT_YOUR_TURN` / `reply SEAT_NOT_CONTROLLED`. |
| `submit` failing `actionSchema` or `validate(view(s, seat), seat, a)` | `reply` with the game's code; state unchanged. |
| Repeated `cmdId` | Same `reply` as the first time; nothing applied twice. |
| Resolve | Batch sorted by seat (`all`) → `def.resolve(state, batch, rngFor(seed, step))` → step+1 → `persistStep` → `snapshot` if step % 25 == 0 → `broadcast kind:'step'` → next decision opened (or `finish` when `decision` returns null) → `schedule`. |
| Deadline reached, seat has bank | Deadline moves out by the remaining bank; bank is drawn down as time passes. |
| Deadline reached, no bank | `defaultAction(view, seat)` used (absent from batch if null); `missed += 1`; controller `autopilot`; resolve if complete. Not applied to `any` windows (contract note 5). |
| Decision opens for an `autopilot` or `bot` seat | `runBot` immediately; result arrives as `botAction`. |
| `botAction` rejected, or over budget | Default action used instead; incident counted. |
| `reclaim` from a connected player on an autopilot seat | Controller `human` from the next decision; `missed = 0`; `broadcast kind:'seat'`. |
| `conn up:false` | `disconnectedSince = now`; `schedule` the 3-minute forfeit check. |
| `conn up:true` | `disconnectedSince = null`; controller unchanged (player must reclaim an autopilot seat). |
| Disconnected and `missed >= 2`, or disconnected for 3 minutes | Controller `bot` permanently; leave record `forfeited` at `now`; `def.seatLeft(..., 'forfeited')`; `broadcast kind:'seat'`. |
| First decision deadline passes with no submission from the player | Controller `bot` permanently; leave record `noShow`; `def.seatLeft(..., 'noShow')`. |
| `resign` | Controller `bot` permanently; leave record `resigned`; `def.seatLeft(..., 'resigned')`. |
| No seat left under human control, and at least one human submitted an action of their own (`hasActed`) | End at once, no bot play-out: outcome from leave order (human seats by leave time, later leavers higher, same-moment leavers share a place; seats that were bots from the start placed above all leavers, by `def.adjudicate` if present, otherwise sharing one place); `reason: 'all-left'`; placement invariant check → `finish`. Rated status unchanged (spec FR-025). |
| No seat left under human control, and no human ever acted (every human seat a no-show) | `abort { reason: 'never-started' }` (spec FR-025a). |
| Match cap reached | `def.adjudicate(state)` → `finish`. |
| `decision` returns null | `def.outcome(state)` → placement invariant check → `finish`. |

## Invariants (checked in tests and, cheaply, at runtime)

1. Every return in phase `countdown` or `running` contains a `schedule` effect for the earliest pending deadline (no stalls).
2. `persistStep` for step n precedes any `broadcast` that reveals step n.
3. **Placement invariant**: a seat whose player left is placed below every seat whose player was still in at that moment; earlier leavers are placed below later leavers. The host adjusts the game's outcome to enforce this ordering for leavers and asserts it before `finish`. The bot that took over the seat plays on for table balance; its results do not change the leaver's place.
4. The host never puts the full state, another seat's pending submission or the seed into a `broadcast`.
5. Applying the same input sequence to the same initial state yields the same state and effects.

## Review notes

1. **Lobby inputs.** The draft has phase `waiting` but no inputs to fill seats or start. Proposed: the lobby lives in 004 (a separate pure reducer in `packages/platform`), and `reduceHost` begins with `start`. `waiting` then exists only between match creation and `start`.
2. **Bot results come back as an input** so the state machine stays pure and bots can run in a worker thread without changing it.
3. **Replies are effects**, so ack/error decisions are tested with everything else, and the shell only routes them.
4. **Abort narrowed.** The draft aborted a match when a seat made no first move; the reviewed plan replaces that seat with a bot (`noShow`). `abort` remains only for a match that never started properly: cancelled before the first step, or every human seat a no-show. When all humans leave after someone has played, the match finishes with a result from the leave order (review decision, replacing both "abort" and "bots play it out"), so leaving together cannot dodge a rating change.
5. **Pending submissions survive restarts** through the shell (004 stores them outside the process), not through the state machine; after reload the shell replays them as `submit` inputs with their original command ids.
