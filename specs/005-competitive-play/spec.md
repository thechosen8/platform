# Feature Specification: Competitive Play

**Feature Branch**: `005-competitive-play` (folder created directly; no git branch)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M4: matchmaking queues (seat count widening from 8 down to 3 over time, bots after a wait), idempotent match settlement, multiplayer ratings shown as one Elo-style number with a provisional state, match history, replays, leaderboards. Ranked play is solo queue only; rated matches need at least 3 humans; guests are unrated."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Every finished match is settled exactly once (Priority: P1)

When a match ends, the platform records each seat's final place and, for a rated match, changes each human player's rating. A player who refreshes the page, loses the connection at the final moment, or plays on a server that restarts during settlement sees the same single result and the same single rating change as everyone else at the table.

**Why this priority**: Ratings, history, leaderboards and badges all read from settled results. If a result can be lost or counted twice, nothing built on top of it can be trusted (constitution principle V).

**Independent Test**: Finish a match between scripted players, trigger settlement several times in parallel and once more after forcing the server to stop right after the result was stored. Check that the match has exactly one stored result and each player exactly one rating change.

**Acceptance Scenarios**:

1. **Given** a running rated match whose last step has just resolved, **When** settlement runs, **Then** the match is marked finished, every seat has a stored place, and every rated human has exactly one rating change.
2. **Given** a match that has already been settled, **When** settlement is triggered again (retry, duplicate message or second server), **Then** nothing changes and no second rating change is recorded.
3. **Given** settlement is interrupted after the result was stored but before downstream work (badges, notifications, leaderboard refresh) ran, **When** the server restarts, **Then** the downstream work runs once and the result is unchanged.
4. **Given** settlement is interrupted before the result was stored, **When** the server restarts, **Then** settlement runs again from the start and produces exactly one result.

---

### User Story 2 - A rating a player can understand (Priority: P1)

A verified player finishes rated matches and sees one rating number on their profile and after each match, with the change ("+14") next to it. A new player's number is marked as provisional ("1500?") until the platform has seen enough matches to trust it.

Background in player terms: the familiar Elo rating compares two players at a time. A table here has 3 to 8 players who finish in a full order (1st to 8th, with ties), so the platform uses a rating method built for many-player results. It keeps, for each player, an estimate of skill and of how sure it is about that estimate. Players see a single number on the familiar Elo-like scale (new players start at 1500); finishing above players rated higher than you raises it more, finishing below players rated lower lowers it more. While the platform is still unsure, the number carries a provisional mark and moves faster.

**Why this priority**: The rating is the reason to play ranked; without it the queue is only a lobby.

**Independent Test**: Settle a sequence of scripted rated matches for a fresh account and check that the shown number starts at 1500 with the provisional mark, moves by the amounts the rating method gives, and loses the mark once the calibrated certainty is reached.

**Acceptance Scenarios**:

1. **Given** a verified player with no rated matches, **When** they view their profile, **Then** they see the starting rating with the provisional mark.
2. **Given** a rated match with 5 humans and 3 bots, **When** it is settled, **Then** only the 5 humans' ratings change, computed from their places relative to each other (bots are ignored and the human places are closed up).
3. **Given** two players who tied for a place, **When** the match is settled, **Then** the rating method treats them as tied (neither is counted as beating the other).
4. **Given** the provisional threshold has been reached, **When** the player's next rating is shown, **Then** the provisional mark is gone.
5. **Given** any finished rated match, **When** a player opens the match page, **Then** they see each human's rating before and after the match.

---

### User Story 3 - Find a ranked table alone (Priority: P1)

A verified player picks a game and its ranked queue and presses "Play". The platform first tries to fill a table with 8 people of similar rating. The longer the player waits, the fewer humans it requires (down to 3) and the wider the rating range it accepts. When a table starts, empty seats are taken by bots. The player sees how long they have waited and can leave the queue at any moment.

**Why this priority**: 8-seat tables are hard to fill on a young platform; without a queue that relaxes over time nobody gets a rated match.

**Independent Test**: Put scripted verified players into the ranked queue in different numbers and at different times and check which tables form, when, and with how many bots.

**Acceptance Scenarios**:

1. **Given** 8 verified players of similar rating join within a few seconds, **When** the matchmaker runs, **Then** one rated table of 8 humans forms.
2. **Given** 4 verified players wait, **When** the wait passes the point where 4 humans are accepted, **Then** a rated table forms with 4 humans and 4 bots.
3. **Given** only 2 verified players are waiting, **When** any amount of time passes, **Then** no rated table forms, and both players are told that more players are needed and offered the casual queue.
4. **Given** a player is in the queue, **When** they leave the queue or close the site, **Then** they are removed and not placed into a table.
5. **Given** a guest or an unverified account, **When** they try to join a ranked queue, **Then** they are refused with a message explaining how to verify.
6. **Given** a player already in a match or already queued, **When** they try to join a queue again, **Then** the second join is refused.

---

### User Story 4 - Casual queue for everyone, including guests (Priority: P2)

Any visitor, including a guest, can join the casual queue of a game. Casual tables form the same way but start with bots after a short wait even with a single human, and they never change ratings.

**Why this priority**: Guests must be able to play against people without touching ratings; without it, new visitors only see bot rooms.

**Independent Test**: A single guest joins the casual queue and is seated with bots after the wait; the finished match shows no rating change and appears in the guest's history.

**Acceptance Scenarios**:

1. **Given** one guest in the casual queue, **When** the casual wait has passed, **Then** a table starts with the guest and bots in all other seats.
2. **Given** a finished casual match, **When** it is settled, **Then** places are stored and no rating changes.

---

### User Story 5 - Match history and replays (Priority: P2)

A player opens their profile and sees a list of their finished matches (game, date, place, number of humans, rating change). Opening a match shows the full result and a replay that can be played, paused, stepped and scrubbed from the first step to the last. In the replay everything is visible, including what was hidden during play.

**Why this priority**: Players learn and settle arguments with replays, and the replay requirement proves every result can be reproduced.

**Independent Test**: Finish matches of every available game and rules version, then open each replay and check that it reaches exactly the stored final result.

**Acceptance Scenarios**:

1. **Given** a finished match, **When** anyone allowed to see it opens its replay, **Then** the replay runs from the start to the stored final result without error and the final places match the stored places.
2. **Given** a match played under an older rules version, **When** its replay is opened after the game has been updated, **Then** it still replays under the rules version it was played with.
3. **Given** a match still running, **When** someone asks for its replay, **Then** they are refused (the replay is available only after the end).
4. **Given** a player's profile, **When** it is opened with scripting disabled, **Then** the match history list still shows.

---

### User Story 6 - Leaderboards (Priority: P3)

Anyone can open a game's leaderboard and see the top established players: rank, name, rating and number of rated matches. Players with a provisional rating or no recent rated match are not listed. A signed-in player also sees their own position.

**Why this priority**: Leaderboards give a public goal, but ratings and history are useful without them.

**Independent Test**: Seed ratings for a set of accounts (established, provisional, inactive) and check who appears and in which order.

**Acceptance Scenarios**:

1. **Given** established, provisional and inactive players, **When** the leaderboard is opened, **Then** only established players active within the activity window are listed.
2. **Given** a rating changes, **When** the leaderboard is reloaded after at most one refresh interval, **Then** the new rating is shown.
3. **Given** the leaderboard is opened with scripting disabled, **Then** it renders completely.

---

### User Story 7 - Recompute ratings from history (Priority: P3)

The operator can recompute every rating of a game from the stored match results, for example after fixing a bug in the rating code or changing the rating settings. Recomputing with unchanged settings reproduces the current ratings exactly.

**Why this priority**: It is the repair path for every rating problem and the proof that ratings are derived data (principle V). It is needed rarely.

**Independent Test**: Recompute a game's ratings under the current settings into a separate result set and compare it with the live ratings, value by value.

**Acceptance Scenarios**:

1. **Given** a history of settled rated matches, **When** a recompute runs with the current settings, **Then** every player's rating equals the live value exactly.
2. **Given** a recompute with new settings, **When** it is activated, **Then** the old rating history stays stored and can be restored.

### Edge Cases

- A player leaves mid-match and their seat is taken by a bot: the player is placed below every seat still playing at that moment and is rated at that place; the bot that continues the seat is not rated.
- No human is in control of any seat any more (every human has left or forfeited): the match ends at once and is settled from the leave order, later leavers placed above earlier ones; bots do not play it out, and it is not treated as a match without a result. A rated match stays rated, so leaving together cannot avoid a rating change.
- A seated player never makes a first move: the seat is handed to a bot so the other players continue (see 004); the absent player is treated like a leaver and placed last.
- Fewer than 3 humans are seated when a ranked table would start (someone left the queue at the last moment): the table does not start as rated; the remaining players return to the front of the queue.
- Two queued accounts must not share a table under the separation rules supplied by 007 (until 007 exists, only "different accounts" is checked).
- Every human at a rated table ties for first place: ratings change only by the certainty update; nobody gains or loses from the result order.
- A player is under a rating freeze (007): the match is still settled and stored; their rating does not change, and other players' changes are computed as if the frozen player played normally.
- The game publishes a new rules version while matches are running: those matches finish and replay under the version they started with.
- Settlement starts while a downstream consumer is down: results are stored; badges, notifications and leaderboard refreshes catch up when it returns.
- Moderators remove the results of an account that played automatically (007): every rating in the pool is recomputed from that account's first rated match onward as if its seats had been bots; players who met it see their corrected rating and history.
- A player is queued in two browser tabs: one queue entry exists; both tabs show the same state.
- A player who deleted their account: their matches stay (settlement must stay recomputable), but every view of history, ratings and leaderboards shows a deleted player and never their user id or handle (003 ruling on PR #47, 2026-12-17).

## Requirements *(mandatory)*

### Functional Requirements

**Queues and matchmaking**

- **FR-001**: The platform MUST offer, per game and rating pool, a ranked queue for verified accounts and a casual queue open to everyone including guests.
- **FR-002**: Ranked play MUST be solo queue only: players join individually; there are no parties and no rated private rooms.
- **FR-003**: The ranked matchmaker MUST start by requiring 8 humans per table and lower the required number of humans over time, never below 3, according to a configurable schedule.
- **FR-004**: The ranked matchmaker MUST prefer players with close ratings and widen the accepted rating range over waiting time according to a configurable schedule.
- **FR-005**: When a table starts with fewer humans than seats, bots MUST fill the empty seats.
- **FR-006**: The casual matchmaker MUST start a table with bots in all empty seats once the casual wait has passed, even with one human.
- **FR-007**: A player MUST be in at most one queue and at most one running match at a time.
- **FR-008**: A queued player MUST see their waiting time and the current requirement (for example "looking for 6 or more players"), and MUST be able to leave the queue at any time; leaving or disconnecting for longer than a short grace period removes the entry.
- **FR-009**: The matchmaker MUST apply a separation check that keeps listed pairs of accounts out of the same rated table. 007 supplies the pairs; until then the check only ensures distinct accounts.
- **FR-010**: A ranked queue MUST refuse guests and unverified accounts with an explanation of how to qualify.

**Rated status**

- **FR-011**: A match MUST be rated only if it came from a ranked queue and at least 3 verified human players were seated when it started. The rated status MUST be fixed at start and shown to the players before the first move.
- **FR-012**: Casual matches, private-room matches (004) and matches with guests in rated seats MUST NOT change ratings.

**Settlement**

- **FR-013**: When a match ends, the platform MUST store, in one all-or-nothing step: the match as finished, each seat's place, each seat's game facts, each rated player's rating change, and one "match settled" event for downstream consumers.
- **FR-014**: Settlement MUST be idempotent: any number of retries, duplicates or crashes MUST leave exactly one stored result per match and exactly one rating change per rated player per rating method version.
- **FR-015**: A player who left or forfeited MUST be placed below every seat still playing at the moment they left, as decided by the match host (002/004); settlement MUST rate that player at that place and MUST NOT rate the bot that continued the seat.
- **FR-015a**: When no human controls any seat of a running match, the match MUST end at once (002/004) and settlement MUST place the humans by leave order, a later leaver above an earlier one (humans who left at the same step share the place), with no further play by bots. Such a match MUST be settled like any finished match, MUST keep the rated status fixed at its start, and MUST produce one rating change per rated human.
- **FR-016**: Downstream work (badges, notifications, leaderboard refresh, replay packaging) MUST be triggered only by the stored "match settled" event and MUST be safe to run more than once.

**Ratings**

- **FR-017**: Ratings MUST be kept per rating pool (a game together with its mode and pace), not per table size.
- **FR-018**: Ratings MUST be computed with a rating method designed for results of 3 to 8 ranked players with ties, which keeps a skill estimate and a certainty per player.
- **FR-019**: Each player MUST see one Elo-style rating number per pool, starting at 1500 for a new player, with the rating change after each rated match.
- **FR-020**: A rating MUST carry a provisional mark while the platform's certainty is below a threshold; the threshold MUST be calibrated from simulated rated matches and the evidence stored with the setting, not chosen by hand.
- **FR-021**: For a rated match, bots MUST be removed from the result and the human places closed up (for example places 1, 3, 4 among humans become 1, 2, 3) before ratings are computed; ties MUST stay ties.
- **FR-022**: Every rating change MUST be stored with the values before and after and the rating method version that produced it.
- **FR-023**: The operator MUST be able to recompute all ratings of a pool from stored match results under a chosen rating method version; with unchanged settings the result MUST equal the live ratings exactly, and previous versions MUST stay stored.
- **FR-023a**: A recompute MUST support excluding accounts (for example an account found by moderators to play automatically, 007): in every rated match of an excluded account, its seat is treated as a bot, the other humans' places are closed up, and a match left with fewer than 3 rated humans changes no rating. Every player the excluded account met MUST receive the corrected rating. Removing an account from the exclusion list and recomputing MUST restore the previous ratings exactly.
- **FR-010a**: A ranked queue MUST also refuse an account that 007 requires to pass a human check, until the check is passed, with a link to the check.

**History and replays**

- **FR-024**: Every player MUST have a match history listing each finished match with game, date, place, number of humans and bots, rated or not, and rating change.
- **FR-025**: Every finished match MUST have a replay that reproduces the match step by step from its stored inputs under the rules version it was played with and ends in exactly the stored result.
- **FR-026**: A replay MUST show the full match, including information that was hidden from players during play, and MUST be unavailable while the match runs.
- **FR-027**: The replay viewer MUST allow play, pause, step forward and back, and jumping to any step.
- **FR-028**: Rated and casual match pages and replays MUST be viewable by anyone; private-room matches MUST be viewable only by their participants.
- **FR-029**: Profile history and match pages MUST render without client-side scripting; the replay viewer may require it.

**Leaderboards**

- **FR-030**: Each rating pool MUST have a public leaderboard of established players (not provisional, at least a minimum number of rated matches, and at least one rated match within the activity window).
- **FR-031**: Leaderboards MUST be ordered by the cautious estimate (the rating minus its uncertainty), so steady performers rank above lucky streaks; the rating shown to players stays the usual number. A player with a slightly lower shown rating can therefore stand above one with a higher one. Decided by Mihailo on 2026-12-18.
- **FR-032**: A leaderboard MUST reflect rating changes within one refresh interval (60 seconds by default) and MUST render without client-side scripting.
- **FR-033**: The platform MUST keep a weekly snapshot of each leaderboard so past standings can be shown.

### Key Entities

- **Queue entry**: one player waiting in one queue; has the pool, the time joined, the player's rating at joining and the current requirement.
- **Rating pool**: a game with its mode and pace (for example Lanternreach, free-for-all, standard pace); ratings and leaderboards exist per pool.
- **Rating**: one player's current skill estimate, certainty, shown number and match count in one pool.
- **Rating change**: one player's rating before and after one match under one rating method version.
- **Match result**: the finished match with its rules version, seed, rated status, end reason and each seat's place, controller at the end and facts.
- **Replay**: the stored inputs of a finished match (seed, rules version, every step's actions) from which every state can be rebuilt.
- **Leaderboard snapshot**: the ordered list of a pool's established players at one point in time.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M4 acceptance): In a fault-injection run where settlement is triggered twice per match and the server is killed immediately after the result is stored, every player of every match has exactly one rating change, and every finished match replays to its stored result.
- **SC-002**: Recomputing all ratings of a pool from stored results with unchanged settings reproduces every live rating exactly (zero differences across the whole pool).
- **SC-003**: With 8 or more eligible players queued at similar ratings, a full 8-human table forms within 30 seconds in 95% of attempts in a load simulation.
- **SC-004**: With 3 to 7 eligible players queued, a rated table forms no later than the end of the widening schedule (at most 2 minutes by default).
- **SC-005**: A guest in the casual queue is seated within the casual wait plus 5 seconds in 99% of attempts.
- **SC-006**: A player sees their new rating within 5 seconds of the end of a rated match.
- **SC-007**: In simulated populations with known true skill, at least 80% of players whose rating has lost its provisional mark are within 150 rating points of their long-run rating (the calibration target behind FR-020).
- **SC-008**: In a usability check, at least 8 of 10 test players correctly explain, after reading the rating help text, why their rating went up or down after a sample match.
- **SC-009**: 100% of matches in the nightly golden-replay set replay to their stored result under every retained rules version.

## Assumptions

- Accounts, verification and guest sessions come from 003; matches, bots in seats, leaving, forfeit and the "never made a first move" rule come from 004 and 002; the engine's placements (1-based, ties shared) come from 002.
- A no-show (a seat that never made a first move) in a rated match is rated as a leaver at last place. This discourages queue dodging; the owner may prefer to leave no-shows unrated.
- Default schedules (starting values, tuned in operation): required humans drop by one every 10 seconds from 8 to 3; the rating range starts at ±150 shown points and widens by 50 every 10 seconds; the casual wait is 30 seconds.
- The numbers in SC-003, SC-004 and SC-007 (30 seconds, 2 minutes, 80% within 150 points) are proposed targets, not inputs from the owner; they are tuned together with the schedules above.
- One pace per game at launch, so one rating pool per game and mode.
- The activity window for leaderboards is 30 days and the minimum is 10 rated matches; both are starting values to calibrate together with the provisional threshold.
- Replays are built from stored inputs and the frozen rules version, not from recorded video or full state dumps.
- No seasons, tournaments, rating decay or rated private rooms at launch.
- Rating freezes and separation pairs come from 007; until 007 ships, the hooks exist and do nothing.
