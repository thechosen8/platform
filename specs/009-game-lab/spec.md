# Feature Specification: Game Lab

**Feature Branch**: `009-game-lab` (folder created directly; no git branch)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Could one of the features be for the community to use MCP to implement and propose future games?" Mihailo, 2026-12-17, approving the lead's proposal: a game kit that community members' coding agents connect to over MCP, proposals reviewed before they run anywhere the platform hosts, an unrated Game lab where approved proposals are played and voted on, and promotion of the best to full rated games.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Build a game with the kit (Priority: P1)

A community member who wants to make a game installs the game kit on their own computer and connects their coding agent (or uses the kit's commands directly). The kit sets up a new game from a template that already follows the engine contract: rules, at least one bot, an empty board for the browser and a rules text. While the member and their agent write the game, the kit answers questions about the contract, plays seeded bot-only matches and reports how balanced they are, runs the same property checks the platform's own games pass (the same seed gives the same match, no seat learns what it must not, every match ends), checks the game's text for names and terms from existing games, and plays a test match step by step so the member can watch it. Nothing needs the internet or an account until the member submits.

**Why this priority**: Without the kit nobody outside the team can build a game that fits the platform. It also serves the lead's own agents for future games.

**Independent Test**: On a computer with only the kit installed, set up a game from the template, change one rule, and run every kit check; each passes or fails with a message that names the rule broken and where.

**Acceptance Scenarios**:

1. **Given** the kit is installed, **When** a member asks it for a new game named "Tidepool" for 2 to 6 seats, **Then** it creates a game folder from the template whose rules, bot and checks pass as created.
2. **Given** a game whose rules read the clock or call a random function, **When** the member runs the checks, **Then** the determinism check fails and names the file and line.
3. **Given** a game whose view shows one seat another seat's hidden cards, **When** the member runs the checks, **Then** the hidden-information check fails and names the viewer and the step.
4. **Given** a game, **When** the member asks for 1,000 seeded bot matches, **Then** the kit reports seat win rates, match lengths, ties and matches that did not end, with the seed, so the run can be repeated exactly.
5. **Given** a game whose text uses a blocked name or term, **When** the originality check runs, **Then** it fails and names the word and the file.

---

### User Story 2 - Submit a proposal and get the automated result (Priority: P1)

A member whose game passes the kit's checks packages it as a proposal and submits it from their account. The platform runs the same checks again, plus a 10,000-match balance run, inside an isolated sandbox that has no network and fixed limits on time, memory and processor. The member sees the proposal's status and, when the run ends, a report: each check passed or failed with its reason, and the balance figures. A proposal that fails can be fixed and submitted again as a new version.

**Why this priority**: The automated gate is what makes untrusted code safe to look at and fair to judge. Nothing reaches a person's review, or a player, without passing it.

**Independent Test**: Submit one proposal that passes and ten hostile ones (an endless loop, a memory bomb, an attempt to reach the network, to read or write files, to start a process, a game that differs between two runs, a view that leaks, a match that never ends, a package far over the size limit, a package that hides code from the checks). The first gets a passing report; each hostile one is stopped and reported with its own reason, and nothing outside the sandbox is affected.

**Acceptance Scenarios**:

1. **Given** a verified account under its monthly limit, **When** it submits a proposal, **Then** the proposal is stored as version 1 with status "checking" and the member is told when results are ready.
2. **Given** a proposal whose rules loop forever, **When** the sandbox runs it, **Then** the run is stopped at the time limit and the report says which check ran out of time.
3. **Given** a proposal that tries to open a network connection, **When** the sandbox runs it, **Then** the attempt fails, the run is marked failed with that reason, and no connection leaves the sandbox.
4. **Given** a failed proposal, **When** the member submits a fixed version, **Then** it is checked as version 2 and version 1's report stays readable.
5. **Given** an account that has already submitted 3 proposals this month, **When** it submits a fourth, **Then** it is refused with the date it may submit again.

---

### User Story 3 - Review a proposal (Priority: P2)

A reviewer (the lead, or someone the owner names) opens a proposal that passed the automated checks. They see its rules text, its code, the check report, the balance figures and a replay of sample matches, and they judge what machines cannot: is it original, is it a real game rather than a copy with new names, is it fun enough to try, does it keep the platform's rules (rules pure and deterministic, only a seat's own view leaves a match, nothing in the game that the engine must know about). They approve it for the lab, ask for changes with reasons, or reject it with reasons. The member sees the decision and the reasons.

**Why this priority**: Originality and quality cannot be checked automatically, and the platform carries the legal risk of whatever it hosts.

**Independent Test**: Approve one proposal, ask changes on a second and reject a third; each member sees the right status and reasons, and only the approved one becomes playable in the lab.

**Acceptance Scenarios**:

1. **Given** a proposal whose automated run passed, **When** a reviewer approves it, **Then** it becomes a lab game and the member is told.
2. **Given** a reviewer asks for changes, **When** the member submits a new version, **Then** it goes through the automated checks again before it returns to review.
3. **Given** a proposal that failed its automated run, **When** a reviewer opens the review queue, **Then** that proposal is not in it.
4. **Given** a proposal that copies the rules of an existing commercial game under new names, **When** a reviewer rejects it as not original, **Then** the reason is recorded and shown to the member.

---

### User Story 4 - Play and judge lab games (Priority: P3)

Any signed-in player can open the Game lab, see the approved lab games with their creator's name, rules text and status, and start or join an unrated match against other players and the game's bots. Lab matches never change ratings, badges or leaderboards. After a match a player can rate the game and leave short written feedback for its creator. The creator sees the feedback and the totals.

**Why this priority**: Playtesting by real players is what tells a good game from one that only passes checks, but it needs safety and moderation in place first.

**Independent Test**: Approve a lab game, play matches of it with several accounts, rate and comment; ratings and badges are unchanged, and the creator sees every rating and comment.

**Acceptance Scenarios**:

1. **Given** an approved lab game, **When** a player starts a match of it, **Then** empty seats fill with the game's bots and the match runs to its end like any other match.
2. **Given** a finished lab match, **When** results are recorded, **Then** no rating, badge, leaderboard or rated history changes.
3. **Given** a player who finished a match of a lab game, **When** they rate it, **Then** one rating per player per game version counts, and a new rating replaces their old one.
4. **Given** a lab game whose rules fail during a match, **When** the failure happens, **Then** the match ends without a result, players are told, and the failure is recorded for the creator and the reviewers.

---

### User Story 5 - Promote a lab game to a full game (Priority: P3)

When a lab game has been played enough and players like it, the owner can promote it. Promotion freezes a rules version, records the balance run that supports it (10,000 matches, seed stated), registers it as a full game with its own ratings, and credits its creator on the game's page. Later rules changes follow the same rules as the platform's own games.

**Why this priority**: Promotion is the reward that makes contributing worthwhile, but it comes last because it needs a game that has proved itself.

**Independent Test**: Promote one lab game that meets the thresholds; it appears among the platform's games with rated play, its page credits the creator, and its rules version can no longer change.

**Acceptance Scenarios**:

1. **Given** a lab game that has met the promotion thresholds, **When** the owner promotes it, **Then** it becomes a rated game under a frozen rules version and its creator is credited on its page.
2. **Given** a lab game below the thresholds, **When** someone tries to promote it, **Then** promotion is refused and the missing thresholds are named.
3. **Given** a promoted game, **When** its creator proposes a rules change, **Then** it is a new proposal version that goes through the checks, review and a new balance run, and the frozen version stays playable until the new one is published.

---

### User Story 6 - Follow and manage my proposals (Priority: P2)

A member sees all their proposals in one place: each version, its status (checking, failed, waiting for review, changes asked, approved, rejected, withdrawn, in the lab, promoted), its reports and the reviewers' reasons. They can withdraw a proposal at any time before promotion; a withdrawn lab game stops being offered for new matches.

**Why this priority**: Members need to know where their work stands without asking anyone.

**Independent Test**: Take one proposal through every status; each change shows on the member's page with its date and, where one applies, its reason.

**Acceptance Scenarios**:

1. **Given** a member with proposals, **When** they open their proposals page, **Then** each proposal shows its versions and current status.
2. **Given** an approved lab game, **When** its creator withdraws it, **Then** no new match of it can start, matches already running finish, and it no longer appears in the lab.

### Edge Cases

- A proposal's package is larger than the limit, or holds files of a type the kit does not produce: refused at submission, before any check runs.
- A proposal imports anything other than the engine contract (a package from the internet, the platform's own code, a runtime built-in): the boundary check fails it.
- A proposal passes every check on the member's computer but fails in the sandbox (different speed, different limits): the sandbox's result is the one that counts, and the report says which limit was hit.
- Two runs of the same proposal give different results: the determinism check fails it, whatever the cause.
- A proposal's bot is so slow that a 10,000-match run cannot finish in the time limit: the run fails with that reason; the member may lower the bot's work or the match length.
- A proposal copies another member's proposal: reviewers can compare a proposal with earlier ones; the earlier submission is the original, and a copy is rejected.
- A lab game's rules text, names or board contain offensive content: it can be reported like any other content (feature 007) and taken down by a moderator, who records the reason.
- A lab game is found to leak hidden information in play although its checks passed: a reviewer suspends it at once; running matches end without a result and the creator is told.
- The creator's account is deleted: their lab games stop being offered; a promoted game stays, and its credit shows the name chosen at promotion unless the creator asked for it to be removed.
- A member submits a game that needs a feature the engine contract does not have: the proposal is rejected with the reason "needs an engine change", and the request can be raised as a separate proposal to the lead; the engine is never changed for one game.
- The sandbox is down or its queue is long: submissions are accepted and wait; the member sees their place in the queue.

## Requirements *(mandatory)*

### Functional Requirements

**The kit**

- **FR-001**: The game kit MUST run on a member's own computer, offline, and MUST offer its tools to any coding agent that speaks the Model Context Protocol, as well as by plain commands without an agent.
- **FR-002**: The kit MUST set up a new game from a template that follows the engine contract: rules, at least one bot, a browser board, a rules text and the game's registry entry, and the template MUST pass every kit check as created.
- **FR-003**: The kit MUST explain the engine contract on request, from the published contract text, so that its answers are the same as the contract.
- **FR-004**: The kit MUST run seeded bot-only matches (any count up to 10,000) and report seat win rates, match lengths, ties, matches that did not end and the seed, so that the same run gives the same report.
- **FR-005**: The kit MUST run the property checks the platform's own games pass: determinism (same seed, same match, on both supported runtimes), hidden information (no seat or spectator can tell apart states that differ only in what it must not see), termination (every match ends), and round-trip (a match's state can be stored and read back unchanged).
- **FR-006**: The kit MUST run the originality check (blocked names and terms) and the import-boundary check (a game's rules use only the engine contract; its bots use only its rules).
- **FR-007**: The kit MUST play a test match step by step, showing each seat's view and the events, so that a member can watch the game as its players would see it.
- **FR-008**: The kit MUST package a game as a proposal: one archive with a manifest naming the game, its version, seat counts, the kit version that checked it and the results of its last local checks.

**Submission and the automated gate**

- **FR-009**: Only verified accounts older than 30 days with no moderation action in the last 90 days MUST be able to submit proposals, and each account MUST be limited to 3 submissions a month, counting new versions of an existing proposal as submissions (Decision 3, Mihailo, 2026-12-18).
- **FR-010**: A submitted proposal MUST be stored unchanged, with its version number, its submitter and the time, and MUST never be changed afterwards; a fix is a new version.
- **FR-011**: The platform MUST never run proposal code on the servers that host live matches, accounts or data. Proposal code MUST run only in an isolated sandbox with no network access, no access to the platform's data or secrets, and fixed limits on run time, memory, processor and disk.
- **FR-012**: The sandbox MUST run every kit check again, plus a 10,000-match balance run, and MUST produce a report that says for each check whether it passed and, if not, why; a run stopped by a limit MUST say which limit.
- **FR-013**: The member MUST see their proposal's status while it waits and runs, and the report when the run ends.
- **FR-014**: A proposal MUST reach human review only after its automated run passed.

**Review**

- **FR-015**: Reviewers MUST be the lead or people the owner names; their decisions MUST be recorded with the reviewer, the time and the reasons.
- **FR-016**: A reviewer MUST be able to read a proposal's code, rules text, report and balance figures, and watch replays of sample matches from its balance run, without running the proposal's code outside the sandbox.
- **FR-017**: A reviewer MUST be able to approve a proposal for the lab, ask for changes, or reject it; asking for changes or rejecting MUST carry reasons the member can read.
- **FR-018**: Reviewers MUST judge originality: no name, map, term, art or rules text from an existing game, and no existing game's rules under new names. The decision and its reason MUST be recorded.
- **FR-019**: A reviewer MUST be able to suspend an approved lab game at once; running matches of it end without a result.

**The lab**

- **FR-020**: Approved proposals MUST be offered only in the Game lab, an area separate from the platform's full games, and MUST run on match servers set apart from those that host full games, with the same sandbox limits.
- **FR-021**: Lab matches MUST NOT change ratings, badges, leaderboards or rated history, and MUST be marked as lab matches wherever they are shown.
- **FR-022**: Lab matches MUST follow every live-play rule of feature 004 (seats, bots filling empty seats, clocks, reconnecting, spectators), so that a lab game plays like any other.
- **FR-023**: A lab game whose rules fail during a match MUST end that match without a result, tell its players, and record the failure for its creator and the reviewers.
- **FR-024**: After a lab match, each player MUST be able to rate the game version (1 to 5) and leave written feedback of up to 500 characters; one rating per player per version counts. Feedback is subject to the platform's reporting and moderation (feature 007).
- **FR-025**: A lab game's page MUST show its creator, its rules text, its version, the number of matches played and its average rating.

**Promotion**

- **FR-026**: Only the owner MUST be able to promote a lab game, and only when it meets the promotion thresholds (recommended: at least 200 finished lab matches by at least 50 different players, an average rating of 3.5 or more, and a 10,000-match balance run within the balance targets of the platform's own games).
- **FR-027**: Promotion MUST freeze a rules version, record the supporting balance run with its seed, register the game as a full game with its own ratings, and credit its creator on the game's page.
- **FR-028**: Later changes to a promoted game MUST go through a new proposal version, the automated gate, review and a new balance run, and MUST become a new rules version; earlier versions stay frozen.

**The member's view**

- **FR-029**: A member MUST be able to see all their proposals with every version, status, report and reason, and withdraw any proposal before promotion.
- **FR-030**: Withdrawing a lab game MUST stop new matches of it; matches already running finish.

**Terms and records**

- **FR-031**: Before their first submission, a member MUST accept the contributor terms (Decision 2: the contributor keeps ownership and grants CHOSEN8 a perpetual licence to run and change the game, and is credited as its author); the accepted version and time MUST be recorded with each submission.
- **FR-032**: Every status change of a proposal MUST be recorded with its time and, where a person made it, who and why, so that a proposal's history can be read in full.

### Key Entities

- **Game kit**: the local tool members install; has a version, and each proposal records the kit version that checked it.
- **Proposal**: a game submitted by a member; has versions, a current status and its creator.
- **Proposal version**: one immutable submitted package with its manifest, its submission time and the contributor terms version accepted.
- **Check report**: the automated result for one proposal version: each check, pass or fail, the reason, the limit hit if any, and the balance figures with their seed.
- **Review decision**: a reviewer's approval, request for changes, rejection or suspension of a proposal version, with reasons.
- **Lab game**: an approved proposal version offered in the Game lab; can be withdrawn or suspended.
- **Lab rating**: one player's 1-to-5 rating and optional feedback for one lab game version.
- **Promotion record**: the frozen rules version, the supporting balance run and its seed, the date and the creator credit.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A member new to the platform can set up a game from the template and see every kit check pass within 30 minutes of installing the kit.
- **SC-002**: 95% of submitted proposals get their automated report within 1 hour of submission when the sandbox has no queue.
- **SC-003**: All ten hostile proposals of the test set (User Story 2) are stopped with the right reason, and none of them affects anything outside its sandbox.
- **SC-004**: No proposal code ever runs on a server that hosts full games, accounts or data; an audit of where proposal code ran finds none.
- **SC-005**: 90% of proposals that pass the automated gate get a review decision within 7 days.
- **SC-006**: Every approved lab game can be played from start to finish with bots in every empty seat on the first try.
- **SC-007**: No lab match ever changes a rating, badge or leaderboard.
- **SC-008**: Within 6 months of the lab opening, at least one community game is promoted to a full game.

## Decisions of the owner

Mihailo decided these on 2026-12-18, after his approval of the feature on 2026-12-17.

1. **Publishing the engine contract and the kit.** The engine contract, the game kit and the reference game are published as a separate public package or repository under a permissive licence (MIT or Apache-2.0, chosen at publication). The platform itself stays private; since 2026-12-18 its repository is also under MIT (Mihailo's decision), so the kit can be published under MIT too.
2. **Contributor terms.** Contributors keep ownership of a submitted game and grant CHOSEN8 a perpetual licence to run and change it. They are credited as its authors. Any revenue share is decided before the lab opens, and the terms get legal advice before the lab opens.
3. **Who may submit.** Accounts with a verified email address, older than 30 days and with no moderation action in the last 90 days, at most 3 submissions a month.

## Assumptions

- The kit and the automated gate are built after live play (feature 004, milestone M3), because lab games run on live play.
- **Prerequisite (Mihailo, 2026-12-18): a card game prototype on the engine contract.** Before the lab invites outside developers, and after M3, the team prototypes a small original card game on the engine contract: players take turns, hands are hidden, and there is an out-of-turn call window that uses `resolveWhen: 'any'`. It is rules, a bot and simulator runs only, registered for tools only like the reference game, and never offered to players. It proves that the contract and the kit carry a kind of game unlike Lanternreach and the reference game before outsiders depend on them. It uses no name, term or rules text from an existing card game. The Game lab, ratings and promotion come after safety and moderation (feature 007, M6) and after Lanternreach's closed beta (M7), because the lab hosts other people's content in front of players.
- The engine contract version 1 is enough for most turn-based and simultaneous-turn games; the lab never changes the engine for one game. Offering a game only in the lab needs one additive change to the registry entry's `audience` (today `'players' | 'tools'`), made by the lead.
- The kit's checks are the platform's own: the property kit, the simulator, the originality list and the import rules of features 001 and 002, packaged for outside use, so a game that passes them locally is judged by the same rules in the sandbox.
- The sandbox and the lab's match servers can run on the same kind of host as the platform but are separated from it; how they are separated is a planning choice.
- Browser boards in proposals follow the same rules as the platform's own game interfaces (they draw only the view they are given), and are reviewed like the rules.
- Proposals are written in the same language as the platform's games (TypeScript on the engine contract).
- Monthly submission limits, promotion thresholds and the feedback length are starting values, to be tuned once the lab has users.
