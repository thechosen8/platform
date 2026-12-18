# Contract: Match State Machine (the host)

**Feature**: 002-engine-core | **Version**: 1 | **Date**: 2026-12-17

**Status: version 1, published by the lead on 2026-12-17.** It replaces draft v0; the differences are listed in [section 15](#15-what-changed-from-draft-v0). What the first implementation settled is in [section 14](#14-settled-when-the-host-was-built). The six owner questions of issue #7 (sections 6, 8 and 9) were decided by Mihailo on 2026-12-18, each as written here: leavers in the same step share a place; a match cancelled by an operator or stopped by a game error mid-match has no result and no rating change; a connected player who never answers is never forfeited, the stand-in plays on; a returning player takes the seat back from the next decision; with teams, a leaver whose teammate plays on keeps the team's place; when a player's time runs out, the stand-in plays that decision. It builds on the types of [engine-contract.md](./engine-contract.md) (`GameDefinition`, `Decision`, `Outcome`, `MatchConfig`, `Rng` and the others).

The host lives in `packages/engine/src/match-core.ts`. It is pure: no I/O, no clock, no randomness of its own. The live server's match room (004), the simulator and the property kit are **shells**: they feed it inputs and carry out the effects it returns.

## 1. Shape

```ts
export interface HostResult<G extends GameTypes> { h: HostState<G>; effects: HostEffect<G>[] }

/** Begin a match. The lobby (004) has already filled every seat. */
export function startHost<G extends GameTypes>(
  def: GameDefinition<G>, start: { config: MatchConfig<G['options']>; connected: Seat[]; now: number },
): HostResult<G>;

/** Apply one input. */
export function reduceHost<G extends GameTypes>(
  h: HostState<G>, input: HostInput, def: GameDefinition<G>,
): HostResult<G>;

/** Rebuild a running match from storage after a restart. */
export function resumeHost<G extends GameTypes>(
  def: GameDefinition<G>,
  stored: { snapshot: Snapshot<G>; steps: StepRecord<G['action']>[]; leaves: LeaveRecord[]; now: number },
): HostResult<G>;

/** What one viewer may see right now. Read-only; for a connection that joins or rejoins. */
export function hostSync<G extends GameTypes>(
  h: HostState<G>, def: GameDefinition<G>, viewer: Viewer,
): SyncInfo<G>;
```

- The same arguments always give the same result. No function changes its arguments; `h` is still valid after the call.
- The host needs only the game's `GameDefinition`. It never runs a bot: it asks the shell to (`runBot`) and gets the answer back as an input.
- Nothing a player sends can make these functions throw. They throw `HostError` only when a shell misuses them: a seat that does not exist, an input for a match that was never started, or `'omniscient'` asked of a running match.
- If a rules function throws or returns something invalid (a decision naming an unknown seat, an invalid outcome), the match is aborted with reason `game-fault`. The exceptions are `validate`, `defaultAction` and bots, whose failures are absorbed (sections 6 and 7).

## 2. Types

```ts
export type Phase = 'countdown' | 'running' | 'finished' | 'aborted';
export type Controller = 'human' | 'autopilot' | 'bot';
export type LeaveHow = 'resigned' | 'forfeited' | 'noShow';
export type ActedBy = 'player' | 'bot' | 'default';
export type EndKind = 'complete' | 'cap' | 'all-left';

/** Host configuration. Copied into MatchConfig.settings at start; the same for the whole match. */
export interface HostSettings {
  countdownMs: number;        // default 5000; 0 starts the first decision at once
  botBudgetMs: number;        // default 2000; a bot answer later than this is replaced by the default action
  resumeMinMs: number;        // default 15000; after a restart the reopened decision runs at least this long
  botReactMs: number;         // default 1200; delay before a bot's answer counts in an 'any' window
  forfeitMissed: number;      // default 2
  forfeitOfflineMs: number;   // default 180000
  snapshotEvery: number;      // default 25
}

/** The durable part of a seat. Written with every step. */
export interface SeatLedger {
  seat: Seat;
  controller: Controller;
  bankMs: number;
  missed: number;         // decisions in a row not answered by the player
  missedTotal: number;
  hasActed: boolean;      // the player has had a submission of their own accepted
  incidents: number;      // bot answers that were late or illegal
}
export interface Leave {
  how: LeaveHow;
  step: number;          // steps resolved when the player left
  at: number;
  acted: boolean;        // the player had had a submission of their own accepted by then
}
export interface SeatState extends SeatLedger {
  connected: boolean;
  offlineSince: number | null;
  left: Leave | null;     // set once, never cleared
}

export interface Slot<A> {
  seat: Seat;
  actor: 'player' | 'bot';   // who answers for the seat in this decision
  timedOut: boolean;         // the player's time ran out and the stand-in took the slot
  turnEndsAt: number;        // free time ends
  dueAt: number;             // turn time and bank end
  // action null: pass. `at`: when it was given; for a bot's answer held in a window, when it starts to count.
  answer: { by: ActedBy; action: A | null; cmdId: string | null; at: number } | null;
}
export interface OpenDecision<A> { decision: Decision; openedAt: number; slots: Slot<A>[] }

export interface HostState<G extends GameTypes> {
  v: 1;                           // format of this object
  config: MatchConfig<G['options']>;
  phase: Phase;
  now: number;                    // latest time seen
  startedAt: number;
  runningSince: number | null;    // when the countdown was due to end: `startedAt + countdownMs`; null before that
  step: number;                   // steps resolved so far; the open decision is "decision `step`"
  state: G['state'];
  seats: SeatState[];
  written: SeatLedger[];          // every seat's ledger as written with the last step; as started, before the first
  open: OpenDecision<G['action']> | null;
  replies: Record<string, { step: number; reply: Reply }>;   // by seat and command id, for this step and the one before
  end: { how: EndKind | 'aborted'; reason: string; at: number } | null;
}

export type HostInput =
  | { t: 'submit'; now: number; seat: Seat; step: number; cmdId: string; action: unknown }
  | { t: 'botAction'; now: number; seat: Seat; step: number; action: unknown }   // null: the bot passes
  | { t: 'conn'; now: number; seat: Seat; up: boolean }
  | { t: 'resign'; now: number; seat: Seat; cmdId: string }
  | { t: 'reclaim'; now: number; seat: Seat; cmdId: string }
  | { t: 'tick'; now: number }
  | { t: 'cancel'; now: number; reason: string };

export type ReplyCode =
  | 'NOT_RUNNING' | 'STALE_STEP' | 'NOT_YOUR_TURN' | 'SEAT_NOT_CONTROLLED'
  | 'ALREADY_SUBMITTED' | 'INVALID_ACTION' | 'ILLEGAL';
export type Reply = { ok: true } | { ok: false; code: ReplyCode; reason?: string; detail?: unknown };
// ILLEGAL carries the game's own code in `reason` and its optional `detail`.

export interface StepRecord<A> {
  step: number;                                        // 1, 2, 3 ... without gaps
  at: number;
  batch: { seat: Seat; action: A; by: ActedBy }[];     // ascending seat; what `resolve` was given
  seats: SeatLedger[];                                 // every seat, after this step
}
export interface LeaveRecord extends Leave { seat: Seat }
export interface Snapshot<G extends GameTypes> { step: number; host: HostState<G> }   // host.open is null

export interface DecisionInfo extends Decision {
  step: number;
  openedAt: number;
  clocks: { seat: Seat; turnEndsAt: number; dueAt: number }[];
}
export interface SeatInfo { seat: Seat; controller: Controller; connected: boolean; left: LeaveHow | null }

export type HostMessage<G extends GameTypes> =
  | { t: 'step'; step: number; events: G['event'][]; view: G['view'];
      decision: DecisionInfo | null; timedOut: Seat[]; startsAt?: number }
  | { t: 'locked'; step: number; seats: Seat[] }       // seats that have answered the open decision
  | { t: 'seat'; seat: SeatInfo };

export interface SyncInfo<G extends GameTypes> {
  phase: Phase; step: number; view: G['view'];
  decision: DecisionInfo | null; startsAt: number | null;
  seats: SeatInfo[]; locked: Seat[];
  mine: G['action'] | null;                            // a seat's own unresolved submission
  end: { how: EndKind | 'aborted'; reason: string } | null;
}

export interface MatchResult<G extends GameTypes> {
  end: EndKind;
  at: number;
  step: number;                    // steps resolved
  outcome: Outcome;                // final placements (section 9); `reason` is the game's
  facts: G['facts'][] | null;      // by seat; null when the game has no `facts`
  seats: (SeatLedger & { left: Leave | null })[];   // as written with the last step, plus the leaves (section 9)
  seed: string;                    // the match seed, public from now on
}

export type HostEffect<G extends GameTypes> =
  | { t: 'persistStep'; record: StepRecord<G['action']> }
  | { t: 'persistLeave'; record: LeaveRecord }
  | { t: 'snapshot'; snapshot: Snapshot<G> }
  | { t: 'reply'; seat: Seat; cmdId: string; reply: Reply }
  | { t: 'send'; to: Seat | 'spectator' | 'all'; msg: HostMessage<G> }
  | { t: 'runBot'; seat: Seat; step: number; bot: string; view: G['view']; rngSeed: string; budgetMs: number }
  | { t: 'finish'; result: MatchResult<G> }
  | { t: 'abort'; reason: string; at: number; fault?: GameFault }   // `fault` with `game-fault` only
  | { t: 'schedule'; at: number };

/** What failed in the game's code. Server-only (section 14). */
export interface GameFault {
  fn: 'setup' | 'decision' | 'resolve' | 'view' | 'outcome' | 'facts' | 'maxSteps';
  message: string;   // the error's text, or what was wrong with the returned value
}

export const DEFAULT_HOST_SETTINGS: Readonly<HostSettings>;   // the defaults named above, frozen
export function hostGameState<G extends GameTypes>(h: HostState<G>): G['state'];   // for server-side tools (section 12)
```

## 3. Time

1. Time is an integer number of milliseconds since the Unix epoch and arrives only inside inputs. Every input carries `now`. An input whose `now` is lower than the host's latest is treated as arriving at the latest: time never runs backwards.
2. **Due things first.** Before the host looks at an input, it settles everything that is due at or before `now`, and it settles it as happening at `now`. The order is fixed:
   1. the end of the countdown;
   2. the open decision, by ascending seat: bot answers held in a window whose moment has come, then slots whose `dueAt` has passed, then a window that has closed;
   3. seats that have been offline for `forfeitOfflineMs`, by ascending seat;
   4. the match cap.

   It repeats this until nothing is due. A `tick` is an input that does nothing else.
3. **So lateness never changes the rules.** A tick that arrives 400 ms late settles the same things 400 ms later; a submission that arrives 1 ms after its seat's `dueAt` finds the timeout already applied, whether or not a tick came in between.
4. **Every result of a match that is still going ends with exactly one `schedule { at }`,** the earliest moment at which something becomes due: the countdown's end, an unanswered slot's `dueAt`, a held bot answer, an offline limit, the cap. The shell feeds a `tick` at or after that moment. There is always such a moment, so a match cannot stall (spec Story 2, scenario 8).

## 4. Phases

A match begins with `startHost`. There is no waiting phase in the host: the lobby belongs to 004.

| From | When | To | Effects, in order |
|---|---|---|---|
| (none) | `startHost` | `countdown` | `snapshot` (step 0); `send step` to each viewer with the first view and `startsAt`; `schedule` |
| `countdown` | The countdown ends (at once when `countdownMs` is 0) | `running` | First decision opens: `send step` to each viewer with the decision; `runBot` for each bot slot; `schedule` |
| `running` | A step resolves and `decision` returns a next one | `running` | `persistStep`; `snapshot` when due; `persistLeave` for forfeits found; `send step` to each viewer; `send seat` for seats that changed; `runBot`; `schedule` |
| `running` | A step resolves and `decision` returns `null` | `finished` (`complete`) | `persistStep`; `send step` to each viewer with `decision: null`; `finish` |
| `running` | The match cap is reached | `finished` (`cap`) | `finish` |
| `countdown`, `running` | The last human seat is left, and some human had acted | `finished` (`all-left`) | `persistLeave`; `send seat`; `finish` |
| `countdown`, `running` | The last human seat is left, and no human ever acted | `aborted` (`never-started`) | `persistLeave`; `send seat`; `abort` |
| `countdown`, `running` | `cancel` | `aborted` (the given reason) | `abort` |
| `countdown`, `running` | A rules function fails | `aborted` (`game-fault`) | `abort` |
| `finished`, `aborted` | Any input | unchanged | `reply NOT_RUNNING` to a command; nothing else |

"Each viewer" is every seat with a human occupant plus `'spectator'`. A seat that started as a bot has nobody to send to.

With `countdownMs: 0` the first two rows happen in one result, with one `send step` per viewer that already carries the decision. During a countdown the step message has `decision: null` and `startsAt`; submissions are answered `NOT_RUNNING`, while `conn`, `resign` and `cancel` work as usual.

## 5. Inputs

| Input | What the host does |
|---|---|
| `submit` | Section 6. |
| `botAction` | Section 7. An answer for another step, for a slot that is already answered or for a slot not played by a bot is ignored. |
| `conn` | For a seat with a human occupant whose state changes: going down sets `connected: false` and `offlineSince: now`; coming up sets `connected: true` and clears `offlineSince`. `send seat` to all. The controller does not change. Other seats: ignored. |
| `resign` | A human seat that has not left: the seat is left as `resigned` (section 8), `reply ok`. Otherwise `reply SEAT_NOT_CONTROLLED`. Allowed during the countdown. |
| `reclaim` | A connected seat on autopilot: controller `human`, `missed: 0`, `reply ok`, `send seat`. Already `human`: `reply ok`. Otherwise `reply SEAT_NOT_CONTROLLED`. It counts from the next decision that opens; the open one stays with the stand-in bot. |
| `tick` | Nothing beyond settling what is due. |
| `cancel` | Ends the match without a result, with the given reason. For the lobby's owner cancelling a countdown, for an operator, and for a shell that cannot go on. |

A repeated `cmdId` gets the reply it got the first time and changes nothing (spec FR-016). The host remembers replies for commands of the current step and the one before, so a client that resends right after a step resolved still gets its original answer. Replies are remembered per seat: a command id is the client's choice, and a reply can carry what the game said about that seat's own action, so a seat that uses another seat's id gets its own answer, never the other's. The host keeps at most the 32 newest replies of a seat and forgets older ones, so a client cannot make a room's memory grow by sending commands.

The shell checks the envelope of an input (the seat exists, `step` and `now` are whole numbers, `cmdId` is a string) before it feeds it; the host checks the action. An input with a malformed envelope is a programming error and throws `HostError`; nothing a player puts into `action` can make the host throw.

## 6. Decisions

**Opening.** The host asks `def.decision(state)`. `null` ends the match as `complete`. Otherwise it makes one slot per listed seat:

| Slot | `actor` | `turnEndsAt` | `dueAt` |
|---|---|---|---|
| `'all'`, seat controlled by `human` | `player` | `now + turn` | `turnEndsAt + bankMs` |
| `'all'`, seat on `autopilot` or `bot` | `bot` | `now + botBudgetMs` | the same |
| `'any'`, every seat | `player` or `bot` as above | `now + (decision.turnMs ?? clock.turnMs)` | the same: the moment the window closes |

`turn` is `decision.turnMs` if the game set it; otherwise `clock.firstTurnMs ?? clock.turnMs` for a seat whose player has not acted yet, and `clock.turnMs` for the others.

For every bot slot the host emits `runBot` in the same result, so a seat without a player never makes the others wait. `bot` is the occupant's bot, or `config.standInBot` for a human's seat. `view` is `def.view(state, seat)` and `rngSeed` is `deriveSeed(seed, 4, step, seat)`.

**A submission** is checked in this order; the first failure is the reply and nothing changes.

| # | Check | Reply |
|---|---|---|
| 1 | The match is `running` | `NOT_RUNNING` |
| 2 | `input.step` equals the host's `step` | `STALE_STEP` |
| 3 | The seat has a slot in the open decision | `NOT_YOUR_TURN` |
| 4 | The slot's `actor` is `player` (the stand-in is not answering it, which it does once the seat's time has run out) | `SEAT_NOT_CONTROLLED` |
| 5 | The slot has no answer, or the decision is revisable | `ALREADY_SUBMITTED` |
| 6 | The action passes `actionSchema` | `INVALID_ACTION` |
| 7 | `def.validate(def.view(state, seat), seat, action)` accepts it | `ILLEGAL` with the game's code. If `validate` throws: `INVALID_ACTION`. |

An accepted submission becomes the slot's answer (`by: 'player'`, `at: now`), sets `hasActed`, and is acknowledged with `reply ok`. Then:

- `'all'`: if this is the seat's first answer to the decision, `send locked` to all with the seats that have answered, never with what they answered. If every slot now has an answer, the step resolves.
- `'any'`: the step resolves at once with this one move.

**When time runs out.**

- A `player` slot of an `'all'` decision still unanswered at its `dueAt`: the stand-in takes the slot and plays this decision for the seat. The slot's actor becomes `bot`, `timedOut` is set, its `dueAt` becomes `now + botBudgetMs` and `runBot` is emitted. The seat's `bankMs` becomes 0. If the player has acted before, the seat goes on autopilot; the missed decision is counted when the step resolves (below). If not, the player is a no-show and the seat is left (section 8). `send seat`.
- A `bot` slot of an `'all'` decision still unanswered at its `dueAt`: the answer becomes `defaultAction(view, seat)`, `by: 'default'` (a pass if it is `null`, illegal or throws), and `incidents` goes up by one. The default action is only this fallback for a bot that fails; a player who runs out of time is always played by the stand-in.
- An `'any'` window at its closing time: the step resolves with an empty batch. No default action, no missed decision, no change to any bank.

**Resolving** step `n = step + 1`:

1. The batch is every answer with an action, in ascending seat order. With `'any'` it is the one winning move, or empty.
2. Clocks of an `'all'` decision: a seat answered by its `player` pays `max(0, answer.at − turnEndsAt)` from its bank and then gains `clock.incrementMs`. Seats answered by a bot or by default gain nothing.
3. Missed decisions of an `'all'` decision: every seat whose slot was played by a `bot` and which is on `autopilot` when the step resolves gets `missed` and `missedTotal` plus one.
4. `applyStep(def, config, state, { step: n, batch })` gives the new state and the events. It calls `def.resolve` with the step's own random stream.
5. The step record is `{ step: n, at: now, batch, seats }` with every seat's ledger after 2 and 3.
6. Forfeits: a seat on autopilot that is offline and has `missed >= forfeitMissed` is left as `forfeited` (section 8).
7. If `def.decision(newState)` is `null`, the match ends as `complete`. Otherwise, unless step 6 left no human in the match, the next decision opens at `now`.
8. Each viewer gets `send step` with the events addressed to it, its view of the new state, the next decision (or `null`) and the seats whose slots were `timedOut` in this step.

Events are filtered by audience: a seat gets events `to: 'all'` and those that list it; `'spectator'` gets only `to: 'all'`.

## 7. Bots

- The shell carries out `runBot` by calling the entry's bot with the effect's `view`, `seat`, an `Rng` made from `rngSeed`, and `budgetMs`, and feeds the result back as `botAction` with the time at which the bot finished. If the bot throws, the shell feeds nothing and the slot times out.
- The host checks a bot's action like a player's (schema, then `validate` on the seat's view). An illegal action is replaced by the default action and `incidents` goes up by one (spec FR-026). `null` is a pass.
- **In an `'all'` decision** the answer is taken at once, `send locked` goes out, and the step resolves if it was the last.
- **In an `'any'` window** a bot's action is held and only counts from `openedAt + min(botReactMs, floor(window / 2))`. If a player's action arrives before that moment, the player wins. Without this delay a bot would win every window in the first millisecond. Held answers stay secret: no `locked` is sent in a window. When several held answers come due together, the lowest seat goes first.
- The simulator and the kit keep time still while a bot thinks, so their bots are never late and their runs are identical on every machine.

## 8. Seats: absence, return and leaving

**Controller of a seat:**

| From | When | To |
|---|---|---|
| `human` | The player's time runs out on an `'all'` decision, and the player has acted before | `autopilot` |
| `human` | The player's time runs out on the seat's first decision (`hasActed` is false) | `bot`, left as `noShow` |
| `autopilot` | `reclaim` while connected | `human`, from the next decision that opens |
| `autopilot` | A step resolves while the seat is offline and `missed >= forfeitMissed` | `bot`, left as `forfeited` |
| `human`, `autopilot` | Offline for `forfeitOfflineMs` without a break | `bot`, left as `forfeited` |
| `human`, `autopilot` | `resign` | `bot`, left as `resigned` |
| `bot` | Anything | `bot`. A seat that started as a bot stays one, and a left seat is never given back. |

- **Autopilot** is the stand-in bot playing for a player who may come back. Every `'all'` decision it answers counts as missed. A connected player who is simply not answering stays on autopilot and is not forfeited.
- **The forfeit by missed decisions is checked when a miss is counted,** not when a connection drops. A player on autopilot whose connection blips for two seconds is not forfeited by the blip.
- **Windows never count.** Not acting in an `'any'` window changes no counter and no controller.
- `v0`'s fourth controller, `gone`, is removed: no seat stops existing.

**Leaving a seat** (`resigned`, `forfeited` or `noShow`) always does the same four things:

1. The seat gets `left: { how, step, at: now }` with the number of steps resolved so far, and controller `bot`.
2. `persistLeave`, then `send seat` to all.
3. If the seat has an unanswered slot in the open decision, the stand-in takes it: the slot's actor becomes `bot`, its `dueAt` becomes `now + botBudgetMs` (in a window the closing time stays), and `runBot` is emitted. A slot the player had already answered keeps that answer.
4. If every seat with a human occupant has now left, the match ends: as `all-left` if any human ever acted, as `never-started` otherwise (spec FR-025, FR-025a). A match with no human seats at all, such as a simulator run, is never ended by this rule.

The game is not told. The stand-in plays the seat on, so the game's state is what it would be if the player had stayed, and a replay needs nothing but the steps.

## 9. Endings and final placements

| End | Cause | Result |
|---|---|---|
| `complete` | `decision` returned `null` | `finish` |
| `cap` | `runningSince + clock.matchCapMs` reached; unresolved answers are dropped | `finish` |
| `all-left` | No human seat is left in the match, and a human had acted | `finish`, at once; bots do not play on |
| `never-started` | No human seat is left in the match, and no human ever acted | `abort` |
| cancelled, `game-fault` | `cancel`, or a failing rules function, or a decision still open after `maxSteps` steps (section 14) | `abort` |

For every `finish` the host computes the result the same way:

1. `def.outcome(state)` on the current state, checked with `checkOutcome`.
2. **Sides.** In free-for-all each seat is a side. With teams each team is a side, and a seat without a team is a side of its own.
3. A side is **out** when it has at least one seat with a human occupant and every such seat has left. Its leave step is the largest `left.step` among them. Every other side is **in**.
4. Seats on sides that are in keep the game's order among themselves: place = 1 + the number of seats on in-sides that the game placed strictly better.
5. Seats on sides that are out come below all of them: place = (number of seats on in-sides) + 1 + (number of seats on out-sides with a larger leave step).
6. `def.facts(state, outcome)` is called with these final placements, if the game has it.

What follows from this:

- A player who leaves is placed below everyone who was still in at that moment, and an earlier leaver below a later one (spec FR-024). The stand-in's play does not change the leaver's place.
- **"The same moment" is the same step.** Players who leave between the same two resolutions share a place. Nobody learns anything new within a step, so who clicked first within it should not rank them, and a contest to resign last by a millisecond is pointless.
- In an `all-left` ending the seats that were bots from the start are the only ones in. They are placed above every leaver, in the game's order.
- With teams, a player who leaves while a human teammate plays on keeps the team's place; the leave is in the result for 005 to judge. A team whose humans have all left is out together with its bot seats: teammates always share a place.
- Only a leave of a seat with a human occupant counts, and a seat leaves once: the engine's `finalPlacements(outcome, seats, leaves)` ignores a leave record for a bot's seat and any second record for a seat.
- The host does not know whether a match is rated. Ending by `all-left` gives a normal result, so leaving together cannot dodge a rating change; what a result does to ratings is 005's.

**`finish` can arrive more than once and is the same each time.** The host emits it once per run. `resumeHost` emits it again when the stored match had already ended but the match was not yet marked finished. The result is computed from what is written and nothing else, so both are equal (only `at` may differ), and a result can be recomputed from the stored match at any later time. Settlement must count it once (005).

- `outcome` and `facts` come from the state, which the step records rebuild, and from the leave records.
- `seats` holds each seat's ledger **as written with the last step** (`HostState.written`; as the match started when no step was resolved). For a seat that left, `controller` is `bot`, `left` is its leave, and `hasActed` is true if the ledger or the leave says so. What happened in a decision that never resolved (a bank spent by a timeout, a seat put on autopilot or taken back, a bot incident) is not in the result, like the unresolved answers themselves.
- Whether the humans "ever acted" (`all-left` against `never-started`) is read the same way: some human seat's written ledger has `hasActed`, or some leave record has `acted`. A player who submitted and then left before that step resolved has acted (spec FR-025a), and the leave record is what keeps that across a restart. An `abort` with `never-started` is therefore also the same after a restart.

## 10. What is written, and when

| Written | Effect | Holds | Must be durable before |
|---|---|---|---|
| The start | `snapshot` at step 0 | The config with the seed, the initial state, every seat | Anything is sent |
| Every resolved step | `persistStep` | The batch as resolved, who acted how, every seat's ledger | Any reply or send that follows it in the list (spec FR-014) |
| Every leave | `persistLeave` | Seat, how, step, time | The seat message and a `finish` that follows it |
| A checkpoint | `snapshot` when `step % snapshotEvery === 0` | The host state right after that step, with no open decision | Nothing; it only shortens recovery |
| The end | `finish` or `abort` | The result, or the reason | The shell announces the end only after it has stored it |

- **The list is the order.** Effects are listed in the order they must be carried out. For each thing that happens (a step, a leave, the end), what must be written comes before the replies, sends and bot requests that depend on it.
- **Leaves are written at once** because they decide placements, with whether the player had acted, because that decides between `all-left` and `never-started`. Everything else about a seat (controller, bank, missed count, whether the player has acted) is written with the next step. A restart can therefore undo a `reclaim` made since the last step; the player presses the button again.
- **Not written by the host:** unresolved submissions and connections. A shell may keep accepted `submit` inputs in a server-only store and feed them again after a restart (004 does).
- A snapshot contains the seed and the full state. Snapshots, step records and the config are server-only until the match has ended.

## 11. Restart

`resumeHost(def, { snapshot, steps, leaves, now })` takes the newest snapshot, the step records after it in order, and all leave records of the match.

1. Start from `snapshot.host`.
2. For each step record: `applyStep` gives the next state; `step`, every seat's ledger and `written` are taken from the record. A snapshot taken at step 0 has no `runningSince`; once a step follows it, `runningSince` is the snapshot's `startedAt + countdownMs`.
3. For each leave record: the seat is left, its controller is `bot`, and `hasActed` becomes true if the record says `acted`. Applying a leave twice changes nothing.
4. Everything that is not stored is reset: no open decision, no remembered replies, every human seat `connected: false` with `offlineSince: now`.
5. The endings are checked in the order `complete`, `all-left` or `never-started`, `cap`. If one applies, the result is that `finish` or `abort` and nothing else.
6. Otherwise the match goes on at `now`. A match with no resolved step starts over: `startedAt` is `now`, and the countdown runs again (with `countdownMs: 0` the first decision opens at once, `runningSince` is `now`, and the decision runs at least `resumeMinMs` like every decision a restart opens). The host cannot tell a countdown from a first decision that was already open, and a few more seconds before the first clock cost nothing. A match with resolved steps gets its current decision opened as new: full turn time from `now` and never less than `resumeMinMs`, also for a window (004 FR-021), banks as stored, `runBot` for bot slots, `schedule`.

Nothing is sent. Each connection that returns gets its picture from `hostSync`, and the shell feeds `conn` inputs as players reconnect. They have `forfeitOfflineMs` from the restart to do so. The cap keeps running from the original `runningSince`: time the server was down counts towards it. The start that a restart before the first step moves is not written again, so if the server stops a second time before the next snapshot, the cap is counted from the first start.

The kit's resume property runs this for every game: a match resumed from any snapshot ends in the same state and outcome as the match played straight through.

## 12. What a shell must do

1. Feed one input at a time per match and wait for its effects to be carried out before the next.
2. Carry the effects out in list order. Wait for each `persistStep`, `persistLeave` and step-0 `snapshot` to be durable before going on.
3. Keep the returned `h` only once those writes have succeeded. If a write fails, stop, drop the room and rebuild it with `resumeHost`.
4. `schedule`: keep one timer per match, replaced by each new `schedule`, and feed `tick` when it fires.
5. `runBot`: section 7.
6. `send`: a seat's message goes to every connection of that seat, `'spectator'` to spectators, `'all'` to everyone. The message is the whole game payload; the shell adds nothing from the state.
7. `reply`: to the connection that sent the command.
8. `finish`: store the result (settlement, 005), then announce the end with the outcome and the seed. `abort`: store the reason, then announce it.
9. Report a seat as up when its first connection opens and as down when its last one closes.
10. Create the match seed from a cryptographic random source, 32 bytes, when the match is created, and check the finished config with `checkConfig` before `startHost`. `startHost` throws on a config that fails it.
11. Treat `HostState` as opaque. Read it only through `hostSync`; store it only inside snapshots. Never send it, never log it (engine contract, section 6). A server-side tool that neither sends nor logs it (the property kit, the simulator, a replay check) reads the game state inside it with `hostGameState(h)`, and nothing else from it.
12. **Spectator delay** (004 FR-025) is a shell matter: hold each `'spectator'` step message for the configured number of steps, answer a joining spectator from that buffer and not from `hostSync`, and flush at the end.
13. Call `hostSync` with `'omniscient'` only for a finished match.

Because the host builds every payload, the tests of the host cover what leaves a room: for two host states that differ only in one seat's unresolved submission, every effect addressed to anyone else is identical.

## 13. Invariants and test cases

**Invariants** (tested on every result of scripted and generated input sequences):

1. A result in `countdown` or `running` ends with exactly one `schedule`; a result in `finished` or `aborted` has none.
2. `persistStep` for step `n` comes before every `send` with `step: n`. `persistLeave` comes before that seat's `send seat` and before a `finish` in the same result.
3. Step records are numbered without gaps; a snapshot is emitted at step 0 and at every multiple of `snapshotEvery`.
4. No `send` or `reply` contains the match seed, the state, or another seat's unresolved answer.
5. Every `finish` passes `checkOutcome` and the leaver ordering of section 9.
6. `finish` or `abort` is emitted at most once per run, and never both. Nothing follows it in a result except the reply (`NOT_RUNNING`) to the command whose input was being handled when what was due ended the match. A `finish` or a `never-started` abort returned by `resumeHost` equals the one of the uninterrupted match in everything but `at`, for every ending but one: a cap reached before the first step resolved is not repeated, because a match with no resolved step starts over (section 11).
7. The same inputs from the same start give the same states and effects.

**Cases.** The fixture: seats 0 and 1 are humans, seat 2 is a bot. The clock is `turnMs: 30000, bankMs: 20000, incrementMs: 5000`, settings are the defaults with `countdownMs: 0`. Unless a case says otherwise, each decision asks all three seats (`'all'`, not revisable), the default action is a legal move, and both humans have acted before. Times are milliseconds after the decision opened.

| # | Case | Inputs | Expected |
|---|---|---|---|
| 1 | In time | Seat 0 submits at 10 000 | `reply ok`, `send locked`. After the step, bank 25 000. |
| 2 | On the bank | Seat 0 submits at 40 000 | `reply ok`. After the step, bank 20 000 − 10 000 + 5 000 = 15 000. |
| 3 | Timeout | Seat 0 silent; `tick` at 50 000 | The stand-in takes seat 0's slot: `runBot` for seat 0, slot due at 52 000; bank 0; controller `autopilot`; `send seat`. When the step resolves with the bot's answer: `missed` 1, and the step message lists seat 0 in `timedOut`. |
| 4 | Late tick | As 3, the tick comes at 50 400 | The same, at 50 400; the next decision opens at 50 400. |
| 5 | One millisecond late | As 3 without a tick; seat 0 submits at 50 001 | The timeout is applied first. `SEAT_NOT_CONTROLLED` if the step is still open, `STALE_STEP` if it resolved. |
| 6 | No-show | Seat 0 has never acted; silent; `tick` at 50 000 | `persistLeave` (`noShow`, step 0) before `send seat`; controller `bot`; `runBot` with the stand-in for its slot. The match goes on. |
| 7 | Autopilot does not wait | After 3 and its step, the next decision opens | `runBot` for seat 0 with the stand-in in the same result. When the step resolves, `missed` 2; connected, so still `autopilot`. |
| 8 | Reclaim | After 3, seat 0 connected, sends `reclaim` | `reply ok`; controller `human`; `missed` 0. A submit to the decision the stand-in is answering: `SEAT_NOT_CONTROLLED`. The next decision has a `player` slot. |
| 9 | Forfeit by missed decisions | Seat 0 goes down at 5 000; times out as in 3; the next step resolves | At that resolution `missed` 2 and offline: `persistLeave` (`forfeited`). |
| 10 | Forfeit by time | `turnMs: 300000`; seat 0 goes down at 5 000; `tick` at 185 000 | The earlier `schedule` named 185 000 or sooner. `persistLeave` (`forfeited`, step 0); `runBot` for its open slot. |
| 11 | Back in time | As 10, seat 0 comes up at 100 000 | Nothing at 185 000. |
| 12 | A blip is not a forfeit | Seat 0 on autopilot with `missed` 3, connected; down, then up 2 000 later, no step between | No leave. |
| 13 | Window closes | An `'any'` window with `turnMs: 3000`; `tick` at 3 000 | Step resolves with an empty batch. No `missed`, no bank change, no default action. |
| 14 | Window race | Seats 0 and 1 both submit valid actions at 1 000 and 1 001 | The first resolves alone. The second: `STALE_STEP`. |
| 15 | A bot in a window | Window as 13; seat 2's `botAction` at 10 | Held until 1 200. A valid submit from seat 0 at 800 wins. Without one, the bot's action resolves at 1 200. |
| 16 | Late bot | No `botAction` for seat 2; `tick` at 2 000 | Default action for seat 2; `incidents` 1. A `botAction` at 2 500 is ignored. |
| 17 | Illegal bot action | `botAction` that `validate` rejects | Default action used; `incidents` 1. |
| 18 | Match cap | `matchCapMs: 600000`; `tick` 600 000 after the first decision opened | `finish` with `end: 'cap'` and `outcome(state)` on the current state. |
| 19 | Everyone left | Seat 0 resigns with 3 steps resolved, seat 1 with 5 | At the second resign: `finish`, `end: 'all-left'`. Places: seat 2 first, seat 1 second, seat 0 third. |
| 20 | Left in the same step | Seats 0 and 1 both leave with 4 steps resolved | Seat 2 first; seats 0 and 1 share second. |
| 21 | Never started | Neither human has acted; both silent; `tick` at 50 000 | Two `persistLeave` (`noShow`), then `abort` with `never-started`. No `finish`. |
| 22 | Repeated command | The same `submit` twice with one `cmdId` | The same reply twice; one answer. |
| 23 | Stale step | `submit` with `step` one lower than the host's | `STALE_STEP`; nothing changes. |
| 24 | Revision | A revisable decision; seat 0 submits at 5 000 and again at 35 000 with a new `cmdId` | Both `ok`; only the second is in the batch; one `locked`; bank charged from 30 000 to 35 000. |
| 25 | Restart | `resumeHost` at time R with the snapshot of step 25, three step records and one leave record | State equal to the uninterrupted match at step 28; the left seat still left; humans offline since R; the decision open with full turn time from R (at least `resumeMinMs`); effects are `runBot` and `schedule` only. |
| 26 | Restart after the end | The stored steps end the game | `resumeHost` returns `finish` with the same outcome, facts and seats as the uninterrupted match. The same holds for a match that ended by the cap or by `all-left` with things in its last, unresolved decision that were never written (a timeout, a reclaim, a bot incident, an accepted submission). |
| 27 | Clock steps back | An input with `now` below the host's latest | Handled as arriving at the latest time. |
| 28 | Game fault | `resolve` throws | `abort` with `game-fault`; no `persistStep` for the failed step; no `finish`. |
| 29 | Too many steps | `maxSteps` is 3; the third step resolves and `decision` still names a seat | `abort` with `game-fault` and `fault.fn: 'maxSteps'`; steps 1 and 2 are written, step 3 is not; no `finish`. |

## 14. Settled when the host was built

Added on 2026-12-17 by the lead, from the review of the first host (PR #26). Each point fixes something version 1 left open; none changes a rule above.

**Changes to the types (additive):** `Leave.acted`, `HostState.written`, the meaning of `runningSince` (the planned end of the countdown, not the time of the tick that noticed it), and the key of `replies`.

- **`startHost` checks the config** with every check of `checkConfig` except whether the named bots exist, because it is given the definition and not the entry. It throws `HostError` on a config that fails. A shell runs `checkConfig(entry, config)` first.
- **A failing `setup`.** `startHost` returns a host in phase `aborted` and the single effect `abort` (`game-fault`). Nothing was written, so there is nothing to resume. This is also what happens to a config whose options and seats disagree in a way only the game can see (the reference game with `teams: true` and seats without teams): it passes `checkConfig`, which knows no game, and `setup` refuses it. Whoever builds configs from players' choices (004's rooms) therefore builds them from the game's own options and never passes a player's raw choice through (found under the real host in PR #27, 2026-12-17).
- **A game fault while a step resolves is all or nothing.** `resolve`, the next `decision`, every view to be sent and, at the end, `outcome` and `facts` are all computed before anything is kept. If one fails or returns something invalid, the result is `abort` alone: no `persistStep`, no send.
- **`hostSync` and a failing `view`:** `HostError`. It is read-only and cannot end a match.
- **`'omniscient'`** is allowed once the match has ended, finished or aborted.
- **Exactly at `dueAt` is late.** A slot is due when `now >= dueAt`.
- **`locked`** is sent whenever a slot of an `'all'` decision gets its answer, whoever gave it: the player, a bot or the default action.
- **The default action** goes through `actionSchema` and `validate` like any other; one that is refused or fails is a pass.
- **A bot in a window.** An illegal answer counts an incident and the bot passes; no default action is used in a window. An answer that arrives after the bot's reaction moment counts at once. When one late tick notices both a held answer that had become due and the window's close, the answer counts first.
- **Leaving, step 3,** applies only to a slot the player still held. If the stand-in already had the slot there is no second `runBot`, and none when the leave ends the match.
- **A resign** gives `persistLeave`, `reply`, `send seat`, then `runBot` or the ending.
- **A repeated command after the end** gets its remembered reply while the host still holds it, otherwise `NOT_RUNNING`.
- **Forfeits by missed decisions are also applied after the game's last step.** Such a seat is placed as a leaver of that step.
- **A snapshot** is taken after the step's ledgers are final and before that step's forfeits. Forfeits are leaves; a restart applies them again from their records.
- **`end.reason`** of a finished match is the reason of the game's outcome. `startsAt` is in a step message only during a countdown.

Added on 2026-12-17 by the lead, from the review of the property kit (PR #32). All additive.

- **A match cannot outrun `maxSteps`.** The engine contract (section 3, rule 7) has every game end within `maxSteps(setup)` steps; until now nothing held a game to it, and a match on a clock without `matchCapMs` whose game never ended ran for ever. `startHost` calls `maxSteps` once, before `setup`; a call that throws or returns anything but a whole number of at least 1 is handled like a failing `setup` (above). When a step resolves, the steps resolved with it have reached that number and the next `decision` is not `null`, the step is a game fault like any other: `abort` alone, no `persistStep` for it. A `decision` that itself fails there is reported as `decision`. `resumeHost` checks the same after each stored record it applies and for the decision it is about to reopen, so stored steps past the number and a snapshot taken at it are caught too. The number is not kept in `HostState`: the function is pure (engine contract, section 9), and each call that resolves a step asks it again. A game that keeps rule 7 never sees any of this.
- **`abort` says what failed.** With `game-fault` the effect carries `fault`: the rules function and the error's text, or what was wrong with the value it returned (for `maxSteps`, the number of steps). It is for the server: a tool reads it (the property kit names the function in its report), and a shell stores it with the reason. A game's error text can quote hidden state, so `fault` is never sent to a client and is not in `HostState` or `hostSync`; of the two fields a shell may log `fn`.
- **`DEFAULT_HOST_SETTINGS`** is exported, frozen. A tool that builds configs copies it and does not repeat the numbers.
- **`hostGameState(h)`** returns `h.state`. Section 12, item 11 keeps `HostState` opaque for a shell; this is the one read a server-side tool needs.

## 15. What changed from draft v0

| v0 | v1 | Why |
|---|---|---|
| Recovery from a snapshot plus later steps | Step records carry every seat's ledger; leaves have their own record, written at once | v0 lost everything about seats since the last snapshot, up to 25 steps: a player who had resigned or forfeited was back in control after a restart. |
| `seatLeft` changed the game state between steps | Removed | That change was stored nowhere, so replays could differ from the match, and it changed the state under submissions already validated. The stand-in plays on instead. |
| `broadcast` with no payload; the shell called `view()` | `send` carries the finished message for one audience | Everything that leaves a room is built by the pure, tested host. The shell no longer reads game state at all. |
| `runBot { seat }` | Carries the bot id, the view, a derived random seed and the budget | Bots get views only, and the shell needs no access to state or to the match seed. |
| Bot over budget judged by measured duration | A bot slot has a deadline like any other | Time stays an input; one timeout rule for players and bots. |
| Inputs timed loosely (`tick` and `conn` only) | Every input carries `now`; due things are settled first | Makes each timeout path exact and independent of timer jitter. |
| Phases `waiting`, `countdown`, `running`, `finished`, `aborted` | `waiting` removed | The lobby is 004's. The countdown stays, so players see the board before the first clock starts. |
| `start` as an input | `startHost` | No host state exists before it. |
| `abort` only for never-started | Also `cancel` and `game-fault` | A match must be stoppable by an operator, and a failing game must not stall a table. Spec FR-025a needs this added. |
| "Deadline moves out by the remaining bank" | `dueAt = turnEndsAt + bankMs`, fixed when the decision opens; the bank is charged by the time of the last submission | One absolute deadline per seat; nothing to recompute while time passes. |
| Outcome for all-left: `adjudicate` if present, otherwise shared place | Always `outcome(state)` and one placement rule for every ending | `outcome` works on any state (engine contract, section 8). |
| Same-moment leavers: same input | Same step | Matches 005, which already orders by step; see section 9. |
| Controller `gone` | Removed | Never used; no seat stops existing. |
| First-decision time only as a proposal | `firstTurnMs` adopted, per seat | |
| Windows: defaults collected at timeout | Empty batch | Simpler, and the game knows what an unanswered window means. |
| Bots in windows not considered | Held for `botReactMs` | Otherwise a bot wins every window. |
| Snapshot holds an open decision and submissions | Snapshot has no open decision | Smaller, holds no unresolved submission, and a restart reopens the decision anyway. |
| Reply codes left to 004 | `ReplyCode` listed here | `ALREADY_SUBMITTED` and `NOT_RUNNING` are new for 004's protocol. |

**Changed on the day of publication (2026-12-17, lead),** before anything was built against version 1:

- **A player who runs out of time is played by the stand-in in that same decision,** not given the default action. The specs disagreed: 002 and 004 said the default action, 008 FR-007 said the stand-in. The lead chose the stand-in (one rule for every seat without an answering player, and a late player does not lose a whole decision), and Mihailo kept it so on 2026-12-18 (issue #7, question 6). The default action is now only the fallback for a bot that fails. A submission after the timeout is answered `SEAT_NOT_CONTROLLED`.
- **After a restart the reopened decision runs at least `resumeMinMs`** (15 s, 004 FR-021), so a short window is not lost while players reconnect.
