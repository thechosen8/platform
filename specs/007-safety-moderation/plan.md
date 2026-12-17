# Implementation Plan: Safety and Moderation

**Branch**: `007-safety-moderation` (no git branch; folder created directly) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: Written to the output of the `/speckit-plan` command. Depends on 001-006.

## Summary

Milestone M6 hardens the platform for public launch. Rate limits are Redis token buckets applied by one Hono middleware and one WebSocket command guard. Reports store an evidence snapshot in PostgreSQL; the moderation panel is a role-gated section of `apps/web` over `packages/platform/src/moderation`, and every action is an append-only `moderation_actions` row whose effects (mute, chat ban, freeze, ban) are read through one `sanctions` lookup used by chat, settlement and sign-in. Multi-account separation feeds 005's matchmaker hook from `session_signals`; collusion statistics are a nightly worker job over the games' `aggression` facts with expected values from bot simulation. Automated play (US7) is handled by friction and evidence, not by a promise of prevention: a human check at sign-up and before rated queueing after a signal trips; coarse interaction summaries sent with each rated `act`; a worker job that, after settlement, replays each rated match and asks the game's reference-bot comparison (`decisionAgreement`, 008) for a per-decision score; nightly per-player aggregates of five signals (no-interface play, timing regularity, reference-bot agreement against a rating-band baseline, human-limit activity, links to flagged accounts) that raise `automation` flags in the moderation queue; and a `void_results` action that makes 005 recompute the affected pools with the account's seats treated as bots. The privacy and terms pages are versioned server-rendered pages with acceptance records. The M6 acceptance runs the `tools/sim` load client against a staging server of the target size on Bun and on Node, and drills the runtime switch by image tag.

## Technical Context

**Language/Version**: TypeScript (strict), Bun with Node fallback (001).

**Primary Dependencies**: Hono, Drizzle + `postgres`, `ioredis`, Zod, SvelteKit, Better Auth (session revocation; API names confirmed at install time). One new dependency: a self-hostable human-check (challenge) library behind a small adapter (research R10; name and version confirmed at install time). The load client reuses `tools/sim`.

**Storage**: PostgreSQL (reports, actions, roles, session signals, pair statistics, decision evidence, automated-play profiles, human checks, policy versions and acceptances, word list); Redis (token buckets, active-sanction cache, revocation pub/sub).

**Testing**: Vitest (two workers) for limits, filter, sanctions and statistics; integration tests on Bun and Node; Playwright for the panel and report flows; `tools/sim` for collusion detection quality and load/soak; staging runs of a raw-connection scripted client and of the reference bot driven by Playwright for SC-010/SC-011.

**Target Platform**: Linux VPS (staging of the production size: 4 vCPU, 8 GB) with Docker Compose.

**Project Type**: Web service plus web application in the monorepo.

**Performance Goals**: From the reviewed plan: 2,000 connections, 250 matches, p99 resolve-to-delivery < 150 ms; soak growth < 10%; switch < 10 minutes. Rate-limit check adds < 1 ms p99 (target set by this plan).

**Constraints**: Fail-closed limits for sign-in and guest creation, fail-open for in-match commands; append-only action log; personal signals hashed and time-limited.

**Scale/Scope**: Launch scale; moderators are a handful of staff.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | `aggression` facts are computed by each game's pure reducer at match end; nothing here touches rules. |
| II | Server Authority, Per-Player Views | Pass | Match reports store the reporter's own view, never full state; the panel shows full state only for finished matches (replay). Reference-bot agreement is computed only after the match has ended, from the replay, so nothing hidden reaches anyone during play and nothing new is sent to clients. |
| III | The Engine Knows No Game | Pass | Collusion statistics read a generic per-pair `aggression` fact; automated-play analysis calls an optional, game-supplied `decisionAgreement` on the game's `GameEntry` in the registry (an additive member of the entry, not of the definition, because it runs a bot; proven on `refbid` first per 002); no game import in `packages/platform`. |
| IV | Proven by Tests and Simulation | Pass | Collusion thresholds tuned against injected colluders in simulation (SC-005); load and soak run for real on staging. |
| V | Settled Once, Recomputable Forever | Pass | Rating freeze is applied inside settlement and recorded on the rating event; a lifted freeze does not rewrite history; removing an automated account's results is a recompute with an exclusion list (005), reversible because earlier rating events are kept; statistics are recomputable from stored facts. |
| VI | Original Work Only | N/A | No game content. |
| VII | Small, Portable, Explicit | Pass (one justified deviation, see Complexity Tracking) | One small self-hostable dependency for the human check, behind an adapter, no third-party runtime; runtime switch is an image tag change with Bun code confined to one adapter (001); proven by the drill. |
| VIII | Players First | Pass | Reporting, moderation and chat minimum delivered before the lobby chat switch opens; privacy and terms pages; data kept minimal and time-limited (FR-029); interaction evidence is coarse counts and timings only, disclosed (FR-041); the human check is keyboard and screen-reader accessible; automated-play flags never punish by themselves. |

Post-design re-check: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/007-safety-moderation/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── rate-limits.md
│   └── reports-and-moderation.md
├── checklists/
│   └── requirements.md
└── spec.md
```

### Source Code (repository root)

```text
packages/platform/src/
├── limits/
│   ├── buckets.ts          # token bucket definitions (contracts/rate-limits.md)
│   └── check.ts            # atomic token-bucket check in Redis (research R1), fail policy per bucket
├── moderation/
│   ├── reports.ts          # create with snapshot, duplicate and daily limits
│   ├── actions.ts          # take / reverse, append-only log
│   ├── sanctions.ts        # active sanctions lookup + cache invalidation
│   └── roles.ts
├── chat-safety/
│   ├── filter.ts           # whole-word + variant masking
│   └── eligibility.ts      # first-finished-match rule, guest phrases
├── fairplay/
│   ├── signals.ts          # hash network prefix + device id, record per session
│   ├── separation.ts       # pairs for 005's matchmaker hook
│   ├── pairs.ts            # pair statistics and flagging
│   ├── interaction.ts      # validate and store per-decision interaction summaries
│   ├── automation.ts       # signals (a)-(e), rating-band baselines, automation flags
│   └── human-check.ts      # adapter over the challenge library; sign-up and rated-queue gate
└── policies/
    └── versions.ts         # privacy/terms versions and acceptances
packages/db/src/schema/{moderation,fairplay,policies}.ts
apps/server/src/middleware/rate-limit.ts
apps/server/src/ws/guard.ts             # per-connection command bucket, sanction checks
apps/server/src/runtime/{bun,node}.ts   # existing adapters (001); no change expected
apps/worker/src/jobs/{pair-stats,expire-sanctions,signal-retention}.ts
apps/worker/src/jobs/{decision-agreement,automation-profiles}.ts   # post-match agreement scores; nightly aggregates
apps/web/src/routes/mod/                # panel: queue, target view, action dialog, log
apps/web/src/routes/(legal)/{privacy,terms}/
tools/sim/load/                         # load + soak client and report
tools/sim/fairplay/collusion.ts         # injected colluders for SC-005
tools/sim/fairplay/raw-client.ts        # scripted raw-connection player for SC-010
tools/sim/fairplay/ui-bot.ts            # reference bot driven through the real interface by Playwright for SC-011
ops/runbooks/runtime-switch.md          # the switch runbook (FR-032)
```

**Structure Decision**: The constitution's layout. `ops/runbooks/` is new: the runbook is an operations document checked by the drill, kept next to the Compose files from 001 rather than under `specs/`.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| New top-level `ops/` folder not in the constitution's layout | The runtime-switch runbook and the load test results must live with the deployment files | Putting runbooks in `specs/` mixes operating instructions with feature design; if 001 already defines a folder for deployment files, use that instead and drop this row |
