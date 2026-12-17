# Feature Specification: Foundation (monorepo, CI, deployment stack, migrations, backups)

**Feature Branch**: `001-foundation` (feature folder only; no git branch was created for this spec)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M0: monorepo workspaces, CI on Bun and Node, import-boundary rules, Docker Compose stack with reverse proxy and HTTPS, database migrations, runtime adapters, nightly backups with tested restore. Stories are from the operator's and developer's point of view."

## User Scenarios & Testing *(mandatory)*

The actors are the **developer** (anyone changing code in the repository, including agents) and the **operator** (the owner running the platform on their own server). Nothing in this feature is visible to players.

### User Story 1 - One repository, one set of checks (Priority: P1)

A developer clones the repository, installs everything with one command, and runs type checking and all tests with one command each. The same checks run automatically for every proposed change and for the main line, on both supported server runtimes (the primary runtime and the fallback runtime named in the constitution), and a change shows as failing when any check fails on either runtime. The code that already exists (the Lanternreach rules core and bots, the simulator and the single-player demo) keeps passing its own tests and builds inside the new workspace setup.

**Why this priority**: Every later feature is built and verified through this. Without one repeatable set of checks, nothing else can be called done (constitution principle IV).

**Independent Test**: From a clean checkout on a fresh machine, follow the quickstart: install, typecheck and test all succeed; push a branch with a deliberately failing test and see the automated checks report failure on both runtimes.

**Acceptance Scenarios**:

1. **Given** a clean checkout and the documented prerequisites, **When** the developer runs the install command, **Then** all workspaces install from the committed lockfile without changing it.
2. **Given** an installed checkout, **When** the developer runs the typecheck command and the test command, **Then** both finish successfully and cover every workspace, including the existing game packages and the demo.
3. **Given** a proposed change that breaks a test, **When** the automated checks run, **Then** the change is reported as failing, with the failing test named, for the runtime(s) on which it fails.
4. **Given** a proposed change that passes on the primary runtime but fails on the fallback runtime, **When** the checks run, **Then** the change is reported as failing.

---

### User Story 2 - Architectural boundaries are enforced, not remembered (Priority: P2)

A developer who imports a game from an engine or platform package, imports anything from an app, or uses a runtime-specific global outside the one adapter location gets a failing check that names the file, the import and the rule broken. This keeps the engine free of any game (constitution principle III) and the server portable between runtimes (principle VII).

**Why this priority**: These rules are cheap to enforce on day one and expensive to restore once broken; every later feature relies on them.

**Independent Test**: Add one deliberate violation per rule in a scratch change and run the boundary check; each violation is reported, and removing it makes the check pass.

**Acceptance Scenarios**:

1. **Given** a game's rules package, **When** it imports anything other than the engine contract package, **Then** the boundary check fails and names the rule "game rules may import only the engine".
2. **Given** any engine or platform package, **When** it imports a game, **Then** the boundary check fails.
3. **Given** any package, **When** it imports from an app (other than the single permitted type-only import of the server's route types by the typed API client), **Then** the boundary check fails.
4. **Given** server code outside the runtime adapter files, **When** it references the primary runtime's global object, **Then** the check fails and names the file and line.

---

### User Story 3 - The operator brings the whole stack up with HTTPS (Priority: P3)

The operator points the platform's domain at their server, sets the required configuration values, and starts the whole stack with one command: reverse proxy, web front end, game server, background worker, database and cache. The site answers on HTTPS with a valid certificate on one origin: pages at `/`, the server's HTTP interface under `/api` and its realtime connections under `/ws`. A health address reports whether the server can reach the database and the cache. The operator chooses which runtime the server runs on with a single setting and can switch by changing it and restarting.

**Why this priority**: It is the first half of the milestone's acceptance check and the base every live feature deploys onto. It comes after Stories 1-2 because it needs a working build.

**Independent Test**: On a fresh server with the domain's DNS pointed at it, follow the quickstart's deployment section and check the health address over HTTPS; then switch the runtime setting, restart, and check again.

**Acceptance Scenarios**:

1. **Given** a fresh server with the container engine installed, the domain pointed at it and the configuration filled in, **When** the operator runs the start command, **Then** within 10 minutes every service reports healthy and the health address answers over HTTPS with a certificate valid for the domain.
2. **Given** the stack is running, **When** a browser requests the site over plain HTTP, **Then** it is redirected to HTTPS.
3. **Given** the stack is running, **When** the database is stopped, **Then** the health address reports unhealthy within 30 seconds and names the database as the failing dependency.
4. **Given** a required configuration value is missing, **When** the stack starts, **Then** the affected service refuses to start and its log names the missing value (and never prints any secret value).
5. **Given** the server runs on the primary runtime, **When** the operator sets the runtime setting to the fallback runtime and restarts, **Then** the server comes back healthy with no other change.

---

### User Story 4 - The database schema evolves through versioned migrations (Priority: P4)

A developer changes the database schema by adding a numbered migration to the repository. Migrations apply in order with one command, and automatically on deployment before the server accepts traffic. Running them again changes nothing. A failed migration leaves the database as it was and stops the deployment.

**Why this priority**: Accounts (003) and live play (004) are the first features that store data; they need this in place but it is only useful once a deployable stack exists.

**Independent Test**: Against an empty database, apply all migrations, apply them again, then add a deliberately broken migration and confirm the database is unchanged and the server did not start.

**Acceptance Scenarios**:

1. **Given** an empty database, **When** migrations are applied, **Then** every migration in the repository is applied in order and recorded as applied.
2. **Given** a fully migrated database, **When** migrations are applied again, **Then** nothing changes and the command reports that there was nothing to apply.
3. **Given** a migration that fails part-way, **When** it is applied during deployment, **Then** none of that migration's changes remain, the failure is logged with the migration's name, and the server does not start against the partially migrated schema.

---

### User Story 5 - Nightly backups that are proven to restore (Priority: P5)

Every night the database is backed up automatically, and a copy is kept off the server. The operator can list backups and restore any of them into a database with one documented command. A scheduled restore drill restores the latest backup into a scratch database and verifies it, so the operator knows the backups work before they are needed. The health address shows the age of the last good backup.

**Why this priority**: It completes the milestone's acceptance check ("a backup restores") and protects stored match results, which ratings must be recomputable from (principle V). It is last because there is little data to lose until 003 and 004 ship.

**Independent Test**: Run a backup on demand, restore it into an empty database, and compare the restored database with the original; then delete the scratch database and check the drill's recorded result.

**Acceptance Scenarios**:

1. **Given** the stack has been running past the nightly backup time, **When** the operator lists backups, **Then** a backup from that night exists both on the server and in the off-server location.
2. **Given** a backup file, **When** the operator runs the restore command against an empty database, **Then** the restored database has the same migration history and the same row count in every table as the source had at backup time.
3. **Given** the scheduled restore drill runs, **When** the restore or its verification fails, **Then** the failure is recorded and the health address reports the backup state as failing.
4. **Given** no backup has succeeded for more than 26 hours, **When** the health address is checked, **Then** it reports the backup state as stale.

---

### Edge Cases

- The certificate authority is unreachable or rate-limits issuance on first start: the stack still starts, the health check over plain loopback still works, and the proxy retries issuance; the log says why HTTPS is not yet available.
- The disk fills up: the backup job fails loudly (recorded, health reports it) instead of writing a truncated file; old backups beyond retention are pruned before new ones are written only if the new backup then succeeds.
- A backup runs while migrations are being applied: the backup is a consistent snapshot of one schema version (taken in a single transaction), never a mix.
- A restore is accidentally pointed at the live database: the restore command refuses a non-empty target unless an explicit override is given.
- Two deployments start at once: migrations take a lock so only one applies them; the other waits or exits with a clear message.
- The lockfile is out of date with a workspace's declared dependencies: install in the automated checks fails rather than silently updating the lockfile.
- The fallback runtime lacks an API that the primary runtime has (or the reverse): such code must live in the adapter files; the check in Story 2 enforces this.

## Requirements *(mandatory)*

### Functional Requirements

**Repository and checks**

- **FR-001**: The repository MUST hold all apps, shared packages, games, tools and specs in one workspace-based layout as listed in the constitution's "Repository layout".
- **FR-002**: A developer MUST be able to install all workspaces with one command, and run typecheck, all tests, and the boundary check with one command each, from the repository root.
- **FR-003**: Installation MUST use a committed lockfile and MUST fail, rather than modify the lockfile, when the lockfile does not match the declared dependencies.
- **FR-004**: Every third-party dependency MUST be pinned to an exact version.
- **FR-005**: Automated checks MUST run on every proposed change and on every update of the main line, and MUST include install, typecheck, all tests, and the boundary check.
- **FR-006**: Server tests MUST run on both supported runtimes; a failure on either runtime MUST mark the change as failing.
- **FR-007**: The existing Lanternreach rules core, its bots, the simulator and the single-player demo MUST keep passing their tests and building inside the new workspace setup.
- **FR-008**: Local test commands MUST use at most two worker processes by default (constitution, "Development machine").

**Boundaries**

- **FR-009**: The boundary check MUST fail when: a game's rules package imports anything other than the engine contract package; a game's bots import anything other than that game's rules and the engine; a game's UI imports anything other than that game's rules, the shared UI kit and the engine; any engine or platform package imports any game; or any package imports from an app, except one type-only import of the server's route types by the typed API client.
- **FR-010**: References to the primary runtime's global object MUST be allowed only in the server's runtime adapter files; anywhere else the check MUST fail.
- **FR-011**: Each boundary failure MUST name the offending file, the import or reference, and the rule broken.

**Deployment stack**

- **FR-012**: The operator MUST be able to start the whole stack (reverse proxy, web, server, worker, database, cache) with one command on a single server.
- **FR-013**: The stack MUST serve everything on one origin: web pages at `/`, the server's HTTP interface at `/api/*`, and realtime connections at `/ws/*`.
- **FR-014**: The proxy MUST obtain and renew a certificate for the configured domain automatically and MUST redirect plain HTTP to HTTPS.
- **FR-015**: The database and the cache MUST NOT be reachable from outside the server; only the proxy listens on public ports.
- **FR-016**: The server MUST expose a health address that reports overall status and the status of the database, the cache and the backups (age of the last good backup and last drill result), and MUST report unhealthy within 30 seconds of a dependency becoming unreachable.
- **FR-017**: Every service MUST have a container health check, and the stack MUST restart a service that exits unexpectedly.
- **FR-018**: All configuration MUST come from the environment; secrets MUST NOT be stored in the repository; a service MUST refuse to start when a required value is missing and MUST log the missing value's name without printing any secret.
- **FR-019**: The server MUST run on either supported runtime, chosen by one deployment setting, with identical behaviour on the health address and in the test suite.
- **FR-020**: Runtime-specific code (starting the HTTP listener and attaching realtime connections) MUST be confined to one adapter per runtime behind one shared interface.
- **FR-021**: All services MUST write logs to standard output so the container engine collects them.

**Migrations**

- **FR-022**: Schema changes MUST be versioned migrations stored in the repository and applied in order.
- **FR-023**: Applying migrations MUST be idempotent: a second run changes nothing and reports nothing to apply.
- **FR-024**: Each migration MUST apply atomically; on failure no part of it remains, and the deployment MUST stop before the server accepts traffic.
- **FR-025**: Migrations MUST be applied automatically on deployment before the server starts, and concurrent attempts MUST be serialised.

**Backups and restore**

- **FR-026**: The database MUST be backed up automatically every night as a consistent snapshot.
- **FR-027**: Backups MUST be kept for 7 daily and 4 weekly generations on the server, and each backup MUST also be copied to [NEEDS CLARIFICATION: where should off-server backup copies be stored (for example a second server, an object-storage bucket from a named provider, or the owner's own machine), and who pays for it?].
- **FR-028**: Every backup MUST carry a checksum, and listing backups MUST show date, size and whether the checksum verifies.
- **FR-029**: The operator MUST be able to restore any listed backup with one documented command; the command MUST refuse to restore into a non-empty database unless explicitly overridden.
- **FR-030**: A restore drill MUST run automatically at least weekly: restore the latest backup into a scratch database, verify the migration history and per-table row counts against the values recorded at backup time, record the result, and remove the scratch database.
- **FR-031**: Backup and drill failures MUST be recorded and reflected on the health address (FR-016); a missing backup for more than 26 hours MUST be reported as stale.

### Key Entities *(include if feature involves data)*

- **Migration record**: one applied migration: its identifier, its checksum and when it was applied. The ordered set of records is the database's schema version.
- **Backup**: one consistent database snapshot: when it was taken, size, checksum, the schema version it contains, per-table row counts at backup time, and where copies are stored.
- **Restore drill result**: one drill run: which backup it used, when it ran, pass or fail, and the reason for a failure.
- **Runtime setting**: the deployment value that chooses the server's runtime.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M0 acceptance check): The stack started with one command serves a healthy status over HTTPS; the automated checks are green on both runtimes for the main line; a backup restores. All three are run for real and their results recorded.
- **SC-002**: A developer new to the repository goes from a clean checkout to all checks passing in under 15 minutes by following the quickstart, excluding download time.
- **SC-003**: On a fresh server with DNS already pointed, the operator goes from an empty server to a healthy HTTPS site in under 30 minutes by following the quickstart.
- **SC-004**: 100% of deliberately introduced boundary violations (at least one per rule in FR-009 and FR-010) are reported by the check.
- **SC-005**: The automated checks for one change complete in under 10 minutes.
- **SC-006**: A restored backup matches its source in migration history and in row count for 100% of tables.
- **SC-007**: Switching the server's runtime takes under 10 minutes from setting change to healthy status.
- **SC-008**: No more than 24 hours of committed data can be lost to a total loss of the server (one nightly backup interval).

## Assumptions

- The operator's server runs Linux with a container engine and Compose available; the owner has root access and controls DNS for chosen8.com.
- At launch everything runs on a single server and a single game-server process; scaling out is out of scope.
- Losing up to 24 hours of data in a total-loss disaster is acceptable at launch; continuous archiving (point-in-time recovery) is out of scope.
- Backup alerting beyond the health address (email or chat alerts) is out of scope for this feature; the operator or an external uptime monitor watches the health address.
- Bun is not yet installed on the development machine; installing it is part of this milestone. The existing code currently uses npm workspaces on Node; this feature moves it to the workspace setup chosen in the plan without changing its behaviour.
- Feature placeholders (for example empty `packages/engine`) are created by the features that own them (002 onward), not here, except where a check needs a placeholder to have something to check.
- Archiving the old `thechosen8/game` repository is not part of this feature.
