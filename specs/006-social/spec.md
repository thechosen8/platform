# Feature Specification: Social

**Feature Branch**: `006-social` (folder created directly; no git branch)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M5: friendships, blocks, lobby / direct / match chat, presence, notifications, badges declared by the platform and by each game and evaluated from recorded events."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Block someone and never hear from them again (Priority: P1)

A player who is bothered by another player opens that player's profile, a chat message or the table list and chooses "Block". From then on, neither sees the other's messages, friend requests, invitations, notifications or online status anywhere on the platform. Unblocking reverses it, except that a removed friendship is not restored.

**Why this priority**: Blocking is the minimum protection players need before any chat or friend feature can be offered (constitution principle VIII). It also defines the filter every other story in this feature must respect.

**Independent Test**: With two accounts, A blocks B; then B tries every way to reach A (lobby message, direct message, match chat at the same table, friend request, invitation, presence) and A sees none of it; B sees nothing that reveals A's activity beyond what the public profile shows.

**Acceptance Scenarios**:

1. **Given** A blocked B, **When** B posts in a lobby or match chat A is reading, **Then** A does not see the message, and later loading of chat history also hides it.
2. **Given** A blocked B, **When** B tries to send A a direct message, friend request or invitation, **Then** it is refused with a neutral message that does not say A blocked B.
3. **Given** A and B were friends, **When** A blocks B, **Then** the friendship ends and neither sees the other's presence.
4. **Given** A blocked B and both are queued, **When** the matchmaker forms a table, **Then** they can still be seated together (blocks do not change matchmaking), and in that match each sees the other only as a guild/seat with a name, with chat between them hidden.
5. **Given** A unblocks B, **When** B sends a new message, **Then** A sees it; earlier messages hidden while blocked stay hidden.

---

### User Story 2 - Badges earned from play (Priority: P1)

A player finishes matches and earns badges for things they did: platform badges (for example "first rated match", "10 top-half finishes") and game badges declared by each game (for example a Lanternreach badge for holding the whole Heartring at a Bell). New badges appear on the profile and in a notification. Some badges show progress ("7 of 10"). A badge added later is awarded to everyone who already qualified by past play.

**Why this priority**: Badges are the main reason to come back between rating changes, and they test that results are recorded well enough to be re-read (principle V).

**Independent Test**: Play scripted matches that meet and miss the conditions of the starter badges, check live awards; then wipe the awards, run the backfill over the same history and compare.

**Acceptance Scenarios**:

1. **Given** a badge "first rated match", **When** a player's first rated match is settled, **Then** the badge appears on their profile within a few seconds, once.
2. **Given** a badge with progress, **When** the player advances, **Then** the profile shows the new progress value.
3. **Given** a game declares a badge from facts of its matches, **When** a match ends with that fact true for a player, **Then** that player receives the badge; other games' matches never award it.
4. **Given** a badge is added after matches were played, **When** the backfill runs, **Then** every player who qualified by past matches receives it, with the date of the match that qualified them.
5. **Given** a rated-only badge, **When** its condition is met in a casual or private-room match, **Then** it is not awarded.
6. **Given** a hidden badge, **When** someone views the badge list, **Then** its name and condition are hidden until earned.

---

### User Story 3 - Friends and presence (Priority: P2)

A signed-in player sends a friend request from a profile or a match page. The other player accepts or declines. Friends see each other as online, in a game (with a link to watch if the match allows spectators) or offline. Either side can remove the friendship.

**Why this priority**: Friends turn single matches into a group that returns together; presence makes invites possible.

**Independent Test**: Two accounts become friends, one opens the site in a second browser, joins a match, leaves; the other sees each status change within a few seconds.

**Acceptance Scenarios**:

1. **Given** A sent B a request, **When** B accepts, **Then** both see each other in their friend lists.
2. **Given** A and B are friends and A opens the site, **When** B looks at the friend list, **Then** A is shown as online within 5 seconds.
3. **Given** A joins a match, **When** B looks, **Then** A is shown as in a game, with a watch link if the match is open to spectators.
4. **Given** A closes every tab, **When** about a minute has passed, **Then** A is shown as offline.
5. **Given** a guest, **When** they try to send a friend request, **Then** they are asked to create an account first.
6. **Given** B has 3 pending requests from A that were declined, **When** A tries again within the cool-down, **Then** the request is refused.

---

### User Story 4 - Notifications (Priority: P2)

A player is told about things that concern them: friend requests, accepted requests, badges earned, invitations to a private room, and messages from moderators (007). Notifications arrive live while the player is on the site and are waiting for them when they return. A counter shows unread ones; opening the list marks them read.

**Why this priority**: Without notifications, requests and badges go unnoticed.

**Independent Test**: Trigger each notification kind for a player who is online, then for a player who is offline; check live delivery, the unread count, and delivery on return.

**Acceptance Scenarios**:

1. **Given** the player is online, **When** a notification is created, **Then** it appears within 2 seconds and the unread count rises.
2. **Given** the player was offline, **When** they open the site, **Then** every notification created meanwhile is listed, newest first.
3. **Given** the same event is processed twice, **When** the player looks, **Then** there is one notification, not two.

---

### User Story 5 - Match chat (Priority: P2)

Players at a table can write to the whole table during and after the match. Spectators have their own chat that players do not see. Guests choose from a fixed list of short phrases instead of typing.

**Why this priority**: Talking at the table is part of a social game, and match chat has the smallest audience, so it is the safest chat to start with.

**Independent Test**: In a match with players, a guest and spectators, send messages from each and check who sees what.

**Acceptance Scenarios**:

1. **Given** a running match, **When** a player sends a message, **Then** every player at the table sees it and spectators do not.
2. **Given** a spectator sends a message, **Then** only spectators of that match see it.
3. **Given** a guest at the table, **When** they open the chat input, **Then** they can only send phrases from the fixed list.
4. **Given** a player reconnects, **When** the match view reloads, **Then** messages sent while they were away are shown in order with none missing or doubled.

---

### User Story 6 - Direct messages (Priority: P3)

Two friends can write to each other privately. By default only friends can start a conversation; a player can choose to accept messages from anyone signed in.

**Why this priority**: Useful but carries the most abuse risk; friends-only by default keeps it small.

**Independent Test**: Friends exchange messages across two browsers; a non-friend's attempt is refused until the recipient changes the setting.

**Acceptance Scenarios**:

1. **Given** A and B are friends, **When** A messages B, **Then** B sees it live, or on return with an unread count.
2. **Given** A and B are not friends and B uses the default setting, **When** A tries to start a conversation, **Then** it is refused.

---

### User Story 7 - Lobby chat (Priority: P3)

Each game has a lobby chat visible to everyone browsing that game. It opens to the public only after reporting and moderation from 007 are live.

**Why this priority**: The largest audience and the most moderation work; the platform works without it.

**Independent Test**: With lobby chat enabled in a test environment, several accounts write and read; with the public switch off, the lobby chat is not reachable by ordinary players.

**Acceptance Scenarios**:

1. **Given** 007's reporting and moderation are not live, **When** an ordinary player opens a game page, **Then** no lobby chat is offered.
2. **Given** lobby chat is enabled, **When** a signed-in player writes, **Then** everyone viewing that game's lobby sees the message within 2 seconds, except players who blocked the sender.

### Edge Cases

- A blocks B while B's message is in flight: if A's block is recorded before delivery, A does not receive it.
- A and B send each other friend requests at the same time: the result is one friendship.
- A player deletes their account (003): friendships, blocks, presence, unread notifications and badge progress are removed; their past chat messages show as "deleted player".
- A badge rule is changed: the new version is evaluated from the change onward; already-awarded badges stay; a backfill under the new version adds missing awards but never removes awards.
- The badge evaluator is down for an hour: it catches up from the recorded events in order; players receive the badges late, once each.
- A user has many tabs: presence counts them as one; closing one tab does not make them offline.
- A chat message is hidden by a moderator (007): it disappears for everyone, including in history.
- Notifications pile up: the list keeps the newest 200; older ones are removed after 90 days.

## Requirements *(mandatory)*

### Functional Requirements

**Blocks**

- **FR-001**: A signed-in player MUST be able to block and unblock any other account from its profile, a chat message, or a match's player list.
- **FR-002**: A block MUST hide, in both directions: chat messages in every chat kind (live and in history), direct-message conversations, friend requests, invitations, notifications caused by the other user, and presence.
- **FR-003**: Blocking MUST end an existing friendship and cancel pending requests between the two.
- **FR-004**: Refusals caused by a block MUST NOT reveal that a block exists.
- **FR-005**: Blocks MUST NOT change matchmaking or a match's rules; in a shared match, chat between the two stays hidden.
- **FR-006**: A player MUST be able to see and manage their block list.

**Friendships**

- **FR-007**: Signed-in, non-guest players MUST be able to send, cancel, accept and decline friend requests and remove friends.
- **FR-008**: Simultaneous mutual requests MUST result in one friendship.
- **FR-009**: After 3 declined requests to the same player, further requests to that player MUST be refused for 30 days.
- **FR-010**: A player MUST be able to have at most 500 friends and 100 pending outgoing requests.

**Presence**

- **FR-011**: Friends MUST see each other's status as online, in a game, or offline; nobody else sees a player's status.
- **FR-012**: A status change MUST reach online friends within 5 seconds; a player with no open connection MUST appear offline within 90 seconds.
- **FR-013**: "In a game" MUST link to watch the match when the match allows spectators (004), with the spectator delay of that match.

**Chat**

- **FR-014**: The platform MUST provide match chat (players at the table), spectator chat (spectators of the match, not shown to players), direct messages, and one lobby chat per game.
- **FR-015**: Messages within a conversation MUST be delivered in a single order to everyone, without loss or duplication across reconnects.
- **FR-016**: A player returning after a disconnect MUST receive the messages they missed in that conversation; if more were missed than the live catch-up limit (100), the rest MUST be loadable as history.
- **FR-017**: Direct messages MUST be limited to friends by default; each player MUST be able to allow messages from any signed-in non-guest account.
- **FR-018**: Guests MUST only be able to send phrases from a fixed list in match chat, and MUST NOT use direct messages or lobby chat.
- **FR-019**: Lobby chat MUST be off for ordinary players until 007's reporting, moderation panel and chat safety minimum are live; the switch MUST be an operator setting, not a code change.
- **FR-020**: Messages MUST be at most 500 characters and kept for 90 days, after which they are deleted.
- **FR-021**: Unread counts MUST be kept per conversation and cleared when the player reads it.

**Notifications**

- **FR-022**: The platform MUST notify a player of: incoming friend requests, accepted requests, badges earned, private-room invitations (004), and moderation notices (007).
- **FR-023**: Notifications MUST arrive live within 2 seconds for an online player and MUST be listed on the player's next visit otherwise.
- **FR-024**: Each notification MUST be created at most once per triggering event.
- **FR-025**: A player MUST be able to mark notifications read; the newest 200 are kept, and none longer than 90 days.

**Badges**

- **FR-026**: Badges MUST be declarable by the platform and by each game; a game declares its badges without any platform change.
- **FR-027**: A badge's condition MUST be decided only from recorded events (settled matches with their stored facts, rating changes, friendships, account upgrades) and the player's stored progress, never by re-running a match.
- **FR-028**: Each badge MUST award at most once per player; badges with progress MUST store and show progress.
- **FR-029**: Badges MUST count only rated matches unless the badge says otherwise.
- **FR-030**: Re-running all badge conditions over the full history (backfill) MUST produce exactly the same awards as live evaluation did.
- **FR-031**: Hidden badges MUST show their name and condition only once earned.
- **FR-032**: Badge awards MUST be shown on the public profile with the date earned.
- **FR-033**: The launch set MUST include at least 5 platform badges and at least 3 badges for each launched game.

### Key Entities

- **Friendship**: a pair of players with a state (requested by one side, accepted).
- **Block**: one player blocking another; one-directional record, applied in both directions.
- **Conversation**: a chat channel of one kind (lobby, match, spectator, direct) with an ordered sequence of messages and members' read positions.
- **Message**: text or a quick phrase, its sender, its position in the conversation, and whether a moderator hid it.
- **Presence**: a player's current status and number of open connections; not stored long-term.
- **Notification**: something addressed to one player, with a kind, details and a read state.
- **Badge**: a platform or game award with name, tier, whether hidden, whether rated-only, and rule version.
- **Badge award / progress**: a player's earned badge with date and source event, or their progress toward one.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M5 acceptance, part 1): A block takes effect on every surface listed in FR-002: a scripted test that tries each surface finds zero leaks in both directions.
- **SC-002** (milestone M5 acceptance, part 2): Backfilling all badges over the recorded history produces exactly the set of awards made live (zero differences), including award dates.
- **SC-003**: Notifications arrive live within 2 seconds for 99% of online recipients, and 100% are listed on the next visit for offline recipients.
- **SC-004**: Presence changes reach online friends within 5 seconds in 99% of cases.
- **SC-005**: Across 1,000 simulated reconnects during active chat, no message is lost, duplicated or shown out of order.
- **SC-006**: A badge is shown on the profile within 10 seconds of the match that earned it in 99% of cases.
- **SC-007**: In a usability check, at least 9 of 10 test players find and use "Block" from a chat message within 30 seconds without help.

## Assumptions

- Accounts, guests, handles and profiles come from 003; matches, spectators, private rooms and invitations come from 004; settled matches, rating changes and game facts come from 005. Reports, moderation actions, word filtering, rate limits and the "chat after the first finished match" rule come from 007.
- The reviewed plan schedules this milestone (M5) before reporting and moderation (M6), while the constitution forbids public chat before blocking, reporting and moderation exist. This spec resolves it by building all chat in M5 but keeping lobby chat off for the public until 007 is live (FR-019); match chat and direct messages are limited to small audiences and protected by blocks, and also wait for 007's report button before public launch.
- Blocks deliberately do not affect matchmaking, to keep a small player pool matchable and to stop players avoiding strong opponents through blocks.
- Notifications are on-site only at launch; no email or push notifications beyond 003's account emails.
- There is no "appear offline" option at launch.
- The starter badge set (names and conditions) is proposed in data-model.md for the owner to adjust; the mechanism does not depend on it.
- Limits (500 friends, 100 pending requests, 3 declines then 30 days, 500 characters, 90 days retention, 200 notifications) are starting values.
