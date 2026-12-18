# Quickstart: Validating Safety and Moderation

Run guide for M6 and the public-launch gate. Command names follow the scripts planned in 001. The load and soak runs are heavy: run them against a separate staging server, never on the shared development machine, and run nothing else heavy at the same time. Remove staging test data and local test containers afterwards.

## Prerequisites

- 001-006 done; staging VPS of the production size (4 vCPU, 8 GB) running the Compose stack; both server images (`-bun`, `-node`) built for the same commit.
- A second machine for the load client.

## 1. Unit, property and integration tests

```bash
bun run test --filter @chosen8/platform -- --maxWorkers=2
docker compose -f compose.test.yml up -d postgres redis
bun run test:integration moderation limits -- --runtime bun
bun run test:integration moderation limits -- --runtime node
docker compose -f compose.test.yml down -v
```

Expect: every bucket refuses at capacity+1 with `retryAfterMs`; the normal-session fixture gets zero refusals (SC-007); each action's effect and log row (SC-004); ban closes sockets within 10 s (SC-008); report duplicates and self-reports refused.

## 2. Collusion and separation in simulation (SC-005, SC-006)

```bash
bun run sim fairplay --game conquest --matches 10000 --colluding-pairs 50 --shared-device-pairs 50 --seed 11
```

Expected report: share of colluding pairs (≥ 20 games together) flagged ≥ 80%; honest pairs flagged < 1%; shared-device pairs seated together = 0. Commit the report with the chosen thresholds.

## 2a. Automated play on staging (SC-010 to SC-014)

```bash
bun run sim fairplay:raw-client --target https://staging.example --matches 3        # scripted client, no interface
bun run sim fairplay:ui-bot --target https://staging.example --matches 15 --runs 10 # reference bot driven by Playwright
```

Expected: the raw client has an automation flag after at most 3 rated matches in 10 of 10 runs; the interface-driven reference bot has a flag with both agreement and timing signals within 15 rated matches in at least 9 of 10 runs; the human check blocks the next rated queue join for both until solved; `void_results` on a flagged account gives the other players exactly the ratings of a full recompute with that account as bots, and reversing it restores them. After the closed beta: no beta player with 10 or more rated matches has a strong flag, and at most 1 in 20 has a weak one. Human-check usability run with keyboard-only and screen-reader users.

## 3. Load and soak on staging (M6 acceptance, SC-001, SC-002)

```bash
# from the load machine, against staging running the Bun image
bun run sim load --target https://staging.example --profile acceptance --duration 15m
bun run sim load --target https://staging.example --profile acceptance --duration 2h --reconnects-per-sec 50
# switch staging to the Node image (step 4), then repeat both runs
```

Expected: p99 resolve-to-delivery < 150 ms; RSS growth (last 10 min vs. first 10 min after warm-up) < 10% on both runtimes. Run the informational `--profile stretch` once and record its numbers. Results go to `ops/load-results/<date>-<runtime>.md`.

## 4. Runtime switch drill (SC-003)

Follow `ops/runbooks/runtime-switch.md` on staging with matches running; time from the first command to healthy checks and resumed matches. Expected: under 10 minutes, every running match resumed. Then switch back.

## 5. Launch gate checklist

Record each as passed in the admin settings before `chat.lobby.public` can be switched on:

- [ ] Reports from message, profile and match work; snapshots survive deletion and renaming.
- [ ] Moderation panel: every action, reversal and expiry checked; log append-only.
- [ ] Word filter, report button on every message, first-match rule, guest phrases.
- [ ] Privacy and terms pages live, readable without scripting, acceptance recorded; lawyer review done; the texts written for FR-028 (GDPR and CCPA) and the minimum age of 16 (003 FR-030, referenced by FR-027), both decided by Mihailo on 2026-12-18.
- [ ] Account deletion and data export (003) work end to end.
- [ ] Load, soak and switch drill passed (steps 3 and 4).
- [ ] Automated-play checks passed (step 2a); terms forbid automated play and move-by-move assistance in rated matches; privacy policy discloses interaction evidence and agreement analysis.
- [ ] Trademark check of the platform and game names done (008).

## Cleanup

Stop the load client; remove load-test accounts and matches from staging; `down -v` any local test stack; delete `tools/sim/out/` artefacts of this run.
