# Research: Safety and Moderation

Phase 0 of the plan. Versions and API names are confirmed at install time; nothing was installed or measured for this document.

## R1. Rate limiting

- **Decision**: Token buckets in Redis, one atomic script per check (registered through `ioredis` `defineCommand`, which works the same on Bun and Node), keyed `rl:{bucket}:{subject}`. One table of bucket definitions ([contracts/rate-limits.md](./contracts/rate-limits.md)) used by the HTTP middleware and the WebSocket guard. In-match commands also have an in-process bucket per connection so a Redis outage cannot break matches (fail open there; fail closed for sign-in and guest creation).
- **Rationale**: Token buckets allow short bursts (a player locking in several orders) while capping sustained rates; Redis shares limits across nodes later.
- **Alternatives considered**: fixed windows with INCR (bursty at window edges); a rate-limit library (adds a dependency for ~60 lines of code); reverse-proxy limits only (cannot see user ids or WebSocket commands).

## R2. Evidence snapshots

- **Decision**: The report row stores a JSON snapshot taken in the same transaction: for messages, the message and up to 10 on each side from the same conversation (ignoring block filtering, since moderators must see context), with sender handles at that time; for profiles, handle, display name and generated-avatar seed; for matches, match id, step at the time of reporting and the reporter's seat (moderators open the replay after the match ends).
- **Rationale**: Messages can be deleted by retention or account deletion; handles can change. The snapshot keeps evidence stable for the retention period (FR-029).

## R3. Sanctions lookup

- **Decision**: Active sanctions are derived from `moderation_actions` (latest non-reversed action per type and target with `expires_at` in the future) and cached in Redis per user with the earliest expiry as TTL; every action publishes `sanctions:{userId}` so open connections refresh. A ban also calls Better Auth's session revocation for the user (confirm API name) and closes sockets through `sys.revoked`.
- **Rationale**: One source of truth (the log) and one lookup, read by chat (mute, chat ban), settlement (freeze, 005), sign-in and the socket guard (ban).
- **Alternatives considered**: flags on the user row (lose history, hard to reverse correctly).

## R4. Multi-account separation

- **Decision**: Per session, record `sha256(salt || ip /24 or /48 prefix)` and `sha256(salt || device id)`, where the device id is a random value stored in a first-party cookie and local storage at first visit. Separation pairs: same device hash ever, or same network hash with overlapping sessions within 30 days. The salt is a server secret rotated yearly (rotation breaks linkage, accepted).
- **Rationale**: Mirrors the architecture draft while avoiding splitting whole carriers or campuses on network alone; hashing keeps raw addresses out of the database.
- **Limits**: A determined player can clear storage and use another network; this is a deterrent plus a signal, not proof. Combined with solo queue only and verified accounts.
- **Alternatives considered**: browser fingerprinting (privacy cost and policy burden); phone verification (cost and friction at launch).

## R5. Collusion statistics

- **Decision**: Each game reports per match an `aggression[a][b]` fact (how much seat a acted against seat b; for Lanternreach, sparks sent into b's shards and battles against b, defined in 008). Nightly, for each pair of rated players with at least 20 games together, compute: observed mutual non-aggression rate; expected rate from honest-bot simulation for the same game and similar positions (adjacency matters in Lanternreach, so the expectation is conditioned on seat distance); Spearman correlation of finishing places. Flag when observed non-aggression exceeds expected by a threshold and place correlation is positive beyond a threshold; thresholds tuned against SC-005 using `tools/sim/fairplay/collusion.ts` with injected colluding bots.
- **Rationale**: In free-for-all, teaming shows as two players who never attack each other while both finish well. Conditioning on seat distance avoids flagging players who simply sit far apart.
- **Alternatives considered**: real-time detection (no need; flags are for humans); machine-learned models (no data yet).

## R6. Load and soak test

- **Decision**: The load client in `tools/sim/load` opens real WebSocket connections from a separate machine, runs `refbid` and Lanternreach tables with a 10-second round clock, and measures resolve-to-delivery from server timestamps (`now` in each step message) against client receive time with clock offset correction. Profile: 250 concurrent 8-seat matches and 2,000 connections in total.
- **Ambiguity found**: the plan says "2,000 sockets and 250 concurrent matches". 250 full 8-human tables would be 2,000 match sockets plus up to 2,000 home sockets. Decision: run the acceptance at exactly 2,000 open connections in total, with every match socket a player socket and bots in the remaining seats (the human/bot mix and the connection types are recorded with the results); additionally run an informational stretch profile of 250 × 8 humans with home sockets (4,000 connections) to know the headroom. The owner may tighten the acceptance to the stretch profile.
- **Soak**: 2 hours at the acceptance profile plus 50 reconnects per second; memory = container RSS sampled every 10 s; growth = mean of the last 10 minutes vs. the first 10 minutes after warm-up. Run once with the Bun image and once with the Node image.

## R7. Runtime switch

- **Decision**: The server image is built in two variants from the same commit (`server:<sha>-bun`, `server:<sha>-node`), both pushed by CI (001). The switch is: set `SERVER_IMAGE` in the Compose environment, `docker compose up -d server worker`; running matches resume through boot recovery (004). The runbook in `ops/runbooks/runtime-switch.md` lists the steps and checks; the drill is timed on staging.
- **Rationale**: Makes the fallback an operations step, which is what principle VII requires; a Bun WebSocket reconnect leak has been reported in one migration report (unverified), so the switch must be cheap.

## R8. Privacy and terms

- **Decision**: Markdown sources under `apps/web/src/lib/legal/{privacy,terms}/vN.md` rendered server-side; `policy_versions` and `policy_acceptances` tables; a blocking notice before the next rated match after a new terms version.
- **Decided by Mihailo on 2026-12-18**: the applicable privacy law is the EU's GDPR and California's CCPA (FR-028); the minimum age is 16 (003 FR-030, to which FR-027 refers). The texts need a lawyer's review before launch.

## R10. Automated play (spec US7)

**What can and cannot be done.** The browser client is under the player's control, so any check that runs in it can be imitated, and the server only sees orders, timings and whatever the client chooses to report. A program has the same planning time as a person. The design therefore relies on (1) friction that costs a program operator effort per account, (2) signals that a program finds hard to hide over hundreds of decisions, chiefly choice quality and timing, (3) moderators deciding, and (4) reversibility through recomputation.

- **Human check (FR-035).** Decision: a self-hostable challenge library behind `fairplay/human-check.ts` (for example a proof-of-work plus interaction challenge such as ALTCHA; name, licence and version confirmed at install time), required at sign-up and before rated queueing when the account's `needs_check` is set. Rationale: no third-party runtime or tracking (principle VII, privacy). Honest limit: proof-of-work raises the cost of mass accounts but does not prove a human; combined with verified email (003) and the one-account-per-device separation (FR-020) it targets farms of accounts, not a single determined player. Alternative considered: hosted challenges (Cloudflare Turnstile, hCaptcha) are stronger against automation but add a third party that sees every sign-up; kept as a drop-in behind the same adapter if abuse appears, with the privacy policy updated.
- **Interaction summaries (FR-036, signal a).** Decision: the official client attaches to each rated `act` a summary `ix` counted during the planning phase of that step: pointer-down count, key-down count, focus/visibility changes, ms from planning start to first input and to lock-in, and the number of order edits. No coordinates, no key identities, no content, nothing outside the match screen. The server checks plausibility against the orders (for example orders placed with zero inputs; inputs far fewer than the orders require). A raw client sends no or implausible summaries; a careful program can fake them, which is why (a) alone is a weak signal.
- **Timing (signal b).** Decision: per player, the coefficient of variation of lock-in time and its correlation with decision size (number of owned shards and orders). People are slower on larger decisions and irregular; programs that do not model this show low variation or no correlation. Computed from `ix` timings and server receive times.
- **Reference-bot agreement (FR-037, signal c).** Decision: after settlement, the worker replays each rated match from its stored replay (005) and, for each human decision, calls the optional `decisionAgreement(view, seat, orders, rng)` on the game's `GameEntry` (002), which runs the game's strong reference bot on the same view with an RNG derived from (match, step, seat) and returns a score in 0..1 for how far the player's orders equal the bot's. Scores are aggregated per player and game; the comparison group is players in the same 200-point rating band with at least the same number of decisions; the signal is the player's mean minus the band mean in band standard deviations, required above a threshold over at least 150 decisions. Rationale: computing after the match means the reference bot never runs on a live position for anyone and nothing hidden is exposed; it also costs nothing during play. The game defines what "agree" means, because only the game knows its orders (008). Limit: a program can use a different or deliberately weakened engine; it then gains less, which is the point.
- **Human limits (signal d).** Decision: rated matches per rolling 24 h and longest unbroken run of rated play (gaps under 10 minutes count as unbroken), against thresholds set from the beta distribution (starting values: more than 40 rated matches in 24 h, or more than 10 unbroken hours).
- **Links (signal e).** Decision: accounts sharing a device hash, or a network hash with overlapping sessions, with an account that has an open or confirmed automation flag (reuses `session_signals`).
- **Flags and response.** A nightly job writes `automation_profiles` and raises `fairplay_flags(kind='automation')` when a threshold trips, with all five signals and replay links; any tripped signal sets `needs_check`. Moderators use existing actions (freeze, ban) and the new `void_results`, which calls 005's recompute with the account added to the pool's exclusion list (its seats treated as bots, human places closed up, matches falling below 3 rated humans become unrated for ratings). Reversal removes it from the list and recomputes again.
- **Tuning and testing.** Thresholds are tuned on staging with `tools/sim/fairplay/raw-client.ts` and `ui-bot.ts` (the reference bot driven through the real interface by Playwright, with randomised think times and synthetic pointer activity, as a realistic adversary) against the beta population for false flags (SC-010 to SC-012).
- **Privacy.** `decision_evidence` rows are kept 90 days, or with the report or flag they belong to (FR-029, FR-041); aggregates hold no raw timings.

## R9. Contradictions in the inputs

- The plan lists account deletion under M6; the task scope places accounts in 003. Treated as delivered by 003 and gated here.
- The plan's M6 acceptance names load and soak only; the architecture draft adds the Node switch under 10 minutes. Both are kept (SC-001 to SC-003).
- The architecture draft's "2,000 sockets and 250 concurrent 8-seat matches" is ambiguous about socket types (R6).
- The architecture draft separates accounts on a shared /24 alone; that would split households and carriers. Narrowed in R4 and FR-020.
