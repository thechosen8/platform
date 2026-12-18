---

description: "Task list for 001-foundation"
---

# Tasks: Foundation (monorepo, CI, deployment stack, migrations, backups)

**Input**: Design documents from `/specs/001-foundation/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/operations.md, quickstart.md

**Tests**: Included. The constitution (principle IV) requires tests for every feature, and the spec's acceptance scenarios are written as checks.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US5)
- Paths are relative to the repository root, following plan.md

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Move the existing npm workspace to the monorepo layout without changing any behaviour.

- [x] T001 Install Bun on the development machine, confirm the version, and record it in the `packageManager` field of `package.json`
- [x] T002 Move `tsconfig.base.json` to `packages/config/tsconfig.base.json` with a `packages/config/package.json`, and update every `tsconfig.json` (root, `apps/demo`, `games/conquest/rules`, `games/conquest/bots`) to extend it
- [x] T003 Change the workspace list in `package.json` to `apps/*`, `packages/*`, `games/*/*`, `tools/*` (research R1)
- [x] T004 [P] Add `tools/sim/package.json` (`@chosen8/sim`) so the simulator is a workspace, keeping `node tools/sim/run.ts` working
- [x] T005 Generate `bun.lock` with `bun install`, delete `package-lock.json`, and confirm `bun install --frozen-lockfile` passes on a clean checkout
- [x] T006 Pin every dependency in every `package.json` to an exact version confirmed at install time (FR-004), including TypeScript
- [x] T007 [P] Add `node_modules`, `deploy/.env`, build outputs and test scratch folders to `.gitignore`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared scripts, test runner and a minimal server that every story needs.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [x] T008 Add shared Vitest config with `maxWorkers: 2` in `packages/config/vitest.config.ts` (FR-008, research R3)
- [x] T009 Add root scripts `typecheck`, `test`, `boundaries`, `lint`, `db:generate`, `db:migrate` in `package.json`; `test` runs each workspace's own `test` script so the existing `node:test` suites keep running (contracts/operations.md section 4)
- [x] T010 [P] Create `apps/server/package.json` and `apps/server/tsconfig.json` with Hono, `@hono/node-server`, `@hono/node-ws`, `ioredis`, `postgres`, Zod pinned
- [x] T011 [P] Implement the environment schema with fail-fast startup in `apps/server/src/env.ts` (FR-018, contracts/operations.md section 2)
- [x] T012 Define the `RuntimeAdapter` interface in `apps/server/src/runtime/adapter.ts` (contracts/operations.md section 3)
- [x] T013 [P] Implement the Bun adapter in `apps/server/src/runtime/bun.ts`
- [x] T014 [P] Implement the Node adapter in `apps/server/src/runtime/node.ts`
- [x] T015 Create the Hono app with a placeholder `GET /api/health` in `apps/server/src/app.ts` and the entry point choosing the adapter from `SERVER_RUNTIME` in `apps/server/src/main.ts`

**Checkpoint**: `bun run typecheck` and `bun run test` pass locally; the server starts on both runtimes.

---

## Phase 3: User Story 1 - One repository, one set of checks (Priority: P1) 🎯 MVP

**Goal**: One install and one command per check; CI runs them on every change, with server tests on Bun and Node.

**Independent Test**: Clean checkout → install, typecheck, test all pass; a PR with a failing test is reported failing per runtime (quickstart section B).

### Tests for User Story 1

- [x] T016 [P] [US1] Integration test helper that starts the server as a subprocess on a given runtime and waits for the port in `apps/server/test/helpers/spawn-server.ts`
- [x] T017 [US1] Integration test: server answers `GET /api/health` with its runtime name, run once per runtime, in `apps/server/test/health.int.test.ts`
- [x] T018 [P] [US1] Test that `env.ts` exits naming a missing variable and never prints secret values in `apps/server/test/env.test.ts`

### Implementation for User Story 1

- [x] T019 [US1] Confirm the existing conquest rules and bots suites, `tools/sim` and `apps/demo` build and pass under the new workspace (FR-007); fix only wiring, never behaviour
- [x] T020 [US1] Write the CI workflow (install with frozen lockfile, typecheck, lint, boundaries, unit tests, then a `runtime: [bun, node]` matrix for integration tests with PostgreSQL and Redis service containers, demo build) in `.github/workflows/ci.yml` (FR-005, FR-006, research R9)
- [x] T021 [US1] Pin all GitHub Actions by commit SHA in `.github/workflows/ci.yml`
- [x] T022 [US1] Push a scratch PR with a failing test, confirm both matrix legs report correctly, then close it and delete the branch

**Checkpoint**: User Story 1 is complete: CI is green on `main` for both runtimes.

---

## Phase 4: User Story 2 - Architectural boundaries are enforced (Priority: P2)

**Goal**: Every import rule in FR-009 and the runtime-global rule in FR-010 fail the build with a clear message.

**Independent Test**: One deliberate violation per rule is reported (quickstart section B, boundary check).

### Tests for User Story 2

- [x] T023 [P] [US2] Create one fixture violation per rule (game rules importing a non-engine package, bots importing another game, UI importing the server, platform importing a game, a package importing an app, `Bun` used outside the adapter) under `packages/config/test/fixtures/violations/`, excluded from the main scan
- [x] T024 [US2] Test that runs the boundary check against the fixtures and asserts every rule fires with file, import and rule name in `packages/config/test/boundaries.test.ts` (SC-004)

### Implementation for User Story 2

- [x] T025 [P] [US2] Write dependency-cruiser rules for FR-009 in `.dependency-cruiser.cjs`, including the single allowed type-only import of server route types by `packages/api-client`
- [x] T026 [P] [US2] Add ESLint `no-restricted-globals` for `Bun` with an override for `apps/server/src/runtime/bun.ts` in `eslint.config.js` (FR-010)
- [x] T027 [US2] Wire both into `bun run boundaries` in `package.json` and confirm the real repository passes

**Checkpoint**: User Stories 1 and 2 work; boundary failures block merges.

---

## Phase 5: User Story 3 - The operator brings the whole stack up with HTTPS (Priority: P3)

**Goal**: `docker compose up -d` on a fresh VPS gives a healthy HTTPS site on one origin, with the runtime chosen by one setting.

**Independent Test**: Quickstart section C on a real server.

### Tests for User Story 3

- [x] T028 [P] [US3] Integration test: health reports `503` naming `database` when PostgreSQL is unreachable and `cache` when Redis is unreachable, within 30 s, in `apps/server/test/health-deps.int.test.ts` (FR-016)
- [x] T029 [US3] Nightly Compose smoke test (build both server images, `docker compose up`, poll health on the internal network, tear down and remove volumes) in `.github/workflows/nightly.yml`

### Implementation for User Story 3

- [x] T030 [US3] Implement database and cache checks with 2 s timeouts and a 5 s cache in `apps/server/src/health.ts`, and use them in `apps/server/src/app.ts` (contracts/operations.md section 1)
- [x] T031 [P] [US3] Server Dockerfile with build argument `RUNTIME=bun|node` and a container health check in `apps/server/Dockerfile` (research R6)
- [x] T032 [P] [US3] Worker skeleton that connects to the database and cache and writes a heartbeat used by its health check in `apps/worker/src/main.ts` and `apps/worker/Dockerfile`
- [x] T033 [P] [US3] SvelteKit skeleton with a placeholder home page and a health check in `apps/web/` (`src/routes/+page.svelte`, `Dockerfile`)
- [x] T034 [US3] Compose file with `caddy`, `web`, `server`, `worker`, `postgres`, `redis`; internal network; only Caddy publishes 80/443; named volumes; restart policies; health checks; server image tag from `SERVER_RUNTIME` in `deploy/compose.yaml` (FR-012, FR-015, FR-017, FR-019)
- [x] T035 [P] [US3] Caddyfile routing `/` to web and `/api/*`, `/ws/*` to server, automatic HTTPS for `{$DOMAIN}`, HTTP to HTTPS redirect in `deploy/Caddyfile` (FR-013, FR-014)
- [x] T036 [P] [US3] Document every variable in `deploy/.env.example` (contracts/operations.md section 2)
- [ ] T037 [US3] Run quickstart section C on the VPS, including the runtime switch timing (SC-003, SC-007)

**Checkpoint**: The stack is live over HTTPS on both runtimes.

---

## Phase 6: User Story 4 - Versioned migrations (Priority: P4)

**Goal**: Ordered, idempotent, atomic migrations applied before the server starts.

**Independent Test**: Apply twice against an empty database; a broken migration leaves the database unchanged and the server does not start.

### Tests for User Story 4

- [x] T038 [P] [US4] Integration test: migrate on an empty database records every migration (data-model.md `MigrationRecord.id`, `MigrationRecord.hash`); a second run applies nothing; in `packages/db/test/migrate.int.test.ts`
- [x] T039 [P] [US4] Integration test: a fixture migration that fails part-way leaves no changes and exits non-zero naming the migration, and two concurrent runs serialise, in `packages/db/test/migrate-failure.int.test.ts` (FR-024, FR-025)

### Implementation for User Story 4

- [x] T040 [P] [US4] Create `packages/db` with `package.json`, an empty `src/schema.ts` and `drizzle.config.ts` (research R7)
- [x] T041 [US4] Implement the migrate script with a PostgreSQL advisory lock and per-migration transaction in `packages/db/src/migrate.ts`
- [x] T042 [US4] Generate and commit the initial migration in `packages/db/drizzle/`
- [x] T043 [US4] Add a one-shot `migrate` service to `deploy/compose.yaml` and make `server` and `worker` depend on its successful completion

**Checkpoint**: Schema changes ship through migrations only.

---

## Phase 7: User Story 5 - Nightly backups that are proven to restore (Priority: P5)

**Goal**: Nightly consistent dumps with manifest, retention, off-server copy, one-command restore, weekly drill, status on the health endpoint.

**Independent Test**: Quickstart section D.

### Tests for User Story 5

- [x] T044 [US5] Nightly job: take a backup, restore it into a scratch database, assert manifest checks pass, drop the scratch database, in `.github/workflows/nightly.yml`
- [x] T045 [P] [US5] Unit test of the backup status rules (`ok`, `stale` after 26 h, `failing` on a failed drill) in `apps/server/test/backup-status.test.ts` (data-model.md BackupStatus)

### Implementation for User Story 5

- [x] T046 [P] [US5] Backup script: `pg_dump -Fc` and row counts in one repeatable-read transaction, manifest with `BackupManifest.sha256`, `BackupManifest.schemaVersion`, `BackupManifest.rowCounts`, `BackupManifest.generation` (data-model.md), retention 7 daily + 4 weekly pruned only after success, in `deploy/backup/backup.sh`
- [x] T047 [P] [US5] Off-server copy step calling `BACKUP_OFFSITE_CMD` after encrypting to `BACKUP_ENCRYPTION_RECIPIENT`, setting `BackupManifest.offsite`, in `deploy/backup/backup.sh` (the real target is decided: S3-compatible object storage at a different company from the VPS provider, Mihailo, 2026-12-18, spec FR-027)
- [x] T048 [P] [US5] List script showing date, size and checksum status in `deploy/backup/list.sh`
- [x] T049 [P] [US5] Restore script that refuses a non-empty target without `--force` in `deploy/backup/restore.sh` (FR-029)
- [x] T050 [US5] Drill script writing `DrillResult` (data-model.md) and dropping the scratch database in `deploy/backup/drill.sh` (FR-030)
- [x] T051 [US5] Scheduler loop (nightly backup at `BACKUP_TIME_UTC`, weekly drill) in `deploy/backup/schedule.sh` and the `backup` service in `deploy/compose.yaml`
- [x] T052 [US5] Read the latest manifest and drill result from the read-only backup volume and report `backup` on the health endpoint in `apps/server/src/health.ts` (FR-031)

**Checkpoint**: All five stories work independently.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [ ] T053 Run the full quickstart (sections B, C, D) on the real VPS and record the acceptance check results in the milestone PR (SC-001, quickstart section E)
- [ ] T054 [P] Time a new-developer run of quickstart section B on a clean machine (SC-002) and fix any step that fails
- [x] T055 Re-run the plan's Constitution Check and update `specs/001-foundation/plan.md` if anything changed
- [ ] T056 Remove scratch containers, volumes, databases and branches created during validation
- [x] T057 [P] `bun run boundaries` and the two dependency-cruiser tests of `@chosen8/config` fail on Node 24.14.0 with `Cannot read properties of undefined (reading 'readFile')` under `packages/config/ts6-hook.mjs` (reported on PR #20; they pass on Node 24.22.1 and in CI). Make the hook work on every Node 24 release, or state the lowest supported Node version in the root `package.json` (`engines`) and the README and have the script say so when it is too old
- [ ] T058 [P] The server and worker images install every workspace's production dependencies (`bun install --frozen-lockfile --production` over the whole repository in `apps/server/Dockerfile` and `apps/worker/Dockerfile`), so they carry packages they never load (found in the review of PR #23, where the migrate image is fixed). Install only what each image's workspace needs, and record the image sizes before and after in the PR. The worker image has the gap the server image had until PR #35 (its runtime stage takes no `packages/`), harmless only while the worker imports no workspace package: give it the same fix here
  - As built so far (PR #29): the worker image installs only its own workspace's production dependencies and went from 432 MB to 189 MB. The server image went from 434 MB to 426 MB on Bun (504 MB to 496 MB on Node): it still installs the production dependencies of every workspace it copies, so it still carries packages it never loads (TypeScript, the esbuild and rolldown builds, Svelte, drizzle-kit). Left to do: the server image.
- [x] T059 Lead: an image that cannot start is found only by the nightly run. The server image on `main` could not start from PR #33 until PR #35 (`Cannot find package '@chosen8/db'`: the runtime stages copied no `packages/`), and no check on either PR built it. Run the Compose smoke test also on a pull request that changes an image's inputs (a `Dockerfile`, `deploy/**`, a `package.json`, `bun.lock`, the workflow itself), without the nightly-only jobs (the 10,000-match simulation), in `.github/workflows/nightly.yml` or a workflow of its own. After PR #35 and PR #36 have merged, since both edit that file
- [ ] T060 [P] Tests that fail by a time limit when the machine is busy, each seen on 2026-12-17 while several suites ran at once and passing alone or in CI: `packages/config/test/env.test.ts` (in the review of PR #33) and `test/boundaries.test.ts` (30 s limit, 45 s alone under load); `apps/server/test/health-deps.int.test.ts` (10 s health limit) and `packages/platform/test/mail/smtp.wire.test.ts` (`ESOCKET` connecting to the test's own local server), both in a local `bun run test` on PR #39. Give each a limit that fits what it does (or make it do less), so that a red local run means a fault; no retry that would hide a real failure
- [ ] T061 After wave 6 (review of PR #29, rounds 2 and 3): when the off-server copy of a backup fails, retry only the copy of the backup that exists, in `deploy/backup/backup.sh` and `schedule.sh`, and write the result into its manifest's `offsite`. As built in PR #29 a whole new backup is taken after `BACKUP_RETRY_SECONDS`, hourly until the copy works: every retry is a full dump of the production database, and a copied dump whose manifest failed leaves a dump without a manifest at the target each time. To be built before a real off-server target is in use. FR-027's target is decided (S3-compatible object storage at a different company from the VPS provider, Mihailo, 2026-12-18), so nothing in this task waits on the owner any more. Also remove drill history files (`drill-<time>.json`) older than 28 days, keeping `drill-latest.json`: as built they are never pruned, and after a failing drill hourly retries add 24 a day (ruling of round 3).
- [ ] T062 [P] On Windows the junctions under `apps/web/node_modules` point to a path with a lower-case drive letter, so the build holds two copies of the framework's `redirect` and `fail` classes and every form action answers 500 (found building PR #38; CI on Linux is not affected). Find what writes the junctions with that spelling and make a fresh Windows checkout run the web app's form actions and `bun run test:e2e` without a manual step, or document the one step in `specs/001-foundation/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies.
- **Foundational (Phase 2)**: depends on Setup; blocks all stories.
- **US1 (Phase 3)**: after Foundational.
- **US2 (Phase 4)**: after Foundational; independent of US1 except that CI (T020) runs its check.
- **US3 (Phase 5)**: after Foundational.
- **US4 (Phase 6)**: after Foundational; T043 edits the Compose file from US3.
- **US5 (Phase 7)**: needs the Compose stack (US3) and a migrated database (US4).
- **Polish (Phase 8)**: after all stories.

### Within Each User Story

- Tests are written first and fail before implementation.
- T034 (Compose file) is edited again by T043 and T051; do these in order, not in parallel.

### Parallel Opportunities

- T004 and T007; T010, T011, T013, T014; T025 and T026; T031, T032, T033, T035, T036; T046 to T049.
- US2 and US3 can proceed in parallel after Phase 2. Keep at most two heavy jobs (image builds, Compose stacks, test suites) running at once on the development machine.

---

## Parallel Example: User Story 3

```bash
Task: "Server Dockerfile with build argument RUNTIME in apps/server/Dockerfile"
Task: "Worker skeleton in apps/worker/src/main.ts and apps/worker/Dockerfile"
Task: "SvelteKit skeleton in apps/web/"
Task: "Caddyfile in deploy/Caddyfile"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 and Phase 2.
2. Phase 3 (US1): CI green on both runtimes.
3. Stop and validate with quickstart section B.

### Incremental Delivery

1. US1 → checks in place.
2. US2 → boundaries enforced (do before any engine or platform package is written, so 002 starts under the rules).
3. US3 → stack live over HTTPS.
4. US4 → migrations ready for 003 and 004.
5. US5 → backups and drill; then the acceptance check (T053).

---

## Notes

- [P] tasks touch different files and have no dependencies on unfinished tasks.
- Commit after each task or logical group, through a branch and pull request after the initial commit.
- Delete scratch branches, containers and volumes right after each check.
