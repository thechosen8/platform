# Feature Specification: Lanternreach, the First Game

**Feature Branch**: `008-lanternreach` (folder created directly; no git branch)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M7: the first game as a platform tenant: rules wrapped to the engine contract, bots, the board interface moved from the demo into `games/conquest/ui`, balance tuning by simulation, later layers (fog, pacts, variant maps, teams) explicitly out of scope. Include the constraints for staying clear of existing games' intellectual property, as requirements."

Lanternreach is a working title. The game's rules, terms and every rule number are defined in `games/conquest/RULES.md`, which is the source of truth; this specification refers to it and does not repeat the numbers, because tuning may change them. This version of the specification follows RULES.md draft 3 (2026-12-17). Draft 2 added the rules that Dim shards score no Glow and the Toll, and slowed the growth of income from territory; draft 3 took the Tailwind and the double final Bell out of the base game, keeping both as rule options that are off.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Play Lanternreach on the platform (Priority: P1)

A player picks Lanternreach on CHOSEN8, joins a queue or a private room, and plays a full match with other people and bots: every Tide they plan orders in secret on the map, lock in, watch the Tide resolve, see the Bells score, and at the end see the final places, their rating change and the replay. Everything works the way the single-player demo works today, but against real people, with clocks, reconnects and spectators supplied by the platform.

**Why this priority**: Without it there is no game on the platform; it also proves the engine contract fits a real simultaneous-turn game.

**Independent Test**: Run a private room with several browsers and bots through a whole match, close and reopen one tab mid-match, restart the server mid-match, and finish; then open the replay and check that it ends in the same places.

**Acceptance Scenarios**:

1. **Given** a table with some human players and bots in the other seats, **When** the match runs to the end, **Then** every Tide resolves exactly as the rules in RULES.md describe, every Bell scores, and the final places follow RULES.md's ranking and tiebreaks.
2. **Given** a player in the planning phase, **When** they submit orders that RULES.md forbids, **Then** the orders are refused with a reason they can read, and their previous valid orders stay in place.
3. **Given** all human players have locked in, **When** the last one locks in, **Then** the Tide resolves without waiting for the planning time to run out.
4. **Given** a player misses the planning time, **When** the Tide resolves, **Then** their guild is played for that Tide by the platform's stand-in, and they can take back control on the next Tide.
5. **Given** a player is watching as a spectator, **When** a Tide is being planned, **Then** they cannot see anyone's unrevealed orders, and they see the table with the platform's spectator delay.
6. **Given** a guild loses its last shard, **When** the next Tide starts, **Then** its player can Rekindle as RULES.md describes and still has a place to fight for; no player is ever out of the match with nothing to do.

---

### User Story 2 - A board that works on a phone and by keyboard (Priority: P1)

A player on a phone can tap every shard, including the shards of the Heartring, without hitting a neighbour by mistake. A keyboard player can move around the map with arrow keys, select a shard, give each kind of order and lock in, without tabbing through every shard. A player who asked their device to reduce motion gets a resolution playback that is still understandable without movement. Guilds are told apart by sigil and name as well as colour. On a tablet or desktop the map fills the space available to it, with more distance between shards, so the effects between shards during resolution have room; the phone portrait layout stays as it is. Every rule number the board shows (planning time, costs, caps, Bell timing, scoring) is read from the match's own rules parameters, so the board is right for every rules version and rule option.

**Why this priority**: The constitution requires keyboard operation, 44 px tap targets on phones, reduced-motion support and identity that never depends on colour alone (principle VIII); the demo misses several of these today. The layout and rule-number points come from the owner's first feedback on the board.

**Independent Test**: Play a full match on a 360 px wide phone viewport, a second one with the keyboard only, and a third with reduced motion switched on; measure tap target sizes and count the key presses needed to reach a shard.

**Acceptance Scenarios**:

1. **Given** a 360 px wide phone screen, **When** the map is shown, **Then** every shard's tap target, including the Heartring shards, is at least 44 by 44 px and no two targets overlap.
2. **Given** keyboard-only play, **When** the player is in the planning phase, **Then** the map is a single stop in the tab order, arrow keys move between linked shards, and every order can be given and removed from the keyboard.
3. **Given** reduced motion is requested, **When** a Tide resolves, **Then** the playback shows each resolution step as a still frame with a text summary, with no travelling or pulsing animation.
4. **Given** a colour-blind player, **When** they look at the map, **Then** every guild's shards carry its sigil, and the shard description read by a screen reader names the guild.
5. **Given** a tablet or desktop screen, **When** the map is shown, **Then** it fills the area available to it and the space between shards grows with that area, so the resolution effects between shards do not overlap shards; **Given** a phone in portrait, **Then** the layout is unchanged.
6. **Given** a match whose rules parameters differ from the current defaults (another rules version, or a rule option switched on), **When** the board shows any rule number or rule option, **Then** it shows the match's value, and no rule number is written into the interface's text.

---

### User Story 3 - Understand what happened in a Tide (Priority: P2)

After a busy Tide with many battles, a player can see at a glance where they gained and lost shards and why: each battle result is shown in plain words ("Blue took the Gate: 6 against 4") without results covering each other, and a "what happened to me" summary lists the player's own gains, losses and Bell score. The rules that change spark counts outside battles are visible where they act: which of the player's shards are Dim and will score nothing, and the sparks each lit shard gives up to the Toll after a Bell. Rule options that are off in the base game (see User Story 4) are shown only in a match that has them switched on.

**Why this priority**: Simultaneous resolution is the game's core and its biggest source of confusion; today's battle result chips are cryptic and overlap in busy rounds, and the Toll changes spark counts in ways a player cannot guess unless the interface shows it.

**Independent Test**: Replay a set of recorded Tides with the most battles from simulation and ask test players to state, for three marked shards each, who owns them now and why.

**Acceptance Scenarios**:

1. **Given** a Tide with battles on neighbouring shards, **When** results are shown, **Then** no result label covers another label or a shard's spark count.
2. **Given** any battle, **When** the player selects its shard, **Then** they see every force with its strength and the outcome in words using RULES.md's terms.
3. **Given** a Tide ends, **When** the player opens the summary, **Then** it lists their shards gained, shards lost, sparks lost to Scatter and Glow scored, each linked to its shard on the map.
4. **Given** a Bell has scored, **When** the Toll is applied, **Then** the player sees which of their shards lost a spark and which went Dim.
5. **Given** a match with a rule option switched on that changes income or Bell scoring (for example the Tailwind in a possible casual mode), **When** the player plans or a Bell scores, **Then** the option's effect is shown as a separate, explained part; **Given** the base game, **Then** no such line appears.
6. **Given** a shard of the player's is Dim during planning, **When** they look at it, **Then** it is marked as scoring nothing at the next Bell.

---

### User Story 4 - A fair game where nobody is out early (Priority: P2)

Players across all seats win equally often; a player who falls behind early still has a real chance to climb; a purely defensive strategy does not beat active play; matches do not stall. The owner can see the evidence for every rule number before it changes.

The game is meant to be competitive: the better player should usually do better, while a single early mistake should not end a match. Two tuning passes stand behind the current rules (RULES.md draft 3, see its "Tuning record"). In player terms: the first pass stopped shards piling up either empty or full (an empty, Dim shard scores nothing, and after every Bell each lit shard gives up sparks to the Toll, so holding a large area takes upkeep) and slowed how fast income grows with territory. The second pass measured skill directly, with a strong bot and a weak bot each playing against seven standard bots, and found that two catch-up rules of draft 2 rewarded luck over play: the extra income for guilds outside the top four (the Tailwind) and a final Bell that counted double. Both were removed from the base game; every Bell now counts the same. Both remain switchable rule options, so a casual mode could turn them back on later. Questions still open are listed in RULES.md's "Open tuning questions" and are followed up here.

**Why this priority**: A first game that feels unfair, or one where skill barely matters, loses players regardless of how good the platform is; principle IV requires simulation evidence for every tuning number.

**Independent Test**: Run the balance report over at least 10,000 seeded matches for the rules that will be published, both all-standard and with one strong or one weak bot among seven standard ones, and compare each metric with the targets in FR-027.

**Acceptance Scenarios**:

1. **Given** the balance report for the rules to be published, **When** it is compared with the targets in FR-027, **Then** every target is met.
2. **Given** a proposed change to a number in RULES.md, **When** it is made, **Then** RULES.md's tuning record includes the simulation results before and after.
3. **Given** the open tuning questions in RULES.md (for example whether a casual mode should turn the two catch-up options back on, whether falling behind is now too harsh, and that the Adrift rules are untested because bots never go Adrift), **When** the closed beta ends, **Then** each has a recorded answer: a rule change with evidence, or a decision to keep the rule with the measured numbers.

---

### User Story 5 - Bots that fill seats well (Priority: P2)

Bots fill empty seats in every match and take over a guild when a player is away or leaves. They play sensibly enough that a table with several bots is still a game, they never give orders the rules forbid, and they decide fast enough not to slow the Tide. They see only what a player in their seat would see.

The game has two kinds of bots. **Seat-filling bots** are the standard personalities (expander, balanced, cautious) that fill empty seats and stand in for absent players. **Ladder bots** are a strong bot, which looks ahead at what opponents are likely to order, and a weak bot; together with the standard personalities they form a skill ladder. The ladder bots are measurement and reference tools: they show whether skill pays off in the balance report (FR-027), and the strong bot is the reference for the automated-play agreement signal (FR-029a, 007). They do not fill seats. The deliberately weak defensive (brace-only) bot is a simulation tool only.

**Why this priority**: Most early tables will have bots in several seats; weak or slow bots make the game feel empty.

**Independent Test**: Run seeded bot-only matches and mixed matches through the platform's match host with the bots fed only player views; count invalid orders and measure decision times; run the skill ladder in the simulator.

**Acceptance Scenarios**:

1. **Given** any position reachable in play, **When** a bot of any kind decides, **Then** its orders are always valid and arrive well within the planning time.
2. **Given** the seat-filling personalities, **When** they play each other in simulation, **Then** each has a measurable, distinct style, and only these personalities fill seats on the platform (never the ladder bots or the defensive bot).
3. **Given** one strong bot among seven standard bots, and separately one weak bot among seven standard bots, **When** the balance report runs, **Then** the strong bot places clearly better and the weak bot clearly worse than the standard bots, as FR-027 sets out.
4. **Given** a player leaves mid-match, **When** a bot takes over the guild, **Then** it continues from the current position without breaking the guild's standing orders for that Tide.

---

### User Story 6 - An original game, clear of other games' rights (Priority: P2)

The owner can publish Lanternreach knowing it does not borrow another game's name, map, art, terms or rules text, and that its name has been checked before public launch.

**Why this priority**: The territory-conquest genre has a famous trademark holder; a dispute would cost more than staying original from the start (principle VI).

**Independent Test**: Run the originality review checklist (FR-030 to FR-038) over the game's texts, art, map, metadata and store listings, and confirm the trademark check report exists before public launch.

**Acceptance Scenarios**:

1. **Given** every player-visible text, metadata field and keyword of the game, **When** it is searched for the names of other territory games and their trademarks, **Then** there are no matches.
2. **Given** the map, **When** it is compared with well-known territory games' boards, **Then** its layout, region count and territory names are the game's own (as defined in RULES.md).
3. **Given** the closed beta is over, **When** public launch is prepared, **Then** a trademark search report for the game's name and the CHOSEN8 name exists and has no blocking conflict.

---

### User Story 7 - Game badges and fair-play facts (Priority: P3)

Lanternreach declares its own badges (for example holding the whole Heartring at a Bell, or coming back from Adrift to finish in the top half) and reports, at the end of each match, the facts the platform needs for badges and for spotting players who team up.

**Why this priority**: Adds goals and protects ranked play, but the game is playable without them.

**Independent Test**: Play scripted matches that produce each badge's condition and check the stored facts and the awards; check the per-pair aggression facts against hand-computed values.

**Acceptance Scenarios**:

1. **Given** a match where a guild holds every Heartring shard at a Bell, **When** the match is settled, **Then** its player receives the Heartring badge (rated matches only).
2. **Given** any finished match, **When** its facts are stored, **Then** they include, for every pair of seats, how much each acted against the other.
3. **Given** a finished rated match, **When** the platform asks the game about each human decision, **Then** it receives an agreement score with the strong ladder bot and a decision size, and asking again gives the same values.

---

### User Story 8 - Closed beta (Priority: P3)

The owner invites a group of testers who play rated and casual Lanternreach matches on the live platform for a fixed period and report problems; the findings decide what must change before public launch.

**Why this priority**: The milestone's acceptance check; it comes last because it needs everything else.

**Independent Test**: The beta runs for its period with the invited group; the number of completed matches and the list of findings with their decisions are recorded.

**Acceptance Scenarios**:

1. **Given** the beta period, **When** it ends, **Then** the agreed number of matches with at least 3 humans have been completed and every reported problem has a recorded decision.

### User Story 9 - Sound and an opening theme (Priority: P3)

A player hears the game: short sound cues for what they do while planning, for what happens in a Tide's playback and at a Bell, and an original opening theme on the opening screen. The sounds are made in the browser and carry no information that the screen does not also show. (Mihailo's decision of 2026-12-17 on [#17](https://github.com/thechosen8/platform/issues/17): part of this feature, built after wave A3.)

**Why this priority**: It makes the game feel finished, but no rule and no milestone's check depends on it.

**Independent Test**: In the demo, after a first click the theme plays on the opening screen and cues play while planning and during a playback; turning sound off stops every sound at once and stays off after a reload; with sound off, every cue's event is still shown on screen.

**Acceptance Scenarios**:

1. **Given** a player opens the game, **When** nothing has been clicked or tapped yet, **Then** no sound plays; **When** they first click or tap, **Then** sound starts, and a mute control is always visible.
2. **Given** a player turned sound off, **When** they reload the page or start another match, **Then** sound stays off.
3. **Given** a Tide's playback, **When** a battle, a capture, a loss, a Scatter or a Bell's Toll happens, **Then** a cue plays in time with it, and the same cue follows the playback's speed, pause and hold.
4. **Given** the device asks for reduced motion, **When** a playback runs, **Then** cues play without fast repeated loops.
5. **Given** a headless browser or a browser that refuses audio, **When** a match is played, **Then** the game works and logs no error.

### User Story 10 - A long match (Priority: P3)

A table can be set up for a long match: more Tides, with Bells spaced so the balance targets still hold, for players who want a longer game. The 16-Tide match stays the standard, quick choice. Whoever sets up the table picks the length, and everyone sees it, with an estimated duration, before they join.

**Why this priority**: A friend who played the demo found a match over too soon (feedback relayed by Mihailo, 2026-12-18). Against bots a Tide ends as soon as the player locks in, so 16 Tides can take a few minutes. A longer option answers that without taking quick matches away.

**Independent Test**: Set up a long table in the demo and on the platform. The match runs the long preset's number of Tides and Bells, the Tide and Bell counters and the help text show the long preset's numbers, and the balance report for the preset meets FR-027's targets.

**Acceptance Scenarios**:

1. **Given** a table being set up, **When** the host picks "Long match", **Then** the lobby and the join screen show the length in Tides and an estimated duration, and the match plays that many Tides.
2. **Given** a long match, **When** a Bell comes, **Then** it comes at the long preset's Tides, and the board, the scoreboard and the help text show those numbers (FR-018c).
3. **Given** the long preset, **When** its 10,000-match balance run is read, **Then** it meets FR-027's targets, and the run is recorded in RULES.md's tuning record with its seed.

### User Story 11 - A strategy look (Priority: P2)

The game looks like a strategy game rather than a casual one. The board reads as a map of the sky: deeper colours, richer shard art, a denser scoreboard and calmer motion, while staying readable on a phone. The look follows a written art direction that Mihailo approves before the restyle starts.

**Why this priority**: The same friend found the game looked like a casual game (2026-12-18). The look sets players' expectations before the first Tide, and it has to be settled before the beta (US8) shows the game to testers.

**Independent Test**: Screenshots of the opening screen, planning, a busy playback, a Bell and the results, at 390, 768 and 1440 px wide, before and after the restyle, approved by Mihailo against the art direction. `demo:verify` and the target-size check still pass.

**Acceptance Scenarios**:

1. **Given** the approved art direction, **When** the restyle is done, **Then** the board, sigils, typography, scoreboard, playback and results follow it on every screen size.
2. **Given** a phone at 390 px, **When** a player plans and watches a busy Tide, **Then** every control is still at least 44 px and every text still meets the contrast target, as before the restyle.
3. **Given** the new look, **When** the originality review runs, **Then** every element is original to this game and the theme stays non-military (FR-035, FR-036).

### Edge Cases

- Two guilds' orders produce a tie at the top on a third guild's shard: the result follows RULES.md and the battle explanation says why the shard did not change hands.
- A guild is Adrift and no shard qualifies for Rekindle under the first rule: the fallback in RULES.md applies, and the interface highlights exactly the qualifying shards.
- A player submits orders, then edits them before lock-in: only the last valid set counts; other players never learn the content, only that the player has locked in.
- A player reconnects in the middle of the resolution playback: they receive the resolved state and can replay the playback from the start of that Tide.
- RULES.md changes during the tuning pass: the frozen rules version used by running and finished matches does not change; a new rules version is published, and replays of old matches still use the old version.
- No human is in control of any seat any more (every human has left or forfeited): the match ends at once and is settled from the leave order, later leavers placed above earlier ones; bots do not play it out, and it is not treated as a match without a result. A rated match stays rated, so leaving together cannot avoid a rating change (002, 004, 005).
- A seat never makes a first move: a bot plays it from the start (004).
- The phone is rotated mid-planning: orders in progress are kept.

## Requirements *(mandatory)*

### Functional Requirements

**Game on the platform**

- **FR-001**: The game MUST implement the rules of `games/conquest/RULES.md` exactly; any difference between the code and RULES.md is a defect in one of them and MUST be resolved before a rules version is published.
- **FR-002**: The game MUST be added to the platform through the engine contract (002) and one registry entry, with no game-specific code in the engine or platform.
- **FR-003**: Any change the game needs in the engine contract MUST be additive and MUST first be proven against the reference game (constitution principle III).
- **FR-004**: Every table MUST have a guild in every seat RULES.md defines; seats without a human are played by bots.
- **FR-005**: Orders MUST be secret until the Tide resolves; players, spectators and bots MUST see only whether another seat has locked in, never what it ordered.
- **FR-006**: The planning time, the longer first planning time and early resolution when every human has locked in MUST follow RULES.md.
- **FR-007**: A player who misses the planning time MUST have their guild played by the platform's stand-in for that Tide, with control returned from the next Tide once they take the seat back (004). (002 and 004 first said the timed-out Tide gets the game's default, a pass; Mihailo decided for the stand-in on 2026-12-18, issue #7 question 6.)
- **FR-008**: The match's secret randomness MUST stay hidden from everyone until the match ends.
- **FR-009**: Every published rules version MUST stay loadable so its matches replay forever; tuning changes MUST be published as new rules versions. RULES.md drafts are not rules versions: the draft current when the game is first published on the platform (draft 3 today, or a later draft if tuning continues) becomes rules version 1 at that moment, and from then on every change to a rule or number creates a new version.
- **FR-010**: The final places MUST follow RULES.md's ranking, including shared places for full ties.
- **FR-011**: Order validation errors MUST be shown to the player in words that use the game's glossary.

**Board interface**

- **FR-012**: The board interface MUST be a part of the game itself (its own interface package), used by the platform's match screen and by the stand-alone demo, so both show the same board.
- **FR-013**: On a phone, every interactive element of the board MUST have a tap target of at least 44 × 44 px, including the Heartring shards, with no overlapping targets.
- **FR-014**: The map MUST be one stop in the keyboard tab order; arrow keys MUST move between linked shards (or to the nearest shard in that direction), and every order MUST be possible from the keyboard.
- **FR-015**: With reduced motion requested, the resolution playback MUST replace movement with still frames and text, and nothing MUST pulse or travel.
- **FR-016**: Guild identity MUST be shown by sigil and name as well as colour on the map, scoreboard, battle explanations and results.
- **FR-017**: Battle results MUST be readable in busy Tides: no label may overlap another label or a spark count, and each battle MUST be explainable in words with all forces and strengths.
- **FR-018**: Players MUST get a per-Tide summary of their own gains, losses, Scatter and Glow, and after a Bell the sparks they gave up to the Toll and the shards it left Dim.
- **FR-018a**: The board MUST mark Dim shards as scoring nothing. When a match has a rule option switched on that changes income or Bell scoring (the Tailwind, a heavier final Bell), the board MUST show its effect as a separate, explained part; in the base game, where these options are off, it MUST NOT show them.
- **FR-018b**: On tablet and desktop screens the map MUST be laid out to fill the area available to it, with the distance between shards growing with that area, so that the effects drawn between shards during resolution have room; the phone portrait layout MUST stay as it is (FR-013 still applies).
- **FR-018c**: Every rule number and rule option the board shows (planning time, costs, caps, Tides per Bell, Bell weights, Toll and others) MUST be read from the match's rules parameters, never from fixed text, so the board stays right for every rules version and rule option.
- **FR-019**: Screen reader users MUST be able to get each shard's owner, sparks, links and pending orders as text.

**Bots**

- **FR-020**: Bots MUST decide from the same view a human in that seat would have, never from full state or the hidden randomness.
- **FR-021**: Bot orders MUST always pass the rules' validation.
- **FR-022**: A bot decision MUST take under 50 ms on the production server so that 8 bots never delay a Tide noticeably.
- **FR-023**: The platform MUST fill seats and stand in for absent players only with the standard personalities (seat-filling bots). The ladder bots (strong and weak) MUST stay measurement and reference tools: the balance report uses both (FR-027), and the strong bot is the reference for FR-029a. The deliberately weak defensive bot MUST stay a simulation tool.

**Balance**

- **FR-024**: Every change to a rule number in RULES.md MUST be accompanied by a simulation report from seeded bot-only matches before and after the change, stored with the change.
- **FR-025**: The balance report MUST measure at least every quantity named in FR-027, plus how often guilds go Adrift and recover, how often places are shared, sparks given up to the Toll, the win rate and average place of each seat-filling personality, and, in a match with a rule option switched on, how often that option applies.
- **FR-026**: The balance problems found so far are answered, with evidence in RULES.md's tuning record: spark counts no longer cluster at zero and at the cap (Dim shards score nothing; the Toll makes large holdings cost upkeep), early leads no longer decide the match by themselves (slower income growth from territory), and skill now pays (draft 3 removed the Tailwind and the double final Bell from the base game after the skill ladder showed they rewarded luck; both stay as rule options that are off). The questions still open, listed in RULES.md's "Open tuning questions", MUST each get a recorded answer before public launch, using beta play where bot-only simulation cannot answer them (for example the Adrift rules, which bots never trigger).
- **FR-027**: Balance targets, measured over at least 10,000 seeded matches of the rules to be published. "Standard bots" are the seat-filling personalities; the strong and weak bots are the ladder bots (FR-023):
  - win rate of every seat within 12.5% ± 1.5 percentage points (all-standard matches);
  - the defensive (brace-only) bot wins under 5% of its matches;
  - one strong bot among seven standard bots wins at least 25% of its matches with an average place of 3.5 or better;
  - one weak bot among seven standard bots has an average place of 6.5 or worse;
  - the rank correlation with the final standing is at least 0.2 for the standing at Bell 2, judged on a field of mixed strength (strong, standard and weak bots together), and between 0.4 and 0.75 for the standing at Bell 4, judged on equal (all-standard) bots. Decided by Mihailo on 2026-12-18, with no rule change: with evened bots the Bell 2 figure is low because equal players give early standings little to separate, not because early play does not matter;
  - the leader changes in the last Tide in at most 25% of matches;
  - at least 20% of guilds in the bottom half of the standing at Bell 4 finish in the top half;
  - the average final Glow of 1st place is at most 3.0 times that of 8th place;
  - on average at least 3 shards change owner per Tide;
  - whenever any Bell scores, at most 5% of owned shards hold 0 sparks and at most 30% hold the cap.

**Badges and facts**

- **FR-028**: The game MUST report at match end, for each seat, the facts its badges need and, for each pair of seats, how much each acted against the other (for 007).
- **FR-029**: The game MUST declare at least 3 badges of its own (006), named in its own vocabulary.
- **FR-029a**: For the platform's automated-play analysis (007), the game MUST be able to say, for any decision of a player, how closely that player's orders match the orders the game's strong ladder bot (FR-023) would give from the same position (a score from no agreement to full agreement), and how large the decision was. It MUST use only what that player could see at the time, MUST give the same answer every time for the same decision, and is used by the platform only after the match has ended, so nothing hidden is ever exposed and no player can consult it during play.

**Originality and intellectual property**

- **FR-030**: The game's name, interface texts, metadata, keywords, store or directory listings and advertising MUST NOT contain another party's trademark, including the name of the best-known territory-conquest board game, and MUST NOT compare the game with named games.
- **FR-031**: The game MUST be described with generic genre terms (for example "territory strategy game"), never as "like" or a "clone of" a named game.
- **FR-032**: The map MUST be original: its layout, number of regions and territories, and names are those of RULES.md, and MUST NOT reproduce any published game's board, continent layout or territory names.
- **FR-033**: The game MUST NOT use dice, the classic attacker-and-defender dice look, sets of unit-type cards, or escalating card trade-in bonuses.
- **FR-034**: The game MUST use its own glossary (RULES.md's Terms) consistently in all texts, and MUST NOT use another game's terms for its concepts.
- **FR-035**: All rules text, help text, art, piece and sigil designs, colours and typography MUST be created for this game; no element may be copied or traced from another game, and the look MUST NOT imitate the trade dress of another territory game (for example coloured plastic armies).
- **FR-036**: The game's theme MUST stay non-military as in RULES.md, so that its presentation stays distinct from war-themed territory games.
- **FR-037**: Before public launch, the game's name and the CHOSEN8 name MUST be checked for trademark conflicts in the markets where the platform will be offered, and the result recorded; if the working title is not cleared, the game is renamed before launch.
- **FR-038**: Any comparison or genre wording in marketing MUST be reviewed by a lawyer before publication.

**Scope**

- **FR-039**: Fog of war, pacts between players, variant maps and team play MUST NOT be part of this feature; the base game is the only mode.

*Sound (User Story 9; Mihailo's decisions of 2026-12-17 on [#17](https://github.com/thechosen8/platform/issues/17))*

- **FR-040**: Every sound MUST be synthesised in the browser (Web Audio) from code in this repository: no sound files, no samples, no audio library.
- **FR-041**: Sound MUST be on by default and MUST start only after the player's first click or tap; a mute control MUST be visible on the opening screen and during a match, and the player's choice MUST be remembered on that device.
- **FR-042**: No information MAY be given by sound alone: every cue accompanies something the screen shows.
- **FR-043**: Cues MUST follow the playback's speed, pause and hold, and MUST avoid fast repeated loops when the device asks for reduced motion.
- **FR-044**: The opening theme and every cue MUST be original (FR-035): melody, harmony and titles stay clearly away from well-known film and game scores, checked by ear and recorded in games/conquest/ORIGINALITY.md.
- **FR-045**: A browser that refuses or lacks audio MUST play the game normally with no error in the console.

*Match length and look (User Stories 10 and 11; Mihailo's decisions of 2026-12-18, after a player's feedback)*

- **FR-046**: Besides the standard 16-Tide match, the game MUST offer a long-match preset: a set of rules parameters (number of Tides and Tides per Bell, and any other number the tuning needs) chosen by whoever sets up the table. The standard match stays the default.
- **FR-047**: The long preset MUST NOT be offered until a 10,000-match balance run of it meets FR-027's targets, recorded with its seed in RULES.md's tuning record (FR-024). It is published as its own rules version.
- **FR-048**: The match length MUST be shown in Tides with an estimated duration in the lobby, on the join screen and in match history.
- **FR-049**: A long match MUST be rated in the game's own rating, like a standard one. If the tuning shows the two lengths reward different play, the lead raises it with the owner before the preset is published.
- **FR-050**: The game's look MUST follow a written art direction for a strategy game (palette, shard and sigil style, typography, density of information, motion), approved by Mihailo before the restyle starts.
- **FR-051**: The restyle MUST keep every readability rule of this spec: 44 px targets on phones, text contrast at least WCAG AA, identity by sigil and name as well as colour (FR-016), and readable battle results (FR-017).
- **FR-052**: Every element of the new look MUST be original to this game (FR-035), and the theme MUST stay non-military (FR-036).

### Key Entities

- **Rules version**: a frozen, published version of the game's rules and tuning numbers, identified by a number; every match records which one it used.
- **Player view**: what one seat (or a spectator) may see: the map, every shard's owner and sparks, banked Glow and Bell history, but no unrevealed orders and no hidden randomness.
- **Orders**: one seat's secret orders for one Tide, as defined in RULES.md.
- **Match facts**: per-seat values reported at the end of a match for badges, and the per-pair aggression values for fair-play statistics.
- **Balance report**: the metrics of FR-025 for one rules version and one configuration, with the seed and match count that produced them.
- **Tuning record**: the section of RULES.md that lists, per draft, what changed, the measured effect and the levers rejected.
- **Bot personality**: a named set of weights that defines a seat-filling bot's style.
- **Ladder bot**: the strong or the weak bot; used to measure skill expression and, for the strong bot, as the reference for decision agreement; never fills seats.
- **Rule option**: a rules parameter that changes a rule and is off in the base game (the Tailwind, a heavier final Bell, more Tides per Bell); a match with any option on uses a different set of rules parameters.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M7 acceptance, part 1): The game is added with only additive changes to the engine contract, each proven against the reference game first; a review of the engine's change history for this feature shows no removed or changed member.
- **SC-002** (milestone M7 acceptance, part 2): Every balance target of FR-027 is met in one report of at least 10,000 seeded bot-only matches of the rules that become rules version 1 and of the strong-bot and weak-bot ladder configurations. The tuning record's draft 3 figures meet every target and mostly come from 10,000 matches, but the strong bot's win rate comes from 500 matches only, and the record is not a report of the published rules version, so the acceptance run is still required.
- **SC-003** (milestone M7 acceptance, part 3): A closed beta runs on the live platform: at least 16 invited testers, at least 30 completed matches with at least 3 humans each, and every reported problem has a recorded decision.
- **SC-004**: 10,000 simulated matches pass the shared property tests (determinism, lossless round-trip, termination, valid placements, non-interference, bots never invalid) on both supported runtimes.
- **SC-005**: Every interactive element of the board measures at least 44 × 44 px at a 360 px wide viewport (automated measurement, zero failures).
- **SC-006**: A keyboard-only player reaches any shard from any other in at most 12 arrow-key presses on the map, and finishes a full match without a pointer.
- **SC-007**: In a usability check with at least 6 players on recorded busy Tides, at least 80% of answers about "who owns this shard now and why" are correct.
- **SC-008**: Bots produce zero invalid orders across 10,000 simulated matches, and 99% of bot decisions take under 50 ms on the production server.
- **SC-009**: Every finished beta match replays to its stored result.
- **SC-010**: The originality review finds zero uses of another game's trademarks, terms, map or art in the game's texts, metadata and assets, and the trademark check report exists before public launch.
- **SC-011**: The long-match preset meets every FR-027 target over 10,000 seeded matches, and a long match with people takes between 1.5 and 2.5 times as long as a standard one.
- **SC-012**: Mihailo approves the restyled screens against the art direction, and the readability checks (target sizes, contrast, `demo:verify`) pass on the restyled game.

## Assumptions

- The engine contract (002), live matches with bots, clocks, reconnects and spectators (004), ratings, history and replays (005), badges and chat (006) and fair-play statistics (007) exist before this feature's platform stories are finished; the headless rules, bots and simulator were built earlier on purpose (the plan's M1-parallel prototype).
- The game does not hide anything except unrevealed orders and the hidden randomness; fog of war is a later layer.
- The single-player demo stays as a stand-alone page that uses the same rules, bots and board interface; it is not a platform feature.
- Lanternreach is a working title; renaming before launch changes texts and listings, not rules.
- The beta size (16 testers, 30 matches) is a proposal for the owner; testers are invited by the owner.
- Trademark and lawyer reviews are bought services outside the code; this feature records their results.
- One pace (the planning time in RULES.md) and one rating pool for the game at launch.
- RULES.md may keep changing as drafts until the game is published on the platform; only then does a draft become rules version 1 (FR-009).
- The ladder bots stay measurement and reference tools unless the owner later decides to offer difficulty levels; that would be a separate decision with its own requirements (for example how a stronger bot in a rated match affects ratings).
- The rule options that are off in the base game (the Tailwind, a heavier final Bell, more Tides per Bell) are not offered at launch, except as part of the long-match preset if its tuning chooses them (FR-046, FR-047). Lanternreach has no casual mode at launch (decided by Mihailo on 2026-12-18); one that switches some of these options on can be proposed again after the beta, and would then get its own rules parameters, its own balance report and its own rating treatment.
- The board's tablet and desktop layout and reading rule numbers from the match's parameters (FR-018b, FR-018c) come from the owner's first feedback and are being built in the interface round in progress on 2026-12-17.
