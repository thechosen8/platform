# Feature Specification: Live Play (match connection, private rooms, bots, clocks, reconnect, spectators)

**Feature Branch**: `004-live-play` (feature folder only; no git branch was created for this spec)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M3: the match connection, private rooms with codes, bots filling seats, clocks, reconnect and resync, autopilot and forfeit, spectators with delay, in-match chat hook, the reference game playable in the browser."

## User Scenarios & Testing *(mandatory)*

The actors are **players** (guests or accounts, from 003), the **room host** (the player who created a private room), and **spectators**. The game used throughout is the reference game from 002; any game registered with the engine works the same way. Depends on 001 (stack), 002 (engine, match state machine, reference game) and 003 (identity).

All matches in this milestone are private and unrated; matchmaking, ratings and rated matches come in 005.

### User Story 1 - Play a private match with friends and bots (Priority: P1)

A player creates a private room for a game, picks the variant, the number of seats (2-8) and a pace, and gets a short room code and a link to share. Friends open the link or type the code and take seats. The host fills any empty seats with bots, clearly labelled as bots, and starts the match. Everyone plays in the browser: they see the board from their own seat, submit their moves, see who has already moved (never what), watch each round resolve, and see the final ranking at the end.

**Why this priority**: This is live play itself. Every other story in this feature makes this one robust.

**Independent Test**: Two browsers: one creates a room with 4 seats, the other joins by code, the host adds 2 bots and starts; both play the reference game to the final ranking.

**Acceptance Scenarios**:

1. **Given** a signed-in player or guest, **When** they create a room, **Then** they get a 6-character code and a link, and they are seated as host.
2. **Given** a room in its lobby, **When** someone opens its link or enters its code, **Then** they see the lobby and can take a free seat; **When** all seats are taken, **Then** they can only watch (if spectators are allowed).
3. **Given** a lobby with empty seats, **When** the host fills them with bots and starts, **Then** a short countdown runs and the match begins with every seat occupied by a player or a labelled bot.
4. **Given** a simultaneous decision, **When** a player submits, **Then** every other player sees that this player has moved, but not the move; **When** every seat has moved, **Then** the round resolves at once without waiting for the timer.
5. **Given** the match ends, **When** the final step is shown, **Then** every player sees the final ranking with ties shown as shared places.
6. **Given** a player in a room lobby, **When** the host removes them before the start, **Then** they are returned to the lobby view as a non-seated visitor and cannot retake a seat in that room.

---

### User Story 2 - Clocks everyone can trust (Priority: P2)

Each player sees how much time they and everyone else have left for the current decision, including any time bank. The countdown on every screen matches the server's deadline. When a player's time runs out, the game's stand-in bot moves for them in that decision, everyone sees that it happened, and the match moves on.

**Why this priority**: Simultaneous 8-seat play only works if nobody can stall the table and everyone sees the same deadline.

**Independent Test**: Start a match with a short pace, let one player's time run out, and check that every screen shows the same remaining time and that the stand-in's move is applied at the deadline.

**Acceptance Scenarios**:

1. **Given** a running decision, **When** players look at the clocks, **Then** the remaining time shown on each screen is within 0.5 seconds of the server's deadline.
2. **Given** a player's turn time and bank run out, **When** the deadline passes, **Then** the stand-in bot moves for that seat in this decision, and all players see a "timed out" mark on that seat. (Stand-in or the game's default move: open owner question 6 on issue #7; the stand-in applies until decided.)
3. **Given** a player whose device clock is wrong by minutes, **When** they play, **Then** their clocks are still correct.

---

### User Story 3 - Close the tab, come back, keep playing (Priority: P2)

A player who reloads the page, closes and reopens the tab, switches networks, or opens the match in a second tab is back in the match quickly, sees the current position and their own submitted move, and loses nothing they had already sent.

**Why this priority**: Part of the milestone's acceptance check. Phones drop connections constantly; without this, every network blip costs a seat.

**Independent Test**: Mid-match, close a player's tab, reopen the match link, and time how long until the current position is shown; check the previously submitted move is still there.

**Acceptance Scenarios**:

1. **Given** a player in a running match, **When** they close the tab and reopen the match link, **Then** the current position, clocks and their own submission for this round are shown within 2 seconds.
2. **Given** a player whose connection drops while sending a move, **When** the connection returns, **Then** the move is applied exactly once.
3. **Given** a player with the match open in two tabs, **When** they move in one, **Then** the other shows the same submission.
4. **Given** a player whose connection was gone through several resolved rounds, **When** it returns, **Then** they see the latest position directly, without replaying the missed rounds.

---

### User Story 4 - Absent players never stall the table (Priority: P3)

When a player stops responding, the match keeps going: after one missed decision their seat is played by autopilot, and they can take it back with one click when they return. A player who stays away too long, or never makes a first move, is replaced by a bot for the rest of the match and is placed below everyone still playing. A player can resign at any time. Everyone sees each seat's state (playing, autopilot, bot, left).

**Why this priority**: The behaviour is defined by 002; this story makes it visible and usable in the browser. Without it, one absent player ruins a match for seven others (constitution VIII).

**Independent Test**: In a 4-seat match, disconnect one player for two decisions and check autopilot then bot takeover; reconnect another player after one miss and reclaim the seat.

**Acceptance Scenarios**:

1. **Given** a player who missed a decision, **When** they return, **Then** they see that their seat is on autopilot and a "take back control" button; pressing it gives them control from the next decision.
2. **Given** a player disconnected for 2 decisions in a row or for 3 minutes, **When** the limit is reached, **Then** all players see the seat change to a bot, and the absent player, on return, sees that they forfeited and can watch but not play.
3. **Given** a player whose first decision ends without a move, **When** its deadline passes, **Then** a bot takes the seat and the match continues for everyone else.
4. **Given** a player who resigns, **When** they confirm, **Then** a bot takes their seat, they see their final placement, and they can leave or keep watching.
5. **Given** at least one player has made a move of their own, **When** the last player still in control of a seat leaves, **Then** the match ends at once (bots do not play it out) and the final ranking follows the leave order: later leavers above earlier ones (002 FR-025). A rated match stays rated.
6. **Given** no player ever made a move of their own (every player was a no-show), **When** the last seat is handed to a bot, **Then** the match ends without a result (002 FR-025a).

---

### User Story 5 - A server restart does not end matches (Priority: P3)

When the game server restarts in the middle of matches (a deployment or a crash), every running match resumes from where it was. Players see a brief "reconnecting" notice and then continue; no resolved round is lost, nobody is timed out because of the outage, and submitted moves are not lost.

**Why this priority**: Part of the milestone's acceptance check and the guarantee behind every later rated match (constitution V).

**Independent Test**: Kill the server process mid-round of a running match, start it again, and check that all players continue from the same round with their submitted moves intact.

**Acceptance Scenarios**:

1. **Given** a running match, **When** the server restarts, **Then** the match continues from its last resolved round after the server is back, and players reconnect without any action.
2. **Given** a decision that was open when the server went down, **When** the match resumes, **Then** the decision starts again with its full time, and never with less than 15 seconds.
3. **Given** a player had submitted a move for the current round before the restart, **When** the match resumes, **Then** that move is still counted.

---

### User Story 6 - Watch a match (Priority: P4)

Anyone with the room link can watch a match if the host allows spectators. Spectators see what any player could see publicly, never a player's hidden information, and in rated matches (from 005) they see it 2 rounds late so they cannot pass information to players. At the end of the match, anyone can see the full match, including what was hidden.

**Why this priority**: Spectating draws people in and makes the platform social, but play works without it.

**Independent Test**: Open a running match as a spectator and check that no seat's hidden information appears in anything the spectator receives; set a match to the rated delay and check the spectator lags by 2 rounds.

**Acceptance Scenarios**:

1. **Given** a private match with spectators allowed, **When** someone opens its link without a seat, **Then** they watch it live (no delay for private unrated matches).
2. **Given** a match flagged as rated, **When** a spectator watches, **Then** they see each round only after 2 more rounds have resolved; once the match ends, the remaining rounds and the result are shown to them at once.
3. **Given** any running match, **When** a spectator's received data is examined, **Then** it contains no player's hidden information and not the match seed.
4. **Given** the host turned spectators off, **When** someone without a seat opens the link, **Then** they are told the match is not open to spectators.

---

### User Story 7 - Talk during a match (Priority: P5)

Players in a match can send messages to the table, and spectators can talk among themselves in a separate channel that players do not see. At this milestone, messages are limited to [NEEDS CLARIFICATION: is free-text chat allowed in private rooms before blocking, reporting and moderation exist (006, 007), or only a fixed set of quick phrases such as "Good luck", "Well played", "One moment"? The constitution forbids public chat before moderation; whether private-room chat counts as public is the owner's call.].

**Why this priority**: The channel is a hook that 006 builds on; it is not needed to play.

**Independent Test**: Two players exchange messages during a match; a spectator's message is seen by spectators only.

**Acceptance Scenarios**:

1. **Given** a running match, **When** a player sends a message, **Then** every player in the match sees it within 1 second.
2. **Given** a spectator sends a message, **When** it is delivered, **Then** only spectators see it.
3. **Given** a guest, **When** they open the chat, **Then** they can use quick phrases only (constitution VIII; 003 FR-004).
4. **Given** a player sends more than 5 messages in 10 seconds, **When** the 6th arrives, **Then** it is refused with a "slow down" notice.

---

### Edge Cases

- The host leaves the lobby before starting: hosting passes to the player who joined earliest; if no player is left, the room closes.
- A lobby sits idle for 30 minutes: the room closes and its code becomes free again.
- Someone guesses room codes: code lookups are limited per player and per network address, and codes are long enough that guessing a live one is impractical.
- A player tries to join a room they were removed from: refused.
- The same account joins from two devices: both see the same seat; moves from either count; a move sent twice with the same command is applied once.
- A player's move arrives just after the round resolved: it is rejected as late and the player sees the new round.
- A very slow connection falls far behind: the player is sent the latest position instead of a backlog; a spectator who cannot keep up is disconnected and may reconnect.
- Messages larger than the allowed size, or malformed: rejected without affecting the match.
- A bot's turn takes too long: the default move is used (002).
- The server restarts during the countdown: the countdown restarts when the match resumes.

## Requirements *(mandatory)*

### Functional Requirements

**Rooms and lobby**

- **FR-001**: Players (guests or accounts) MUST be able to create a private room for a registered game, choosing the game's options (variant), the number of seats within the game's limits, a pace from the game's clock presets, and whether spectators are allowed (default: allowed).
- **FR-002**: Each room MUST get a 6-character code from an alphabet without look-alike characters, unique among open rooms, and a shareable link; codes MUST be free again once the room closes.
- **FR-003**: Room code lookups MUST be limited to 10 per minute per player and per network address.
- **FR-004**: Players MUST be able to join an open room by link or code and take a free seat; the host MUST be able to remove a player from the lobby (who then cannot retake a seat in that room), fill empty seats with bots of a chosen level, and start the match.
- **FR-005**: Bots MUST be labelled as bots by text or icon wherever seats are shown, not by colour alone.
- **FR-006**: If the host leaves the lobby, hosting MUST pass to the earliest-joined remaining player; a lobby with no players, or idle for 30 minutes, MUST close.
- **FR-007**: All matches created from private rooms in this milestone MUST be unrated.

**Match connection and play**

- **FR-008**: Each player, spectator and bot MUST receive only their own view of the match as defined by the game; no full state, other seats' pending moves or match seed may be sent to anyone while the match runs (constitution II).
- **FR-009**: Every move MUST be checked against the game's rules on the server before it is applied, and every command from a client MUST receive exactly one acceptance or one rejection with a reason.
- **FR-010**: Commands MUST carry an identifier; a command repeated with the same identifier MUST NOT be applied twice.
- **FR-011**: Moves for a round other than the current one MUST be rejected as stale.
- **FR-012**: During simultaneous decisions, players MUST be told which seats have submitted, never what.
- **FR-013**: Every resolved round MUST be stored durably before any player is told its result (constitution V).
- **FR-014**: The connection MUST only be accepted from origins on a configurable allow-list (the platform's own pages now; a later native client's origin, without code changes) and only for a signed-in identity (guest or account); messages larger than 16 KB MUST be rejected.
- **FR-014a**: The match connection, and the home connection when 006 adds it, MUST accept the session either as the browser cookie or as a session token (003 FR-032), so a native client, whether a rewrite in another framework or a shell around the web interface, can connect. Reason: native clients cannot rely on same-origin cookies. (As planned: the session is taken, in either form, by the request that issues a short-lived single-use ticket for the connection; contracts/realtime-protocol.md, section 2.)
- **FR-014b**: The realtime protocol and the HTTP interface MUST be a language-neutral contract: every message and payload MUST have a published machine-readable schema, generated from the protocol definitions, from which a client in another language can generate its types, and nothing in the protocol MAY depend on TypeScript-specific behaviour. Reason: a later native client may be written in another language.

**Clocks**

- **FR-015**: Clients MUST receive absolute deadlines together with the server's current time, and MUST display remaining time within 0.5 seconds of the server's deadline regardless of the device's clock setting.
- **FR-016**: Timeouts, default moves, autopilot, reclaim, forfeit, no-show and resignation MUST behave as defined in 002 (FR-019 to FR-025a there), and each change of a seat's state MUST be shown to all players and spectators.

**Reconnect and resync**

- **FR-017**: After reconnecting, opening a new tab or losing messages, a client MUST be able to request the full current view for its seat, including its own pending move and the clocks, and MUST receive it within 2 seconds of the page loading on a typical connection.
- **FR-018**: Clients MUST keep commands that have not been answered and resend them with the same identifiers after reconnecting; a client that had a move accepted for the current round MUST resend it if the resynchronised view shows no pending move.
- **FR-019**: Connections MUST be checked for liveness at least every 20 seconds and closed after 2 missed checks; clients MUST reconnect automatically with increasing, randomised delays between 0.5 and 10 seconds.
- **FR-020**: A connection that falls too far behind MUST be reset to a fresh full view (players) or closed (spectators), without affecting other connections.

**Recovery after restart**

- **FR-021**: After the game server restarts, every match that was running MUST resume from its last stored round. The open decision MUST start again with its full time, and never with less than 15 seconds, so no player loses a decision to the outage.
- **FR-022**: Moves submitted but not yet resolved MUST survive a server restart, or be recovered from the submitting clients through FR-018.
- **FR-023**: A room MUST be run by exactly one server process at a time; a running match whose process stops MUST be taken over by a restarted process.

**Spectators**

- **FR-024**: Spectators MUST receive only the game's spectator view and events addressed to everyone.
- **FR-025**: Spectator delay MUST be 2 resolved rounds for rated matches and none for private unrated matches; the delay MUST be configurable per match.
- **FR-026**: After a match ends, the match seed and the full ("omniscient") view of every round MUST become available to anyone who could see the match.

**In-match chat hook**

- **FR-027**: Each match MUST have a players' channel and a separate spectators' channel; players MUST NOT receive spectator messages.
- **FR-028**: Guests MUST be limited to quick phrases; messages MUST be limited to 1 per 1.5 seconds and 5 per 10 seconds per sender.
- **FR-029**: Chat content allowed at this milestone MUST be as decided in User Story 7.

**Reference game in the browser**

- **FR-030**: The reference game MUST be playable in the browser in both variants for 2-8 seats, on desktop and phone screens, with every action operable by keyboard, tap targets of at least 44 px on phones, seat identity shown by name and symbol as well as colour, and animations reduced when the device asks for reduced motion (constitution VIII).

### Key Entities *(include if feature involves data)*

- **Room**: a private lobby with a code, host, game, options, seat count, pace, spectator setting, removed players, and the match it starts.
- **Match**: one played game: configuration from 002, status, seed (secret until the end), current round, deadlines, which server process runs it.
- **Match seat**: who occupies a seat (player or bot), team, controller state, final placement, how the player left if they did.
- **Step**: one resolved round as stored by 002's state machine.
- **Snapshot**: the match host state at a round, used to resume after a restart.
- **Pending move**: a submitted, not yet resolved move, kept outside the server process so it survives a restart.
- **Chat message (ephemeral at this milestone)**: sender, channel (players or spectators), content, time.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M3 acceptance check, part 1): 8 independent browser sessions play a reference-game match from lobby to final ranking.
- **SC-002** (milestone M3 acceptance check, part 2): A player who closes and reopens the match tab sees the current position within 2 seconds.
- **SC-003** (milestone M3 acceptance check, part 3): A server restart in the middle of a match resumes that match, with no resolved round lost and no submitted move lost.
- **SC-004**: After the last move of a round is submitted, all 8 players see the result within 1 second in 95% of rounds.
- **SC-005**: In an automated inspection of everything sent to players and spectators over 100 matches, zero messages contain another seat's hidden information or the seed before the end.
- **SC-006**: Clocks on all screens agree with the server deadline to within 0.5 seconds.
- **SC-007**: No match in the automated tests stalls: every running match either reaches a final ranking or ends without result as specified.
- **SC-008**: A new player can create a room, add bots and start a match in under 1 minute without instructions.

## Assumptions

- At launch a single server process runs all matches; the design keeps a room-to-process directory so more processes can be added later without changing clients.
- "8 browsers" in the acceptance check means 8 independent browser sessions (separate cookies and identities); they may run as separate contexts of one browser process to fit the shared development machine.
- Pending moves are kept in the cache with an expiry; if the cache itself is lost, FR-018 recovers moves from connected clients.
- Chat messages at this milestone are not stored; persistent chat, blocking and reporting come in 006 and 007.
- Spectators in private rooms default to allowed; the host may turn them off before the start.
- Rated matches do not exist until 005; the 2-round spectator delay is implemented and tested now with a match flagged as rated in tests.
- The lobby (seating, bots, start) is handled here, and the finished seat list is handed to 002's state machine at start.
- The reference game is a test fixture, registered for tools and not offered to players (002). In development, in the tests and in the acceptance check a server setting admits it; on the live site a room can be made only for a game offered to players, so until Lanternreach is published (008) the live site has no game to make a room for. Whether the live site should offer the reference game in between is an open owner question on the feature's issue; the recommendation is no.
