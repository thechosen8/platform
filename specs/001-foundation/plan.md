# Implementation Plan: Foundation (monorepo, CI, deployment stack, migrations, backups)

**Branch**: `001-foundation` (folder only; no git branch created) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: This plan follows the `/speckit-plan` workflow. Decisions are in [research.md](./research.md).

## Summary

Turn the current npm workspace (Lanternreach rules core, bots, simulator, demo) into the platform monorepo described in the constitution: Bun workspaces with Node kept as a supported runtime, shared strict TypeScript config, Vitest, dependency-cruiser boundary rules and a runtime-global lint rule, and GitHub Actions CI with a Bun/Node matrix. Add a minimal Hono server with a runtime adapter per runtime and a health endpoint, skeleton web and worker apps, a Drizzle migration pipeline, a Docker Compose stack behind Caddy with automatic HTTPS, and a backup service with nightly dumps, an off-server copy and a weekly restore drill. Milestone M0 is done when its acceptance check (spec SC-001) has been run for real.

## Technical Context

**Language/Version**: TypeScript, strict (version confirmed and pinned at install; the repository currently declares `^7.0.2`). Bun (installed in this milestone; version confirmed at install) and Node 24.

**Primary Dependencies**: Hono with `@hono/node-server` and `@hono/node-ws` for Node; Drizzle ORM and Drizzle Kit with the `postgres` driver; `ioredis`; Zod; dependency-cruiser; ESLint; Vitest; SvelteKit (skeleton only). All versions confirmed at install time.

**Storage**: PostgreSQL (source of truth; only the migration ledger exists after this feature), Redis (cache; reachability only in this feature), a Docker volume for backups plus an off-server copy target: S3-compatible object storage at a different company from the VPS provider (Mihailo, 2026-12-18, FR-027).

**Testing**: Vitest (Node, two workers) for unit tests; server integration tests run the server as a subprocess on Bun and Node; dependency-cruiser and ESLint as checks; a Compose smoke test in the nightly workflow; a manual run of the quickstart for the acceptance check.

**Target Platform**: One Linux VPS (x86_64) with Docker Engine and Compose; GitHub Actions for CI; Windows 11 development machine (Git Bash) with Node 24.

**Project Type**: Web platform monorepo (server, worker, web app, shared packages, games, tools).

**Performance Goals**: CI under 10 minutes per change (SC-005); health endpoint answers in under 1 s; stack healthy within 10 minutes of start.

**Constraints**: Single small VPS; the web app's game shell must stay buildable as static files that run without the server-side renderer (public pages stay server-rendered), relevant only if a native client is built as a shell around the web interface (research R11); only the proxy exposes ports; no vendor-proprietary runtime; dependencies pinned; development machine shared and memory-constrained (two heavy jobs at most, two test workers, scratch containers removed after each check).

**Scale/Scope**: Seven services; about ten workspaces after this feature; database empty apart from the migration ledger.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Not applicable | This feature adds no rules code; existing rules packages are moved without change (FR-007). |
| II | Server Authority, Per-Player Views | Not applicable | No match state or views exist yet; the server is only a health endpoint. |
| III | The Engine Knows No Game | Pass | Import rules for engine, platform, games and apps are enforced in CI from day one (FR-009, R4). |
| IV | Proven by Tests and Simulation | Pass | Every check runs in CI; the acceptance check is run for real and recorded (SC-001, quickstart). |
| V | Settled Once, Recomputable Forever | Pass | Nightly backups with an automated restore drill protect stored results (FR-026 to FR-031). |
| VI | Original Work Only | Not applicable | No game content, names or assets are added. |
| VII | Small, Portable, Explicit | Pass | One adapter per runtime, CI on both runtimes, Compose on one VPS, exact pins, nothing beyond the spec (FR-004, FR-019, FR-020, R5, R6). |
| VIII | Players First | Not applicable | No player-facing interface or personal data in this feature. |

Post-design re-check (after Phase 1): unchanged; all Pass / Not applicable. No deviations.

Re-check after implementation (T055, 2026-12-17, after wave 6 merged in PR #29): unchanged; all Pass / Not applicable. V holds with one open owner decision: where off-server copies go (FR-027); until it is made, `backup.state` reports `failing` once a backup exists, so the gap is visible rather than hidden. VII: the server image still carries packages it never loads (T058, open). No deviations.

## Project Structure

### Documentation (this feature)

```text
specs/001-foundation/
├── plan.md              # This file
├── research.md          # Phase 0 decisions
├── data-model.md        # Migration ledger, backup manifest, drill result
├── quickstart.md        # Developer and operator validation guide
├── contracts/
│   └── operations.md    # Health endpoint, environment, runtime adapter, backup commands
├── checklists/
│   └── requirements.md  # Specification quality checklist
└── tasks.md             # Task list
```

### Source Code (repository root)

Paths created or changed by this feature. Everything else in the constitution's layout is created by the feature that owns it.

```text
package.json                     # Bun workspaces: apps/*, packages/*, games/*/*, tools/*; root scripts
bun.lock                         # replaces package-lock.json
.dependency-cruiser.cjs          # FR-009 rules
eslint.config.js                 # FR-010 rule (Bun global only in the adapter)
.github/workflows/ci.yml         # PR and main: install, typecheck, boundaries, lint, tests, Bun/Node matrix
.github/workflows/nightly.yml    # image builds and Compose smoke test (later features append jobs)
packages/
  config/                        # tsconfig.base.json (moved from root), shared Vitest config
  db/
    src/schema.ts                # empty schema module (tables come from 003, 004, ...)
    src/migrate.ts               # applies migrations under an advisory lock
    drizzle/                     # generated SQL migrations (first one creates nothing but the ledger)
    drizzle.config.ts
apps/
  server/
    src/app.ts                   # Hono app: /api/health
    src/env.ts                   # environment schema, fail-fast
    src/health.ts                # database, cache and backup status
    src/runtime/adapter.ts       # RuntimeAdapter interface
    src/runtime/bun.ts           # the only file allowed to use the Bun global
    src/runtime/node.ts
    src/main.ts                  # picks the adapter from SERVER_RUNTIME
    test/                        # integration tests, run against both runtimes
    Dockerfile                   # build arg RUNTIME=bun|node
  worker/
    src/main.ts                  # skeleton loop with health file
    Dockerfile
  web/
    src/routes/+page.svelte      # placeholder home page
    Dockerfile
  demo/                          # existing, unchanged apart from workspace wiring
games/conquest/{rules,bots}/     # existing, unchanged
tools/sim/                       # existing, gains a package.json so it is a workspace
deploy/
  compose.yaml                   # caddy, web, server, worker, postgres, redis, migrate, backup
  Caddyfile                      # one origin: / -> web, /api/* and /ws/* -> server
  .env.example
  backup/backup.sh               # dump + manifest + prune + off-server copy
  backup/list.sh                 # list dumps with date, size and checksum status
  backup/restore.sh              # restore a chosen dump into an empty database
  backup/drill.sh                # weekly restore drill
  backup/schedule.sh             # scheduler loop for the backup container
```

**Structure Decision**: The constitution's layout (`apps/`, `packages/`, `games/<game>/{rules,bots,ui}`, `tools/`, `specs/`) with deployment files in `deploy/` (the constitution and the draft do not name a folder for them; `deploy/` keeps operator files out of the code tree). The existing packages stay where they are.

## Complexity Tracking

No constitution violations. One deliberate coexistence is noted for reviewers: the existing conquest packages keep their `node:test` suites while new packages use Vitest (research R3); the root `test` script runs both.
