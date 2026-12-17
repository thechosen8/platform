# Research: Engine Core

**Feature**: 002-engine-core | **Date**: 2026-12-17

Library versions are not verified here; confirm and pin each at install time.

**Versions confirmed at install (2026-12-17, wave 1, T002):** `fast-check` 5.0.0 (the registry's `latest`) and Vitest 5.1.2 (the version the repository root already pins, also the registry's `latest`), both pinned exactly in `packages/engine-testkit/package.json`. `packages/engine` and `games/refbid/rules` have no third-party dependency.

## R1. Build our own engine

- **Decision**: Write the engine as a small, dependency-free TypeScript package: a game contract, a seeded random source, and a pure match state machine.
- **Rationale**: The reviewed plan found no existing engine that fits. Nakama has the social layer but runs game logic in an embedded JavaScript runtime inside a Go server (breaks the TypeScript-on-Bun/Node requirement); boardgame.io is quiet and weak for 8-player free-for-all; Colyseus provides rooms and state sync but no turn model, hidden-information views or ratings. A pure reducer lets the server, bots, replays and client previews share one implementation (constitution I).
- **Alternatives considered**: boardgame.io (turn/phase model and secret state exist, but 8-player FFA ergonomics and persistence at scale are weak); Colyseus (could carry the room plumbing in 004, but its state-sync model sends state diffs, which conflicts with "only `view()` output leaves a room"); Nakama (rejected on runtime). The research notes that Hathora and hosted PartyKit were reported shut down in 2026 (unverified).

## R2. Contract authorship

- **Decision**: The lead writes the contract in `contracts/engine-contract.md` and the state machine in `contracts/match-state-machine.md`; version 1 of both was published on 2026-12-17, replacing the reviewed v0 drafts. The reference game, property kit and simulator are built against them, and later changes are additive.
- **Rationale**: Constitution, Development Workflow. The contract is the platform's most expensive thing to change later.

## R3. Random source

- **Decision**: A counter-based generator built on the ChaCha20 block function, implemented in plain TypeScript inside `packages/engine` with published test vectors. `deriveSeed(seed, domain, a, b)` derives one seed per use from the 256-bit match seed (one ChaCha20 block with the seed as key and `domain`, `a`, `b` as the nonce): domain 1 the public seed, 2 setup, 3 step `a`, 4 a bot after step `a` for seat `b`; 100 and above are for tools. `createRng(seed)` reads the ChaCha20 keystream of a derived seed. So setup, every step and every bot call get their own stream by one rule. The match seed is drawn by the server from the platform's cryptographic random source at match creation (in 004); the simulator derives match `i` of a run as `deriveSeed(runSeed, 100, i)`. The exact definitions are frozen in engine contract section 5.
- **Rationale**: Spec FR-005. A small-state generator (the existing conquest core uses mulberry32, 32-bit state; xoshiro and sfc32 are 128-bit but linear or otherwise recoverable from outputs) lets a player who has seen a few revealed cards reconstruct the generator state and predict the rest of a hidden deck. A keyed cryptographic generator makes that as hard as guessing the 256-bit seed. Pure integer arithmetic gives identical results on Bun and Node.
- **Alternatives considered**: mulberry32 (fast, already in the repo, but unsafe for hidden random draws); `crypto.getRandomValues` inside rules (not deterministic, forbidden by constitution I); hashing (seed, step, counter) with SHA-256 (needs a crypto import in the engine, which must stay dependency- and I/O-free).
- **Public and secret seeds (review decision; spec FR-005a)**: anything shown to players must never be derivable back to the match seed. The engine derives a public seed one-way from the match seed (`publicSeedOf(matchSeed)`, which is `deriveSeed(matchSeed, 1)`, so knowing the public seed reveals nothing about the match seed) and gives `setup` a `publicRng` built from it for content every viewer sees from the first view on, such as maps and starting layouts. Everything else comes from the secret streams: `secretRng` in `setup` and the step `rng` in `resolve`; a value drawn from them may be shown once the rules reveal it. Games must not build public setup content from the secret source. Found by 008: Lanternreach built its public map from the match seed, so the map could reveal the seed; 008 now draws the map seed from `publicRng`. Checked by the property kit's public-seed independence check (engine contract, section 5) where a game exports `publicParts`, and otherwise by review.
- **Performance check**: confirm during implementation that 10,000 reference matches stay within SC-005's time; ChaCha20 in plain JavaScript is expected to produce millions of values per second, far above the reference game's needs.

## R4. Batch ordering and determinism

- **Decision**: For simultaneous decisions the host sorts the batch by seat before resolving; for reaction windows the one winning action is stored. Determinism is defined over (seed, stored batches), not over arrival timing.
- **Rationale**: Arrival order of simultaneous orders must never change a result; stored batches make replays exact.

## R5. State hashing for cross-runtime comparison

- **Decision**: Canonical JSON (object keys sorted, no whitespace) of the final state, hashed with SHA-256 from `node:crypto`, which both Bun and Node provide. Hashing lives in `packages/engine-testkit` and `tools/sim`, never in rules code.
- **Rationale**: Stable, collision-resistant and available on both runtimes without dependencies.
- **Alternatives considered**: FNV-1a over `JSON.stringify` (key order depends on insertion order, so two equal states could hash differently).

## R6. Property testing

- **Decision**: `fast-check` for generated inputs and shrinking, used by a new `packages/engine-testkit` package that exports `runGameProperties(entry, testing, config)`: the game's `GameEntry` and its `GameTesting` hooks (engine contract, section 10). Vitest runs the kit for unit-level properties; the simulator calls the same kit functions per match.
- **Rationale**: The architecture draft names fast-check; shrinking gives the "shortest failing case" in spec Story 3.
- **Alternatives considered**: Hand-rolled random testing (no shrinking).
- **Note on layout**: the constitution's package list does not include a test-kit package. It is a development-only package that games import in their tests; it is listed in the plan's Complexity Tracking. Alternative considered: put it inside `packages/engine` (rejected: the engine must have no dependencies, and fast-check would become one).

## R7. Running the acceptance check on both runtimes

- **Decision**: The simulator (`tools/sim`) is a plain TypeScript CLI that runs unchanged under `bun` and `node`. CI runs it on both and compares the hash files byte for byte. Unit tests stay on Vitest under Node (001 research R3).
- **Rationale**: The milestone check is about the engine and games behaving identically on both runtimes; running the actual simulator on each is the direct test.
- **Machine limits**: the nightly 10,000-match run happens in CI. Locally, run at most one simulator process per runtime at a time.

## R8. Reference game design

- **Decision**: An N-player sealed-bid card game (the draft's "refbid"): each player holds cards 1-13; 13 prize cards valued 1-13 are shuffled with the engine's random source; each round one prize is revealed and every player bids one card face down; the highest bid that no other player matched wins the prize; if every bid is matched, nobody wins it. Variants: `sealed` (everyone bids at once) and `sequential` (bids placed face down one at a time in rotating order, first bidder rotating each round). Option `teams` sums teammates' scores. Final placements by score, ties share a place. Exact rules go in `games/refbid/RULES.md`.
- **Rationale**: One tiny game covers simultaneous and sequential turns, hidden hands, a hidden shuffled deck (which tests FR-005), ties, teams and bots, with a known termination bound (13 rounds).
- **Naming**: the mechanic is a well-known public-domain card game structure; the game is named "refbid" internally and is not marketed (constitution VI).
- **Details chosen while building (2026-12-17, wave 2; the rules are in `games/refbid/RULES.md`)**:
  - *A seat that gives no bid bids its lowest card* (R5). The contract lets a seat be missing from a batch, and `resolve` must accept that. Playing the lowest card keeps every hand the same size, so the match is always thirteen rounds and `maxSteps` is exact. It is the same card `defaultAction` gives.
  - *A prize nobody wins is not carried over* (R8). Simpler, and a round never depends on an earlier one.
  - *Teams and the table* (R1). The option `teams` and the seats' `team` values say the same thing twice, and the contract has no per-game check of a table before the match (engine contract, section 13). `setup` throws when they disagree, because ranking seats one by one while they carry teams would fail `checkOutcome`.
  - *The action schema checks shape only* (`{ bid: whole number }`); whether the number is a card, and one the seat holds, is `validate`'s (`NO_SUCH_CARD`, `CARD_PLAYED`). So every refusal that depends on the game reaches a client as a code from one place.
  - *The view names its seat* (`seat`). `validate(view, seat, action)` can then refuse a view that is not that seat's, and a client knows which seat it is drawing for.
  - *Finished rounds are public in the view* (prize, every bid, winner), so a client that joins late can draw the table without the earlier events. Revealed bids are public by R6, which makes another seat's remaining hand something anyone can work out; the view still shows only hand sizes, and what is really hidden is the prize order and the current round's face-down bids.
  - *The sealed variant keeps no bids in state*: a sealed round is one step, so its bids exist only in the host until they resolve. `hasBid` is always false there; who has submitted is the host's to tell.
  - *`facts`* (added in the review of PR #27): per seat its score, the prizes it won and the rounds in which its bid was matched, read from the finished rounds, so the state needs nothing extra. *No `GameTesting` hooks yet*: `hiddenVariant` and `publicParts` arrive with the property kit that calls them (T032).
  - *The heuristic bot picks at random among the cards it holds within five of the prize's value* (the nearest card when it holds none). The first version used no randomness and bid the card of the prize's value: a table of them matched every bid and scored nothing, which is no use in a stand-in. The reach was measured, 4,000 seeded matches per table and variant, mean score per seat (heuristic : random). Reach 2: 21.2 : 23.1 with two of each, 9.5 : 13.1 with four of each, so two or more of these bots crowd each other and lose to the random bot. Reach 4: 23.8 : 20.7 and 11.5 : 11.1, but 22.1 : 22.2 with three against one random bot. Reach 5: 24.3 : 20.3 (two of each), 16.1 : 14.0 (three of each), 11.9 : 10.8 (four of each), 22.5 : 21.1 (three against one), the same within 0.2 in the sequential variant. So `strength` 2 against the random bot's 1 holds at every mixed table tried from a reach of 5. A table of only these bots now averages about 11 points per seat at eight seats.
  - *The definition, the bots, the registry's entries and its list are frozen*, since one object serves every match on a server.

## R9. Lanternreach prototype wrapper

- **Decision**: A thin adapter `games/conquest/rules/src/game.ts` that exposes the existing rules core as a `GameDefinition` prototype, plus a contract-fit note `specs/002-engine-core/contract-fit-lanternreach.md` written during implementation. The wrapper must not change any rule; if a rule must change to fit, that is recorded and handed to the game's own feature (008) instead. The path matches 008's plan, which turns this prototype into the final definition in the same file.
- **Rationale**: The reviewed plan: the conquest rules depend only on the engine, so they can be prototyped headless from M1; this tests the contract against a real game early.
- **Coordination**: other sessions may be editing `games/conquest/` at the same time; the wrapper task touches only the new file and must be scheduled when no one else is changing the rules core.

## R10. Clock arithmetic

- **Decision**: Integer milliseconds since the Unix epoch for every deadline and time input. Each seat's deadline is fixed when the decision opens (`dueAt = turnEndsAt + bankMs`). The bank is charged when the step resolves, by the time of the seat's last submission past its turn time (`max(0, at − turnEndsAt)`), and then gains the increment; a seat that ran out of time has its bank set to 0. Nothing is recomputed while time passes (host contract, section 6).
- **Rationale**: Integers are exact on both runtimes; absolute deadlines survive restarts and fit slower paces later (draft section 2).

## R11. Clients that cannot run the TypeScript rules

- **Context**: A later native client may be a rewrite in a game framework chosen later, possibly not able to run TypeScript.
- **Decision**: Views and events are complete for drawing and animating (spec FR-035); validation is always on the server, so such a client plays fully and only loses local previews (and offline play).
- **Options for previews or offline play in such a client**: (a) embed a JavaScript runtime and run the same rules modules unchanged (keeps one implementation, constitution I); (b) port the rules to the client's language and prove the port against recorded matches. The golden replays kept for every rules version (nightly job) double as the port's test vectors: replay each recorded batch through the port and compare views and outcomes with the recorded ones.
- **Check for game authors**: each game's view and events must let a client render a round's playback without calling rules functions (for example combat results are in events, not recomputed client-side).

## R12. Host implementation decisions (wave 3)

Details the host contract left open when `packages/engine/src/match-core.ts`, `clock.ts` and `replay.ts` were built. The lead decided each in the review of PR #26 (2026-12-17) and wrote them into the host contract (sections 2, 5, 9, 10, 11, 13 and 14) and the engine contract (section 12). The reasons, for whoever changes this code next:

- **A result is a function of what is written.** `MatchResult.seats` is each seat's ledger as written with the last step (`HostState.written`) plus the leaves, and "did a human ever act" is read from the written ledgers and from `Leave.acted`. The first build used the seats in memory, so a finish and the same finish after a restart could differ by whatever the last, unresolved decision had changed (a bank spent by a timeout, autopilot, a reclaim, a bot incident), and a live `all-left` could come back as a `never-started` abort when a human had submitted and every human then resigned before the step resolved. `Leave.acted` is what keeps that submission across a restart.
- **`runningSince` is the planned end of the countdown,** `startedAt + countdownMs`, not the time of the tick that noticed it. The snapshot of step 0 is taken in the countdown and cannot hold the tick's time, so with the first build the cap moved by the tick's lateness after a restart.
- **A restart with no resolved step starts over:** `startedAt` becomes the restart time and the countdown runs again; with `countdownMs: 0` the first decision opens at once and `runningSince` is the restart time. The host cannot tell a countdown from a first decision that was already open. The reopened first decision runs at least `resumeMinMs`, like every decision reopened by a restart. One consequence: a match that hit its cap before any step resolved is not finished again by a restart; it starts over.
- **Reply memory is per seat and bounded.** `HostState.replies` is keyed by seat and command id, because a command id is the client's choice and a remembered reply can carry the game's `detail` about that seat's own action. The host keeps the 32 newest of a seat. It stays one plain record: a record lists its keys in the order they were added, so the oldest reply of a seat is the first of its keys, and the copy made for every input never exceeds 32 entries per seat. Snapshots hold no replies, so the order never has to survive a store.
- **`startHost` and `checkConfig`.** `startHost` gets only the definition, so it runs every check of `checkConfig` except whether the named bots exist in the entry. `checkConfig` accepts any clock in range and any key of the entry's bots as the stand-in, and refuses with one of ten codes.
- **A rules fault while a step resolves leaves nothing of the step.** `resolve`, the next `decision`, the views for the step message, and `outcome` and `facts` at the end are all run before anything is kept.
- **A leave hands over only a slot the player still held;** no second `runBot` when the stand-in already has it, and none when the leave ends the match.
- **A window uses no default action,** also for a bot whose action is illegal: the incident is counted and the bot passes.
- **`locked` is sent whenever a slot of an `'all'` decision gets its answer,** also from the default action, so the table's picture matches `hostSync`.
