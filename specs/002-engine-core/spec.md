# Feature Specification: Engine Core (game contract, match state machine, reference game, property kit, simulator)

**Feature Branch**: `002-engine-core` (feature folder only; no git branch was created for this spec)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M1: the game-engine contract, the pure match state machine (lifecycle, clocks, disconnect, autopilot, bot takeover, forfeit), seeded randomness, the tiny reference game (N-player sealed/sequential bidding, 2-8 seats), the shared property-test kit, the headless simulator."

## User Scenarios & Testing *(mandatory)*

The actors are **game authors** (developers adding a game to the platform), the **platform** (the live-play feature 004 and later features, which host matches through this engine), and the **project lead**, who owns the contract. No player sees this feature directly; players feel it as fair, consistent matches.

Depends on 001 (workspaces, checks on both runtimes, boundary rules).

### User Story 1 - A game author plugs a game in and plays it headless (Priority: P1)

A game author writes a game as one definition that follows the engine contract: how a match is set up, who must act now, whether an action is allowed, how a batch of actions resolves, what each seat or a spectator may see, how the match ends and who placed where, and what happens on a timeout. The game's registry entry adds the bots that can play it. The reference game, a small sealed-bid card game for 2-8 seats, is written this way in two variants: everyone bids at once (simultaneous) and bids one at a time in rotating order (sequential). The author runs it headless with bots in every seat and it plays to a valid final ranking.

**Why this priority**: The contract is the reusable core of the whole platform (constitution III). Nothing else in this feature, or in 004 onward, can exist without it.

**Independent Test**: Run the reference game in both variants for every seat count from 2 to 8 with bots only; every match ends with a placement for every seat, ties sharing a place.

**Acceptance Scenarios**:

1. **Given** the reference game in the simultaneous variant with 8 seats, **When** a round begins, **Then** all 8 seats are asked to act in the same decision and no seat can see another's bid until the round resolves.
2. **Given** the reference game in the sequential variant with 5 seats, **When** a round begins, **Then** exactly one seat is asked to act at a time, in rotating order, and bids stay face down until the round resolves.
3. **Given** two seats finish with equal scores, **When** the match ends, **Then** they share a place and the next place is skipped (for example 1, 2, 2, 4).
4. **Given** the team option is on, **When** the match ends, **Then** teammates share their team's place.
5. **Given** a seat submits an action that its own view shows to be illegal (for example bidding a card it has already played), **When** the action is checked, **Then** it is rejected with a reason code and the game state does not change.

---

### User Story 2 - The match host handles time, absence and leaving correctly (Priority: P2)

The platform hosts a match through a pure state machine that receives inputs (a seat submits, time passes, a connection drops or returns, a player resigns or reclaims a seat) and returns the new match state plus the effects to carry out (save this step, send each audience its message, schedule the next wake-up, ask a bot to move, finish). Time arrives as an input, never read from a clock, so every timeout path can be tested exactly. It runs clocks (per-turn time, a time bank, an increment, an optional match cap), applies the game's default action on timeout, hands a disconnected seat to autopilot, gives control back when the player reclaims it, turns a long-absent seat over to a bot, replaces a seat whose player never makes a first move with a bot, and keeps the final ranking consistent when players leave.

**Why this priority**: Live play (004) is unsafe without it: one absent player in an 8-seat simultaneous match would stall seven others. It is second because it needs the contract from Story 1.

**Independent Test**: Feed scripted input sequences with chosen times to the state machine and compare its returned effects and state with the expected ones; no server, network or real clock is involved.

**Acceptance Scenarios**:

1. **Given** a seat's turn time runs out and it has bank time left, **When** time passes, **Then** the seat keeps acting on bank time and its bank shrinks by the time used.
2. **Given** a seat's turn time and bank are both used up, **When** time passes, **Then** the game's stand-in bot answers that decision for the seat and the seat's missed-decision count goes up by one.
3. **Given** a seat has missed a decision, **When** its next decision arrives, **Then** the seat is on autopilot and autopilot acts for it immediately, so the other seats do not wait.
4. **Given** a seat is on autopilot, **When** the player reconnects and reclaims the seat, **Then** the player controls the seat from the next decision on.
5. **Given** a disconnected seat misses 2 decisions in a row, or has been disconnected for 3 minutes, **When** either limit is reached, **Then** the seat is handed to a bot for the rest of the match, the player is recorded as having forfeited, and the player cannot reclaim the seat.
6. **Given** a seat whose player has not submitted anything by the end of that seat's first decision, **When** that deadline passes, **Then** a bot takes the seat for the rest of the match, the player is recorded as a no-show, and the match continues for everyone else.
7. **Given** a player resigns or forfeits while others are still playing, **When** the match ends, **Then** that player is placed below every player who was still in the match when they left, and players who left earlier are placed below players who left later.
8. **Given** every decision has a deadline, **When** the state machine returns, **Then** it always includes a wake-up effect for the earliest pending deadline, so no match can stall.
9. **Given** a step resolves, **When** the state machine returns its effects, **Then** the effect that saves the step comes before every message that sends it.
10. **Given** a match where at least one human submitted an action of their own, **When** the last human still in control of a seat resigns or forfeits, **Then** the match ends at once with a result ordered by leave time (the last to leave placed highest among the humans), bots do not play on, and a rated match stays rated.
11. **Given** a match in which every human seat was a no-show (no human submitted a single action of their own), **When** the last human seat is handed to a bot, **Then** the match ends without a result.

---

### User Story 3 - Every game gets the same safety net (Priority: P3)

A game author runs the shared property kit against their game. It plays many seeded bot matches and checks, for every game the same way: the same seed and actions always give the same result; the state survives a JSON round trip unchanged; resuming from a saved snapshot gives the same result as playing straight through; every match ends; placements are a valid ranking with ties; the action check never throws on malformed input; bots never produce an action the game rejects; and no seat's view or events reveal another seat's secrets (two states differing only in seat B's secrets give seat A byte-identical views and events).

**Why this priority**: Constitution II and IV make these checks mandatory for every game. Writing them once makes them cheap for every future game.

**Independent Test**: Run the kit against the reference game (passes), and against a deliberately broken copy for each property (for example one that leaks the next prize card into every view); each broken copy fails the matching property.

**Acceptance Scenarios**:

1. **Given** a correct game, **When** the kit runs, **Then** every property passes.
2. **Given** a game copy whose view reveals another seat's hand, **When** the kit runs, **Then** the non-interference property fails and reports the seed and step that show the leak.
3. **Given** a game copy that reads the system clock or an unseeded random source in its resolution, **When** the kit runs, **Then** the determinism property fails.
4. **Given** any property failure, **When** it is reported, **Then** the report includes the seed and the shortest failing case found, and re-running with that seed reproduces it.

---

### User Story 4 - Simulate thousands of matches on both runtimes (Priority: P4)

A developer runs the headless simulator: any registered game, any seat count and variant, a number of matches and a starting seed. It plays bot-only matches through the same match state machine the live server uses, runs the property kit on each, prints summary statistics (finish rate, placements per seat, match length, rejected actions) and a hash of every final state, and exits with failure if any property fails. Run with the same arguments on both supported runtimes, it produces identical hashes.

**Why this priority**: This is the milestone's acceptance check and the tool later features use for balance tuning (constitution IV: tuning numbers change only with simulation evidence).

**Independent Test**: Run 10,000 reference-game matches across seat counts and variants on each runtime and compare the hash outputs.

**Acceptance Scenarios**:

1. **Given** the same game, options, seat count, match count and seed, **When** the simulator runs on the primary runtime and on the fallback runtime, **Then** the per-match final-state hashes are identical.
2. **Given** a property failure in match 7,312 of a run, **When** the run ends, **Then** the simulator exits with failure and prints a one-line command that replays only that match.
3. **Given** a pull request, **When** the automated checks run, **Then** the simulator plays 100 matches per seat count (2-8) per variant of each registered game on both runtimes.

---

### User Story 5 - The contract meets a real game early (Priority: P5)

The Lanternreach rules core in `games/conquest/rules` was written before the contract existed. It is wrapped as a prototype game definition (8 seats, simultaneous hidden orders, deterministic resolution) and run through the simulator and the property kit. Any place where the contract does not fit the real game is recorded and resolved in the contract now, while no live feature depends on it. This is a deliberate check on the contract; the finished conquest game is built later in 008 (milestone M7).

**Why this priority**: The reference game is tiny by design. A real 48-territory, 8-seat simultaneous game is the best early evidence that the contract is right (constitution III: changes must be additive once real games depend on it). It is last because it does not block 004.

**Independent Test**: Run 100 Lanternreach matches through the simulator with the prototype wrapper; they pass the property kit, and a short contract-fit note lists every adaptation the wrapper needed.

**Acceptance Scenarios**:

1. **Given** the prototype wrapper, **When** 100 seeded 8-bot matches run through the simulator, **Then** every match ends with a valid ranking and passes the property kit.
2. **Given** the same map seed and the same recorded orders, **When** a match runs through the wrapper and directly through the existing rules core, **Then** both reach the same final state. (The same match seed cannot give the same scores on both paths: on the platform the bots draw from the engine's generator, not from the core's own.)
3. **Given** the wrapper needed something the contract lacks, **When** the note is written, **Then** it states the gap and the additive contract change that closes it (or why none is needed).

---

### Edge Cases

- A simultaneous decision where every seat submits before the deadline: it resolves at once, without waiting for the deadline.
- A simultaneous decision where orders are revisable: a seat changes its order before everyone has locked in; only the last version counts; other seats learn only that the seat has submitted, never what.
- A reaction window (card games): several seats may act and the first valid action closes the window; actions arriving after it closed are rejected as stale, not applied to the next decision.
- An action for an earlier step arrives late: it is rejected as stale and never applied to the current step.
- The same command is delivered twice: it is applied once (commands carry an id).
- No human is in control of any seat any more (everyone resigned, forfeited or no-showed): the match ends at once and is not played out by bots; it is settled from the leave order (FR-025). It ends without a result only in the "never started properly" case (FR-025a).
- Several players leave in the same step, that is between the same two resolutions (for example two forfeits detected at one wake-up, or two resignations a few seconds apart): they share a place.
- The match cap (if the game uses one) is reached: the game ranks the seats from the current state.
- A bot takes longer than its thinking budget: the game's default action is used for that decision (a pass if the game gives none).
- Seat count at the extremes (2 and 8) and team play with uneven teams if the game allows it.
- A game state that contains a value JSON cannot represent exactly (for example an object with a class prototype, a `Map`, `undefined` in an array, `NaN`): the round-trip property fails.

## Requirements *(mandatory)*

### Functional Requirements

**Game contract**

- **FR-001**: A game MUST be describable as one definition that provides: identity and rules version; allowed seat counts (2-8 at most) and whether it supports free-for-all, teams or both; option and action shapes that can be checked; clock presets; a declared maximum number of steps for given seats and options; match setup from seats, teams, options and random sources; the current decision (which seats must act, whether the decision resolves when all of them have acted or when any one has, whether submissions may be revised before resolution, and an optional time override), or none when the match is over; an action check judged only on the acting seat's own view; resolution of a batch of actions into a new state and per-audience events; a default action for timeouts; the view of a seat or a spectator; a ranking for any state (the outcome if the match stopped there); and optional per-seat facts for badges. Bots are not part of the definition: the game's registry entry joins the definition with one or more bots and names the stand-in bot.
- **FR-002**: The contract MUST support from its first version: sequential turns, simultaneous turns, reaction windows where any eligible seat may act first, hidden information, clocks, 2-8 seats, teams and free-for-all, ranked placements with ties, bots and spectators (constitution III).
- **FR-003**: Game state MUST be plain JSON data; a game that reads a clock, an unseeded random source, global state, or performs I/O MUST be detected by the property kit (constitution I).
- **FR-004**: All randomness MUST come from a seeded random source given to the game; the random source for each resolution step MUST be derived from the match seed and the step number, so resuming from a snapshot uses the same random values as continuous play.
- **FR-005**: The random source MUST NOT let a player who observes some random outcomes predict unrevealed ones (for example the rest of a shuffled deck) faster than by guessing the match seed, and the match seed MUST be long enough that guessing it is infeasible.
- **FR-005a**: Nothing a game shows to players or spectators MAY be derivable back to the match seed. For public content generated at setup (for example a map, a starting layout or who goes first), the engine MUST hand the game a separate public seed derived one-way from the match seed and a random source built from it, and the game MUST generate that content only from this public source, never from the secret one. Values drawn later from the secret sources (a die rolled during a step, a card turned over) may be shown once the rules reveal them. The public seed MAY be shown to players.
- **FR-006**: The action check MUST never throw for any input and MUST return either acceptance or a rejection with a reason code.
- **FR-007**: Outcomes MUST give every seat a 1-based place; tied seats share a place and the following place numbers are skipped; teammates share their team's place.
- **FR-008**: Events produced by resolution MUST each name their audience (everyone, or a list of seats), and only events addressed to a viewer may reach that viewer.
- **FR-009**: The engine MUST NOT depend on any game, and a game's rules MUST depend only on the engine (constitution III; enforced by 001's boundary check).
- **FR-010**: Each published rules version of a game MUST be identifiable as (game id, rules version) so that any stored match can be loaded with exactly the rules it was played under (constitution V).

**Match state machine**

- **FR-011**: The match state machine MUST be a pure function from (match state, one input, game definition) to (new match state, ordered list of effects), with no I/O and no clock reads; time MUST arrive inside inputs.
- **FR-012**: Inputs MUST cover: start of the match, a seat's submission (with step number and command id), a bot's answer for a seat, the passage of time, a seat's connection going down or up, resignation, reclaiming a seat, and cancelling the match.
- **FR-013**: Effects MUST cover: save a resolved step, save a leave, save a snapshot, send a message to one audience (a seat, the spectators or everyone), reply to a command, schedule a wake-up at an absolute time, ask a bot to act for a seat, finish with an outcome, and end without a result.
- **FR-014**: For every resolved step the save effect MUST precede every message sent for that step in the returned list (constitution V, write-ahead).
- **FR-015**: A snapshot effect MUST be emitted at the start of the match and every 25 resolved steps. A snapshot holds no open decision and no unresolved submission. Every saved step MUST carry each seat's durable record after the step (controller, bank, missed decisions, whether the player has acted, bot incidents), and every leave MUST be saved at once in its own record, so a restart loses nothing that decides placements.
- **FR-016**: Submissions MUST be rejected when they are for a step other than the current one (stale), from a seat not asked to act, from a seat not controlled by the submitting player, or after a reaction window has closed. A repeated command id MUST be acknowledged without being applied twice.
- **FR-017**: For simultaneous decisions, submissions MUST stay hidden from other seats until resolution; other seats may learn only which seats have submitted. Revisable decisions MUST accept replacement submissions until resolution.
- **FR-018**: A decision MUST resolve as soon as all required seats have acted (resolve-when-all) or the first valid action arrives (resolve-when-any), or at its deadline.
- **FR-019**: Clocks MUST support per-decision turn time, a time bank drawn on after turn time runs out, an increment added per decision, an optional per-decision override from the game, and an optional match cap after which the match stops and the game ranks the seats from the current state. All deadlines MUST be absolute times.
- **FR-020**: When a seat's turn time and bank are exhausted, the game's stand-in bot MUST answer that decision for the seat and the seat's missed-decision count MUST increase. The game's default action (a pass when the game gives none) is used only when a bot gives no usable answer (FR-026). (The stand-in, not the default action, plays the decision in which time ran out: decided by Mihailo on 2026-12-18, issue #7 question 6.)
- **FR-021**: A seat that misses a decision MUST be put on autopilot, which then acts for the seat as soon as each later decision arrives, using the game's stand-in bot. The player MUST be able to reclaim control (while connected) from the next decision on, not in the decision already open. A connected player who never answers is never forfeited: the stand-in plays on. (Both decided by Mihailo on 2026-12-18, issue #7.)
- **FR-022**: A seat MUST be handed to a bot permanently, and its player recorded as forfeited, after 2 consecutive missed decisions while disconnected (decisions acted on by autopilot count as missed) or after 3 continuous minutes disconnected. The missed-decision limit is checked when a miss is counted, not when a connection drops, so a short drop alone never forfeits a seat.
- **FR-023**: A seat whose player has submitted nothing by the deadline of that seat's first decision MUST be handed to a bot permanently, and the player recorded as a no-show; the match MUST continue.
- **FR-024**: A player who resigns, forfeits or no-shows MUST be placed below every player still in the match at that step; among leavers, earlier leavers MUST be placed below later leavers, and players who left in the same step (between the same two resolutions) share a place. With teams the rule applies to a team once all its human players have left; a player who leaves while a human teammate plays on keeps the team's place. The state machine MUST check this before emitting the finish effect. Sharing a place within a step and the team rule were decided by Mihailo on 2026-12-18 (issue #7).
- **FR-025**: When no human player remains in control of any seat (every human seat resigned, forfeited or no-showed), the match MUST end at once, without bots playing it out, and MUST finish with a result settled from the leave order: human seats are placed by leave step as in FR-024 (later leavers above earlier ones; seats that left in the same step share a place); seats that were bots from the start are placed above all leavers, in the game's order (its ranking of the current state). The match keeps its rated or unrated status, so leaving together cannot avoid a rating change.
- **FR-025a**: A match MUST end without a result only in these cases: it never started properly, defined as: the match was cancelled before its first step, or no human player submitted a single action of their own during the whole match (every human seat was a no-show; actions by autopilot or bots do not count); it was cancelled by an operator or by a server that cannot go on; or a rules function of the game failed (game fault). The reason MUST be recorded. A match cancelled by an operator or stopped by a game fault mid-match has no result and no rating change: decided by Mihailo on 2026-12-18 (issue #7).
- **FR-026**: Bots MUST receive only their seat's view and a time budget; a bot that exceeds its budget or returns a rejected action MUST be replaced for that decision by the default action, and the incident counted.
- **FR-027**: Players' views MUST never include the match seed or the full state while the match runs; a full ("omniscient") view MUST be available only after the match has ended.

**Reference game**

- **FR-028**: The reference game MUST support 2-8 seats and both variants (simultaneous and sequential bidding), hidden hands, scores that can tie, an option for teams whose scores are summed, at least two bots (one random-legal, one simple heuristic), and rules written in its own `RULES.md`.

**Property kit and simulator**

- **FR-029**: The property kit MUST check, for any game: determinism (same seed and actions give the same final-state hash), lossless JSON round trip of every state, with the object keys reordered before the match continues, snapshot-resume equals continuous play, termination within a game-declared maximum number of steps, valid placements, action-check robustness against generated malformed actions, bot actions never rejected, rules functions never changing their arguments (every argument is frozen deeply, so a write fails), and non-interference: for every seat and the spectator, a state and a game-supplied variant of it that differs only in what that viewer must not see give identical views and decisions, and, when the game says the difference stays hidden through the next step, identical events and views after that step. For games that declare which parts of their view are publicly generated, it MUST also check public-seed independence: with the public seed held fixed and the match seed varied, those parts are identical.
- **FR-030**: Every property failure MUST report the game, options, seat count, seed and step, and MUST be reproducible from that report.
- **FR-031**: The simulator MUST run any registered game through the same match state machine used in live play, for a chosen seat count, options, match count and starting seed; print summary statistics and per-match final-state hashes; and exit with failure on any property failure.
- **FR-032**: The simulator MUST run on both supported runtimes and give identical hashes for identical arguments.
- **FR-033**: Automated checks MUST run 100 simulated matches per seat count per variant of every registered game on every proposed change, and 10,000 nightly.

**Contract check against Lanternreach**

- **FR-034**: The existing Lanternreach rules core MUST be wrapped as a prototype game definition without changing its rules, and run through the simulator and property kit; every contract gap found MUST be recorded with the additive change that resolves it.

**Clients without the rules**

- **FR-035**: A client MUST be able to play a match without embedding the game's rules: the server validates every action and returns reason codes, and the per-seat views and events MUST carry everything needed to draw and animate a round. A client written in a language that cannot run the rules loses only local previews. Reason: a later native client may be a rewrite in another framework and language.

### Key Entities *(include if feature involves data)*

- **Game definition**: one game at one rules version; the contract a game implements.
- **Game entry**: what the registry holds for one game at one rules version: the definition, its bots and the name of the stand-in bot.
- **Match configuration**: engine protocol version, game and rules version, seats (with teams, and whether each is a human or which bot), options, clock preset, match seed, stand-in bot and host settings.
- **Decision**: which seats must act now, how the decision resolves (all or any), whether submissions may be revised, and its time limit.
- **Match host state**: lifecycle phase, current step, game state, per-seat controller (human, autopilot, bot), connection, clock bank, missed decisions, the open decision with its unresolved submissions, leaves.
- **Step**: one resolved batch of actions with its step number, who acted how, and every seat's durable record after it; the replay of a match is its configuration plus its ordered steps.
- **Leave record**: a seat whose player left, how (resigned, forfeited, no-show), the number of steps resolved at that moment, and the time. Saved at once; it decides final placements.
- **Snapshot**: the match host state at a step, without an open decision, used to resume.
- **Outcome**: places for every seat, ties allowed, and the game's reason. How the host ended the match (played to the end, match cap, everyone left) is recorded beside it.
- **Simulation run**: game, options, seat count, match count, seed, runtime, statistics and per-match hashes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M1 acceptance check): 10,000 simulated reference-game matches pass the determinism, round-trip, non-interference and termination properties on both supported runtimes, with identical final-state hashes on both.
- **SC-002**: Each lifecycle path in User Story 2 (bank time, timeout default, autopilot, reclaim, forfeit by missed decisions, forfeit by time, no-show, resign, all humans gone settled from leave order, every human a no-show ending without result, match cap) has at least one scripted test; 100% of them pass.
- **SC-003**: 100% of deliberately broken game copies (one per property) are caught by the property kit.
- **SC-004**: Any reported failure is reproduced by its printed command on the first try in 100% of cases.
- **SC-005**: The per-change simulation run (100 matches per seat count per variant) finishes in under 5 minutes per runtime on the automated checks.
- **SC-006**: 100 Lanternreach matches pass the property kit through the prototype wrapper, and the contract-fit note lists every adaptation.
- **SC-007**: A new game author can write a minimal game against the contract and see it pass the property kit by following the quickstart, without reading engine source code.
- **SC-008**: The engine package has no third-party runtime dependencies.

## Assumptions

- The engine contract and the match state machine are written by the project lead (constitution, Development Workflow). Version 1 of both was published in `contracts/` on 2026-12-17; later changes are additive.
- The lobby before a match starts (who sits where, bot choices, start button) is handled by 004, which hands the state machine a full seat list at start; the state machine starts at the countdown.
- The no-show rule uses the seat's first decision deadline. Live play (004) may give the first decision a longer deadline than later ones; the state machine takes that from the clock preset.
- A no-show or forfeit is recorded on the seat; whether and how it affects ratings is decided by 005 (competitive play).
- The forfeit limits (2 missed decisions, 3 minutes) and the snapshot interval (25 steps) are starting values; they are configuration, not hard-coded game rules.
- Bots in the reference game are deliberately simple; bot quality is not a goal of this feature.
- Lanternreach's rules, numbers and tuning are owned by its game feature (008) and `games/conquest/RULES.md`; this feature does not change them.
