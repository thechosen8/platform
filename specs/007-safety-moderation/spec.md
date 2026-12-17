# Feature Specification: Safety and Moderation

**Feature Branch**: `007-safety-moderation` (folder created directly; no git branch)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M6: rate limits, reports, a moderation panel with logged actions, multi-account and collusion signals for 8-player free-for-all, chat safety minimum, privacy and terms pages, the load and soak targets, the fallback switch from Bun to Node." Added 2026-12-17: "prevent automated play (botting) in rated matches as far as possible."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Report a player and see it handled (Priority: P1)

A player who sees abuse in chat, a suspicious name or odd play presses "Report" next to the message, on the profile or in the match's player list, picks a reason and optionally adds a note. The platform keeps a copy of what was visible at that moment (the message and the messages around it, the name, or the match), so the evidence survives edits and deletions. The reporter is told the report was received and later that it was reviewed.

**Why this priority**: Reporting is required before any public chat can open (constitution principle VIII) and is the input to every moderation action.

**Independent Test**: Submit reports from each place, then delete the reported message and rename the reported account; a moderator still sees the original evidence and the reporter receives both notices.

**Acceptance Scenarios**:

1. **Given** a chat message, **When** a player reports it, **Then** the report stores the message, up to 10 messages before and after it, and the sender's name at that time.
2. **Given** a player reported the same message before, **When** they report it again, **Then** the second report is refused as a duplicate.
3. **Given** a player has sent 10 reports today, **When** they send another, **Then** it is refused until the next day.
4. **Given** a moderator closes the report, **When** the reporter looks at their notifications, **Then** they see that it was reviewed (without details of any action taken).

---

### User Story 2 - Moderators act, and every action is logged (Priority: P1)

A moderator opens the moderation panel, works through a queue of open reports and flags, sees the evidence and the target's history (earlier reports and actions), and takes an action: warn, mute for a period, chat ban, rating freeze, ban, hide a message, reset a name or close without action. Every action records who did it, when, why and which report it came from. The affected player is told what happened and until when.

**Why this priority**: Reports without actions protect nobody; logged actions make moderation accountable and reversible.

**Independent Test**: A moderator takes each action on a test account; the account experiences the effect; the action log lists each one with moderator, reason and expiry; an expired mute lifts on time; a reversal is also logged.

**Acceptance Scenarios**:

1. **Given** an open report, **When** a moderator mutes the target for 24 hours, **Then** the target cannot send chat messages for 24 hours, sees when it ends, and the log shows the action.
2. **Given** a ban, **When** the banned player tries to sign in or keeps an open connection, **Then** their sessions end and sign-in is refused with the end date, if any.
3. **Given** a rating freeze, **When** the player finishes rated matches, **Then** their rating does not change until the freeze is lifted (005).
4. **Given** a non-moderator account, **When** it requests the panel or any moderation action, **Then** it is refused.
5. **Given** any action, **When** someone tries to edit or delete it from the log, **Then** it is impossible; corrections are new log entries.

---

### User Story 3 - Chat safety minimum (Priority: P1)

Chat on the platform has a floor of protection from the first day: a word filter masks listed terms, every message has a report button, blocks hide a user everywhere (006), guests can only send fixed phrases, accounts can write freely only after finishing their first match, and moderators can mute, chat-ban and hide messages.

**Why this priority**: Together with US1 and US2 this is the condition for opening public chat.

**Independent Test**: With a fresh account, a guest, a muted account and a listed word, try to chat in each chat kind; each limit applies.

**Acceptance Scenarios**:

1. **Given** a message containing a listed term, **When** it is sent, **Then** recipients see the term masked.
2. **Given** a new account that has not finished a match, **When** it tries to type a message, **Then** it is told chat opens after the first finished match.
3. **Given** a guest, **When** it opens chat, **Then** only quick phrases are offered.

---

### User Story 4 - Limits against flooding and scripted abuse (Priority: P2)

The platform limits how often anyone can sign in, create guests, send commands, chat, report and join queues. A player who hits a limit gets a clear message with how long to wait; normal play never hits a limit.

**Why this priority**: Protects players and the one small server from floods; needed before public launch.

**Independent Test**: A script exceeds each limit and is refused with a wait time; a recorded normal session replayed at real speed is never refused.

**Acceptance Scenarios**:

1. **Given** 5 failed sign-ins in a minute for one account or address, **When** a sixth is tried, **Then** it is refused with a wait time.
2. **Given** a player sends chat faster than allowed, **When** the limit is reached, **Then** the extra message is refused and the player sees when they can write again.
3. **Given** a full 16-round match of normal play, **When** replayed through the limits, **Then** no command is refused.

---

### User Story 5 - Multi-account and collusion signals (Priority: P2)

In an 8-player free-for-all, two accounts controlled by one person, or two friends secretly helping each other, distort results for six others. The platform keeps two accounts that share a network or device out of the same rated table, and it watches pairs of players who meet often: how often they avoid attacking each other compared with what is normal, and how their finishing places move together. Suspicious pairs appear in the moderators' queue with the numbers behind the flag; moderators decide, and can freeze ratings while they look.

**Why this priority**: Ranked free-for-all is only meaningful if teaming is rare; but the signals are inputs for people, not automatic punishments, so they come after the moderation basics.

**Independent Test**: In simulation, inject colluding pairs (bots that never attack each other and feed each other territory) and shared-device pairs among honest bots; check that the separation rule keeps shared-device pairs apart and that colluding pairs are flagged while honest pairs rarely are.

**Acceptance Scenarios**:

1. **Given** two verified accounts signed in from the same device, **When** both queue for ranked, **Then** they are never seated at the same rated table.
2. **Given** a pair that has played many rated matches together and never attacks each other, **When** the nightly analysis runs, **Then** the pair appears in the moderation queue with games together, expected vs. observed non-aggression and place correlation.
3. **Given** a flagged pair, **When** a moderator dismisses the flag, **Then** the decision is logged and the pair is not re-flagged unless the numbers worsen.

---

### User Story 6 - Privacy and terms pages (Priority: P2)

Anyone can read a privacy policy and terms of use from every page footer and from the sign-up form. Sign-up records which version of the terms the player accepted. When a page changes, players see a notice on their next visit.

**Why this priority**: Required before public launch, together with account deletion and data export (003).

**Independent Test**: Open both pages without signing in and without scripting; sign up and check the stored acceptance version; publish a new version and check the notice.

**Acceptance Scenarios**:

1. **Given** a visitor, **When** they open the footer links, **Then** both pages load without sign-in and without scripting.
2. **Given** a new version of the terms, **When** a signed-in player visits, **Then** they see a notice and must accept before playing rated matches again.

---

### User Story 7 - Automated play is unrewarding, detectable and reversible (Priority: P2)

Rated results only mean something if people play them. Some will try "botting": running a program that plays rated matches for them, or that tells them what to order move by move. The terms forbid both in rated matches. The platform's own bots are always labelled as bots and are never rated, so nobody needs a private bot to fill a table.

Honest limit: in a browser game this cannot be prevented completely. A program can do anything a person's browser does, and it has the same planning time per round as a person. The goal is to make automated play unrewarding, detectable and reversible, not impossible. The platform therefore adds friction (a human check at sign-up and again before rated play when something looks wrong), watches for signs that are hard for a program to hide over many decisions, shows those signs to moderators with the evidence, and can remove an automated account's results afterwards and correct the ratings of everyone it played against.

**Why this priority**: An undetected bot at the top of a leaderboard destroys trust in the rating for every player; but detection only works on top of verified accounts, reports and the moderation panel (US1, US2, US5), so it follows them.

**Independent Test**: In a staging environment, run (a) a scripted client that plays rated matches through the raw connection, (b) the game's strong reference bot driven through the real interface by browser automation, and (c) the closed-beta players; check which accounts are flagged, after how many matches, and that removing a flagged account's results recomputes the other players' ratings.

**Acceptance Scenarios**:

1. **Given** a client that sends rated orders without ever using the official interface, **When** it has played a few rated matches, **Then** it appears in the moderation queue with the interaction evidence and links to the replays.
2. **Given** a program playing through the real interface with orders that nearly always equal a strong reference bot's choice and lock-in times that do not depend on the position, **When** it has played enough rated matches for the comparison to be meaningful, **Then** it appears in the moderation queue with its agreement rate next to the rate of players of similar rating, and its timing figures.
3. **Given** an account whose signals have tripped, **When** it next tries to join the rated queue, **Then** it must pass a human check first; a person passes it in seconds and continues.
4. **Given** a moderator confirms automated play, **When** they remove the account's results, **Then** the account's rated matches are recomputed as if its seat had been a bot, every other player's rating is corrected, and the action and its effect are logged and reversible.
5. **Given** an account plays far beyond human limits (for example rated matches around the clock without a break), **When** the daily analysis runs, **Then** it is flagged with the activity figures.
6. **Given** any flag, **When** no moderator has acted, **Then** nothing happens to the account apart from the human check; no automatic freeze or ban.

---

### User Story 8 - Proven capacity and a way back to the fallback runtime (Priority: P3)

Before launch, the operator proves that one server of the planned size carries the target load with fast responses and without memory creep over hours, on both supported runtimes, and that switching the production server from the primary runtime to the fallback takes minutes, not a rewrite.

**Why this priority**: It is the M6 acceptance check; it changes no player-facing behaviour, but launching without it risks an outage at the first busy evening.

**Independent Test**: Run the load and soak scenario against a staging server of the target size on each runtime; perform the switch drill on staging with a stopwatch.

**Acceptance Scenarios**:

1. **Given** a staging server of the target size, **When** the load scenario runs, **Then** the latency target holds.
2. **Given** the 2-hour soak, **When** memory is compared between the first and the last 10 minutes, **Then** growth is under the limit on both runtimes.
3. **Given** production runs on the primary runtime, **When** the operator follows the switch runbook, **Then** production serves from the fallback runtime within 10 minutes, with running matches resumed.

### Edge Cases

- A report targets a moderator: it is routed to a different moderator; nobody can act on reports about themselves.
- A banned player's ongoing match: their seat is handed to a bot as for a leaver (004); they are placed as a leaver. If the ban leaves no human in control of any seat, the match ends at once and is settled from the leave order like any other such match (005); it stays rated.
- Several players of one rated table leave together, for example to avoid a loss: once no human controls any seat the match ends at once, the humans are placed by leave order (later leavers above earlier ones) and the match stays rated, so leaving together never avoids a rating change.
- A player reports themselves or a bot: refused.
- Shared networks (a household, a university, a mobile carrier): the separation rule uses network only together with other evidence (see FR-020), so whole carriers are not split apart.
- An account is deleted (003) while reports about it are open: the evidence snapshots and the action log are kept for the retention period, with the account shown as deleted.
- A player uses assistive technology (switch access, voice control, a screen reader) and produces unusual interaction patterns: interaction signals alone never flag an account; they count only together with other signals, and moderators see that the official interface was used.
- A strong, fast human agrees with the reference bot more often than peers: the agreement signal compares against players of similar rating and is evidence for a moderator, never a verdict; a flag with only one signal is shown as weak.
- A flagged account's results are removed after the players it met have played further rated matches: their ratings are recomputed from the first affected match onward, and every rating shown since changes accordingly (005).
- Two humans share one account in turns: not automated play; handled by the terms, not by these signals.
- A temporary action expires while the player is online: the effect lifts without reconnecting.
- A word in the filter list is part of an innocent word: matching works on whole words and listed variants only.
- The rate limiter's store is unavailable: limits fail closed for sign-in and guest creation, and fail open for in-match commands (so matches are not broken), and the operator is alerted.

## Requirements *(mandatory)*

### Functional Requirements

**Reports**

- **FR-001**: Players MUST be able to report a chat message, a profile (name or avatar), or a player's conduct in a specific match, choosing a reason from a fixed list and adding an optional note of up to 500 characters.
- **FR-002**: A report MUST store a snapshot of the reported content at the time of reporting (for a message: it and up to 10 messages on either side; for a profile: name and avatar; for a match: the match reference and the reporter's view of it).
- **FR-003**: Each player MUST be limited to one report per item and 10 reports per day; reports of oneself or of bots MUST be refused.
- **FR-004**: Reporters MUST be notified when their report is received and when it is closed, without being told the action taken.

**Moderation panel and actions**

- **FR-005**: Only accounts with the moderator or admin role MUST be able to open the panel or take actions; admins grant and remove the moderator role, and role changes are logged.
- **FR-006**: The panel MUST list open reports and flags, oldest first, grouped by target, with evidence, the target's earlier reports and actions, and match links.
- **FR-007**: Moderators MUST be able to warn, mute (with duration), chat-ban (with or without duration), freeze rating (per pool or all), ban (with or without duration), hide a message, reset a display name or avatar to a generated one, close a report without action, and reverse any of these.
- **FR-008**: Every action and reversal MUST be logged with target, moderator, action, reason, linked report or flag, time and expiry; the log MUST be append-only.
- **FR-009**: Moderators MUST NOT act on reports about themselves.
- **FR-010**: The affected player MUST be notified of warnings, mutes, chat bans, freezes and bans with the reason category and end time; a ban MUST end all their sessions within 10 seconds.
- **FR-011**: Timed actions MUST lift automatically at their expiry.

**Chat safety minimum**

- **FR-012**: A word filter MUST mask listed terms (whole words and listed variants) in all free-text chat before delivery; the list MUST be editable by admins without a deploy.
- **FR-013**: Every chat message shown to a player MUST offer a report action.
- **FR-014**: Accounts MUST NOT send free-text chat before they have finished at least one match; guests MUST be limited to quick phrases.
- **FR-015**: Lobby chat MUST open to the public only after FR-001 to FR-014 pass their checks (the switch defined in 006).

**Rate limits**

- **FR-016**: The platform MUST limit, at launch: sign-in attempts to 5 per minute per account and per network address; guest creation to 3 per hour per network address; match and home commands to a burst of 20 per second per connection; chat to 1 message per 1.5 seconds and 5 per 10 seconds per user; reports to 10 per day per user; queue joins to 10 per minute per user.
- **FR-017**: A refused request MUST tell the client how long to wait.
- **FR-018**: Normal play (a full match at normal pace with chat) MUST never hit a limit.

**Multi-account and collusion signals**

- **FR-019**: Rated play MUST require a verified account (003); guests are unrated.
- **FR-020**: The platform MUST record, per session, a one-way-hashed network prefix and a device identifier, and MUST keep two accounts out of the same rated table when they share a device identifier, or share a network prefix and were both seen on it within the last 30 days with overlapping sessions.
- **FR-021**: Games MUST be able to report, for each pair of seats, how much each acted against the other in a match; the platform MUST keep per-pair statistics over rated matches: games together, observed vs. expected mutual non-aggression, and correlation of finishing places.
- **FR-022**: Pairs whose statistics cross configurable thresholds after a minimum number of games together MUST appear in the moderation queue with the numbers that triggered the flag; flags MUST NOT apply any penalty by themselves.
- **FR-023**: Ranked free-for-all MUST stay solo-queue only, with no rated private rooms (005).

**Automated play**

- **FR-033**: The terms MUST forbid, in rated matches, playing through a program and receiving move-by-move advice from a program or another person; the platform's own bots MUST always be labelled as bots wherever a seat is shown and MUST never be rated (005).
- **FR-034**: The specification, the terms and the moderator guide MUST state that automated play cannot be prevented completely in a browser game; the platform's measures aim to make it unrewarding, detectable and reversible.
- **FR-035**: Sign-up MUST include a human check; the rated queue MUST require a fresh human check when any automated-play signal has tripped for the account since its last check. The check MUST be passable by keyboard and screen-reader users.
- **FR-036**: For each rated decision, the platform MUST record coarse evidence of how the orders were produced in the official interface: counts and timings of pointer and keyboard activity during planning, and the time from the start of planning to lock-in. It MUST NOT record content, positions on screen, keystroke identities or anything outside the match screen.
- **FR-037**: For each rated decision, the platform MUST obtain from the game, after the match has ended, an agreement score between the player's orders and the orders the game's strong reference bot would have given from the same position, and MUST aggregate the scores per player and game.
- **FR-038**: The platform MUST compute, per player, these signals: (a) rated orders sent without the interaction the official interface produces; (b) lock-in timing that is machine-regular or does not vary with the size of the decision; (c) agreement with the reference bot well above that of players of similar rating, over a minimum number of decisions; (d) activity beyond human limits (rated matches per day, unbroken hours of play); (e) shared devices or networks with accounts already flagged for automated play.
- **FR-039**: When a signal crosses its configurable threshold, the account MUST appear in the moderation queue as an automated-play flag showing every signal with its figures, the comparison group, and links to the replays of the matches concerned. Flags MUST NOT apply any penalty by themselves beyond requiring the human check (FR-035).
- **FR-040**: Moderators MUST be able to freeze the rating, ban, and remove the results of an account found to play automatically; removing results MUST recompute the affected rating pools as if the account's seats had been bots (005) and MUST be logged and reversible like every other action.
- **FR-041**: The privacy policy MUST disclose the interaction evidence of FR-036 and the agreement analysis of FR-037; this evidence MUST be kept for 90 days, or for the retention of a report or flag it belongs to (FR-029).
- **FR-042**: Thresholds MUST be tuned so that, among players who play normally, flags stay rare (SC-012); a flag based on a single signal MUST be shown to moderators as weak evidence.

**Privacy, terms and data**

- **FR-024**: A privacy policy and terms of use MUST be reachable from every page and from sign-up, readable without sign-in and without scripting, and versioned with dates.
- **FR-025**: Sign-up MUST record the accepted terms version; after a new version, a signed-in player MUST accept it before their next rated match.
- **FR-026**: The privacy policy MUST describe every category of personal data stored (account, sessions, hashed network and device signals, coarse interaction evidence and reference-bot agreement in rated matches, chat, reports, match history), why, and for how long, and MUST link to account deletion and data export (003).
- **FR-027**: The privacy policy and terms MUST state the minimum age for accounts decided under 003 FR-030 (the owner's decision is asked there once; its working default is at least 16), and the sign-up age check of 003 MUST be described in the privacy policy.
- **FR-028**: The privacy policy and data handling MUST satisfy [NEEDS CLARIFICATION: which jurisdictions' privacy law the operator must follow (for example EU GDPR, UK GDPR, others), which decides the legal bases, the contact for data requests and whether a representative is needed].
- **FR-029**: Reports, evidence snapshots and the action log MUST be kept for 1 year after closing, then deleted; hashed network and device signals for 90 days after last use.

**Capacity and runtime fallback**

- **FR-030**: One server with 4 virtual CPUs and 8 GB of memory MUST serve 2,000 concurrent connections and 250 concurrent 8-seat matches with 10-second rounds, with the time from a round's resolution to delivery to all players under 150 ms at the 99th percentile.
- **FR-031**: Under a 2-hour soak at the same load with 50 reconnects per second, memory use MUST grow by less than 10% between the first and last 10 minutes, on the primary and on the fallback runtime.
- **FR-032**: The operator MUST be able to switch production from the primary runtime to the fallback runtime, and back, by following a written runbook, within 10 minutes, with running matches resuming.

### Key Entities

- **Report**: who reported whom, about what (message, profile, match), reason, note, evidence snapshot, status (open, in review, closed) and outcome.
- **Moderation action**: target, moderator, action type, reason, linked report or flag, time, expiry, reversal link.
- **Role**: player, moderator or admin.
- **Session signal**: hashed network prefix and device id seen for a user, first and last seen.
- **Pair statistics**: two players, games together, observed and expected non-aggression, place correlation, flag state.
- **Policy version**: privacy or terms text with version and date; acceptances per user.
- **Word list**: masked terms and variants.
- **Decision evidence**: for one player and one rated decision, the coarse interaction counts and timings and, after the match, the agreement score with the reference bot.
- **Automated-play profile**: per player and game, the aggregated signals (a) to (e) with the comparison group and the number of decisions behind them.
- **Automated-play flag**: a moderation queue item with the signals that tripped, their figures and the replay links.
- **Human check**: a record that an account passed a human check, when and for what (sign-up or rated queue).
- **Result removal**: a moderation action that treats an account's seats as bots in rating recomputation; reversible.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M6 acceptance, load): A server with 4 virtual CPUs and 8 GB of memory carries 2,000 concurrent connections and 250 concurrent 8-seat matches with 10-second rounds, with resolution-to-delivery under 150 ms at the 99th percentile.
- **SC-002** (milestone M6 acceptance, soak): A 2-hour soak at that load with 50 reconnects per second shows memory growth under 10%, on both runtimes.
- **SC-003**: The runtime switch drill on staging completes in under 10 minutes, with every running match resuming.
- **SC-004**: 100% of moderation actions in a test run appear in the log with moderator, reason and time; no log entry can be changed.
- **SC-005**: In simulation with injected colluding pairs, at least 80% of colluding pairs with 20 or more rated games together are flagged, and fewer than 1% of honest pairs with 20 or more games together are flagged.
- **SC-006**: No pair of accounts sharing a device identifier is ever seated at the same rated table in a 10,000-match matchmaking simulation.
- **SC-007**: A recorded normal session of 16 rounds with chat, replayed at real speed, receives zero rate-limit refusals; scripted floods are refused within the first request over each limit.
- **SC-008**: A ban takes effect on all of the player's open connections within 10 seconds.
- **SC-009**: Moderators can reach a decision on a typical chat report in under 2 minutes from opening it (measured in a usability run with 20 sample reports).
- **SC-010**: A scripted client that plays rated matches through the raw connection, without the official interface, is flagged for automated play within its first 3 rated matches, in 10 out of 10 staging runs.
- **SC-011**: The game's strong reference bot, driven through the real interface by browser automation, is flagged by the agreement and timing signals together within 15 rated matches, in at least 9 out of 10 staging runs.
- **SC-012**: Over the closed beta, no player with at least 10 rated matches receives an automated-play flag supported by two or more signals, and at most 1 in 20 receives a single-signal flag.
- **SC-013**: Removing an automated account's results gives every other player exactly the ratings a full recompute with that account's seats treated as bots gives (zero differences), and undoing the removal restores the previous ratings exactly.
- **SC-014**: In a usability run, at least 9 of 10 people, including keyboard-only and screen-reader users, pass the human check in under 30 seconds.

## Assumptions

- Accounts, verification, sessions, generated avatars, account deletion and data export come from 003. The reviewed plan lists account deletion under M6; this spec treats it as delivered by 003 and makes it a launch gate here (FR-026 links to it). If 003 does not deliver it, it moves into this feature.
- Blocks, chat and the lobby switch come from 006; ratings, queues and the separation hook from 005; seats handed to bots from 004.
- The owner and people the owner appoints are the moderators; there is no community moderation or automated punishment at launch.
- Appeals are handled by email to a published contact address at launch; there is no in-app appeal flow.
- The word list starts with English terms; the owner adds the other languages the player base uses as reports show the need.
- Expected non-aggression for the collusion statistic comes from simulation of honest bots (008 for Lanternreach); thresholds are starting values tuned against SC-005.
- The load figures, soak figures and switch time come from the reviewed plan and the architecture draft. The load scenario's mix of human seats, bot seats and connection types is fixed in the plan and recorded with the results.
- The privacy and terms texts are drafted by the project and reviewed by a lawyer before public launch; this spec defines what they must cover, not their wording.
- The bounds in SC-010 to SC-012 are proposals for the owner, chosen as follows. SC-010: a client that never uses the interface produces no interaction evidence at all, which is unambiguous after one match; 3 matches leave room for a minimum-decisions rule that keeps a single reconnect glitch from flagging anyone. SC-011: a match gives one decision per round for each player, so 15 matches give a few hundred decisions, enough to separate an agreement rate near the reference bot's own from the spread of human players of similar rating, while a program can hide its timing better than its choices, hence "agreement and timing together". SC-012: the beta is small (spec 008 proposes at least 16 testers), so the bound is "no two-signal flag" plus a loose single-signal bound; it is re-checked on the first months of public play.
- The strong reference bot is supplied by the game (008 is building one for Lanternreach). A game without a reference bot has no agreement signal; the other signals still apply.
- Automated play outside rated matches (casual, private rooms against friends) is not forbidden and not analysed.
- Removed results do not revoke badges earned by other players; the automated account's own badges are removed with its results.
