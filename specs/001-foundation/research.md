# Research: Foundation

**Feature**: 001-foundation | **Date**: 2026-12-17

Version numbers below are not verified. Every version is confirmed at install time and pinned exactly (constitution VII); where the source research named a version it is quoted only as "reported" and must be checked.

## R1. Workspace manager and the move from npm

- **Decision**: Bun workspaces as the primary package manager (one root `package.json` with a `workspaces` list, one `bun.lock`). Node 24 remains supported for running code. The current npm workspace (`games/*/*`, `apps/*`) is migrated: the workspace globs become `apps/*`, `packages/*`, `games/*/*`, `tools/*`, and `package-lock.json` is replaced by Bun's lockfile in the same change.
- **Rationale**: The reviewed plan names Bun workspaces. Installing with Bun and running on either runtime is the plan's stated model.
- **Alternatives considered**: Keep npm workspaces (works today, but the plan chose Bun and keeping two lockfiles invites drift); pnpm (strict, fast, but a third tool for no requirement).
- **Check at install time**: Bun's frozen-lockfile flag name; that `bun install` handles the existing Svelte/Vite demo without changes.
- **Confirmed at install time (2026-12-17)**: Bun `1.4.5` (`bun install --frozen-lockfile`). Bun isolates workspace `node_modules`, so `apps/demo/scripts/verify.ts` checks `apps/demo/node_modules/vite/bin/vite.js` with fallback to root `node_modules`.

## R2. TypeScript configuration

- **Decision**: Keep the existing `tsconfig.base.json` settings (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly`) and move them into `packages/config` so every workspace extends one file. TypeScript source runs directly (type stripping) on both runtimes; nothing is transpiled for the server except the web app's own build.
- **Rationale**: The existing code already uses these settings and `.ts` import specifiers that both Node 24 and Bun run directly. `erasableSyntaxOnly` keeps the code runnable without a build step on Node.
- **Alternatives considered**: A bundling build step for the server (more moving parts, slower CI).
- **Check at install time**: the repository currently declares TypeScript `^7.0.2`; confirm the exact version, that the Svelte checker in the demo works with it, and pin it exactly.
- **Confirmed at install time (2026-12-17)**: Root pinned to `typescript@7.0.2`; `apps/demo` pinned to `typescript@6.0.3` for `svelte-check@4.8.1`.

## R3. Test runner

- **Decision**: Vitest for all new packages, run on Node, limited to two workers (`--maxWorkers=2` locally). Server integration tests start the server as a subprocess on Bun and on Node and test it over HTTP, so the server is exercised on both runtimes while the test runner itself stays on Node. The existing conquest packages keep their `node:test` suites; the root `test` command runs every workspace's own `test` script, so both coexist until a later feature migrates them.
- **Rationale**: The architecture draft specifies Vitest on Node plus server-as-subprocess on both runtimes. Rewriting the existing, passing conquest tests is not needed for this milestone (constitution VII: build nothing a spec does not ask for).
- **Alternatives considered**: Bun's built-in test runner (would run tests only on Bun); Node's `node:test` everywhere (no watch UI, weaker mocking, but viable; rejected to follow the draft).
- **Check at install time**: Vitest version and its worker-limit flag name.
- **Confirmed at install time (2026-12-17)**: `vitest@5.1.2` with `test.maxWorkers: 2` in `packages/config/vitest.config.ts`. Root `bun run test` runs workspace `test` scripts sequentially (`packages/config/run-workspace-tests.ts`) so concurrent workspaces never exceed the two-worker cap.

## R4. Boundary enforcement

- **Decision**: `dependency-cruiser` with one rule per FR-009 line, run as `bun run boundaries` and in CI. ESLint `no-restricted-globals` forbids the `Bun` global everywhere except `apps/server/src/runtime/bun.ts` (FR-010).
- **Rationale**: Both named in the architecture draft. dependency-cruiser reports file, import and rule name (FR-011).
- **Alternatives considered**: TypeScript project references (enforce direction but not "only the engine"); ESLint `import/no-restricted-paths` alone (harder to express "may import only X").
- **Check at install time**: dependency-cruiser's support for TypeScript `.ts` import specifiers and workspace package names.
- **Confirmed at install time (2026-12-17)**: Pinned `dependency-cruiser@18.9.1`, `eslint@10.17.0`, and `@typescript-eslint/parser@8.76.0` in `packages/config` alongside `typescript@6.0.3` (matching `apps/demo`), because neither `dependency-cruiser@18.9.1` nor `@typescript-eslint/parser@8.76.0` supports root's `typescript@7.0.2`. `packages/config/ts6-hook.mjs` uses Node's `module.registerHooks` to point `dependency-cruiser` at `packages/config`'s TypeScript 6.0.3 so `.ts` files and `tsPreCompilationDeps` (type-only imports) are cruised without downgrading root `typescript@7.0.2`.

## R5. Runtime adapters

- **Decision**: One interface `RuntimeAdapter` in `apps/server/src/runtime/adapter.ts` with `serve(app, port)` and `upgradeWebSocket(...)`; implementations in `bun.ts` (Hono's Bun helpers) and `node.ts` (`@hono/node-server` and `@hono/node-ws`). The entry point picks one from the `SERVER_RUNTIME` setting. Redis uses `ioredis` and PostgreSQL uses the `postgres` driver on both runtimes; Bun's built-in Redis and SQL clients are not used.
- **Rationale**: Constitution VII and the plan: runtime-specific code in one adapter. The draft notes the Hono WebSocket helpers differ by runtime and must be verified.
- **Alternatives considered**: Run only on Bun (no fallback, against the plan's risk note about a reported Bun WebSocket reconnect memory leak); checked again on 2026-12-17: no open issue matches that exact report, but Bun 1.4.x had several real WebSocket and socket memory leaks fixed between September and November 2026 (a server leak on every `reload()`, a client socket leak after `pause()`, a `node:net` reconnect leak); the latest release then was 1.4.5. The owner kept the Node fallback as insurance until Bun's WebSocket server has proven itself under the M6 soak test; run only on Node (gives up Bun's reported throughput advantage; the plan chose Bun in production).
- **Check at install time**: current export names of Hono's Bun WebSocket helper and `@hono/node-ws`'s `createNodeWebSocket`.
- **Confirmed at install time (2026-12-17)**: Pinned `hono@4.13.27` (instead of `5.0.3`) because `@hono/node-ws@1.3.2` declares `peerDependencies.hono: "^4.6.0"` and `hono@5` removed `hono/bun` into a separate `@hono/bun` package; `hono@4.13.27` keeps `upgradeWebSocket` and `websocket` built into `hono/bun` and satisfies both `@hono/node-server@2.1.13` and `@hono/node-ws@1.3.2`. Also pinned `ioredis@6.2.0`, `postgres@4.3.0`, `zod@4.6.7`, `@types/node@26.6.12`, `@types/bun@1.4.5`.

## R6. Container images and Compose layout

- **Decision**: Compose file and proxy config live in `deploy/`. One `Dockerfile` per app; the server image is built twice from the same Dockerfile with a build argument selecting the base image (Bun or Node), tagged `server:<version>-bun` and `server:<version>-node`; `SERVER_RUNTIME` in `.env` selects the tag. Services: `caddy`, `web`, `server`, `worker`, `postgres`, `redis`, `backup`. Only `caddy` publishes ports 80 and 443. Named volumes for PostgreSQL data, Redis data, Caddy data, and backups.
- **Rationale**: The plan fixes Caddy, Compose and one origin. Separate images per runtime make the switch an image change (the draft's M6 check: "a switch to Node by image tag").
- **Alternatives considered**: One image containing both runtimes (larger image, ambiguous which runs); Traefik or nginx (Caddy issues certificates automatically with less configuration and is the plan's choice).
- **Check at install time**: Caddy, PostgreSQL and Redis image versions; PostgreSQL major version (pin the major so backups restore into the same major).
- **Confirmed at install time (2026-12-17)**: Pinned exact Alpine image tags across `deploy/compose.yaml`, `apps/*/Dockerfile`, and `.github/workflows/ci.yml`: `oven/bun:1.4.5-alpine`, `node:24.24.0-alpine`, `caddy:2.11.9-alpine`, `postgres:17.12-alpine`, `redis:7.4.12-alpine`. All application containers run as non-root (`USER bun` / `USER node`).

## R7. Migrations

- **Decision**: Drizzle Kit generates SQL migration files from the Drizzle schema in `packages/db`; the files are committed and reviewed. A small migrate script in `packages/db` applies them with Drizzle's migrator inside a PostgreSQL advisory lock. In Compose a one-shot `migrate` service runs first; `server` and `worker` depend on it completing successfully.
- **Rationale**: Drizzle is the constitution's ORM. Applying committed SQL (rather than pushing the schema) gives reviewable, ordered, idempotent migrations (FR-022 to FR-025). PostgreSQL runs DDL in transactions, so a failed migration rolls back (FR-024).
- **Alternatives considered**: `drizzle-kit push` (no history, unsafe in production); hand-written SQL with a custom runner (more code).
- **Check at install time**: the research reported Drizzle 0.45.x as stable and 1.0 in release candidates; confirm, pin the stable line, and confirm the migrator wraps each migration in a transaction (otherwise the migrate script does it).
- **Confirmed at install time (2026-12-17)**: Pinned `drizzle-orm@0.45.4` and `drizzle-kit@0.31.11` with `postgres@4.3.0`. `packages/db/src/migrate.ts` is the runner that writes Drizzle's `drizzle.__drizzle_migrations` ledger table (`id`, `hash`, `created_at` storing the journal's `when` timestamp so Drizzle tooling stays compatible). Each pending migration acquires `pg_advisory_xact_lock(80080001)` inside its transaction, re-reads and verifies recorded SHA-256 hashes (failing if the DB is ahead of the journal or a hash changed), and runs the SQL and ledger insert atomically — because migrations run in a transaction, `CREATE INDEX CONCURRENTLY` cannot be used inside a migration file.

## R8. Backups

- **Decision**: A `backup` service (PostgreSQL client image plus a small shell script and a scheduler loop) runs `pg_dump` in custom format nightly inside one repeatable-read transaction, writes a manifest next to the dump (timestamp, size, SHA-256, last migration id, per-table row counts taken in the same transaction), prunes to 7 daily + 4 weekly, and copies dump and manifest to the off-server target. A weekly drill restores the latest dump with `pg_restore` into a scratch database on the same PostgreSQL server, compares migration ledger and row counts with the manifest, writes the result, and drops the scratch database. The server's health endpoint reads the latest manifest and drill result from the backup volume (mounted read-only).
- **Rationale**: Simplest approach that meets FR-026 to FR-031 and an RPO of 24 hours (assumption in the spec). Row counts taken inside the dump's own transaction make the comparison exact.
- **Alternatives considered**: WAL archiving and point-in-time recovery with pgBackRest or WAL-G (better RPO, much more to run; revisit before public launch if 24 hours is too much); volume snapshots at the VPS provider (depends on one vendor, not testable locally).
- **Decided while building (2026-12-17, review of PR #29)**. The plan left these open; each follows the approved behaviour.
  - *Nothing waits without a limit.* Every connection has `PGCONNECT_TIMEOUT` (10 s) and TCP keepalives on both sides (a silent server is noticed after about a minute); one setting, `BACKUP_TIMEOUT_SECONDS` (default 7200), bounds a whole backup and a whole drill. BusyBox `timeout` is not used: it leaves a watcher process behind for every call, so the scripts watch the clock themselves.
  - *A failure is recorded before anything else is tried.* The failure line goes to stderr first, then the temporary files are removed (which frees what a partial dump took), then `backup-error.json` is written. On a volume with no room at all the record is left empty, which the health endpoint reads as `failing`; on a read-only volume nothing can be recorded and only the line and the exit status say so.
  - *The PostgreSQL tools' own messages are not shown.* They name the host. The scripts keep them in a private file and print a reason drawn from it (`database_auth_failed`, `database_unreachable`, `database_connection_lost`, `no_space_left`, ...).
  - *Row counts.* One generated statement per table (`format('%I')`, run with psql's `\gexec`) inside the dump's transaction, the result carried as JSON, so any table name works. A count is waited for as long as the backup's time limit allows; the manifest is written only when every table has its count.
  - *`takenAt`* is the start of the dump transaction as PostgreSQL reports it. One backup runs at a time on a volume, and likewise one drill and one restore: each takes a kernel lock (`flock`) on a file in the backup volume (`.backup.lock`, `.drill.lock`, `.restore.lock`), so the lock holds for every container that mounts the volume, is taken in one step and ends with the process that holds it; the files stay. A run that is refused (`backup_already_running`, `drill_already_running`, `restore_already_running`) changes nothing and records nothing: the run that holds the lock reports its own outcome. A run ends only once the clock has left its second, so two backups never share a name, and two drills never a history file.
  - *Order.* Dump and manifest (`offsite: null`) are moved into place, retention runs, then the copy is made and the manifest rewritten. A failed copy writes `offsite: { target, copiedAt: null, error }` and an error record, exits non-zero and keeps the local backup.
  - *Off-server copy.* The dump and then the manifest are each encrypted with `age` and handed to the command as `sh -c "$BACKUP_OFFSITE_CMD" backup-offsite <path>`; the file's name is the one to keep (`<stem>.dump.age`, `<stem>.json.age`). The manifest copied is the one from before the copy, so it says `offsite: null`. The command's output is discarded, because it may name the target. `BACKUP_OFFSITE_TARGET` is a label for `offsite.target`, limited to letters, digits, dot, hyphen and underscore so that it cannot hold an address.
  - *Retention.* One generation per day: of several backups taken on one day the newest counts. Kept are the newest 7 days that have a `daily` and the newest 4 that have a `weekly`. A backup taken on a Sunday (UTC) is `weekly`, whoever started it (ruled in review round 2 of PR #29); on any other day it is `daily`. Only a whole backup counts, a readable manifest with its dump: a manifest whose dump is missing holds no day's place. A manifest that cannot be read, a manifest without its dump, and a dump without a readable manifest are removed once the file is older than 28 days, and each removal is logged. Only files named like a backup (`YYYY-MM-DDTHHMMSSZ.json` or `.dump`) are ever touched or read as one.
  - *Schedule.* The backup runs once `BACKUP_TIME_UTC` has passed and the day has no completed backup taken at or after that time (a run by hand earlier in the day does not replace the scheduled one). A failed backup is tried again after `BACKUP_RETRY_SECONDS` (default 3600), whatever the time of day by then: a backup that failed at 23:30 is tried at 00:30. With a copy command set, a backup whose off-server copy failed counts as failed here, and the retry takes a new backup and copies that (T061 changes this to a retry of the copy alone). The drill is due at the scheduler's next look whenever a whole backup exists and the latest drill result is missing, unreadable, failed (an interrupted drill is recorded as failed) or older than 7 days, and on Sunday once that day's backup exists; it does not wait for the next backup. One drill runs at a time, and after a drill that did not pass the next waits `BACKUP_RETRY_SECONDS`. The rules are checked by `deploy/backup/test/` (`rules.sh`, `retention.sh`, `scheduler.sh`), which the nightly workflow runs inside the backup container.
  - *Restore.* One transaction (`--single-transaction`). A target is non-empty when it holds anything outside the system schemas: a relation, a function, a type or a further schema. With `--force` only the backup's own tables are compared, since the target may keep others. A restore is bounded by `BACKUP_TIMEOUT_SECONDS` like a backup and a drill; one the limit ends is rolled back.
- **Off-server target (decided by Mihailo, 2026-12-18)**: S3-compatible object storage at a different company from the VPS provider, for example Backblaze B2 or Cloudflare R2 (spec FR-027). The copy step is a pluggable command (for example `rclone copy` or `scp`) so the choice does not change the rest of the design. Off-server copies are encrypted before upload (for example with `age`) once a target is chosen; the key is kept off the server.

## R9. CI

- **Decision**: GitHub Actions in the new `thechosen8/platform` repository. Workflow `ci.yml` on pull requests and pushes to `main`: install (frozen lockfile), typecheck, boundaries, lint, unit tests, then a matrix job `runtime: [bun, node]` running the server integration tests against PostgreSQL and Redis service containers. Workflow `nightly.yml`: builds both server images and runs a Compose smoke test (stack up, health check over the internal network). Other features add their nightly jobs (for example the 10,000-match simulation from 002) to `nightly.yml`.
- **Rationale**: The repository is on GitHub; Actions needs no extra service. The matrix gives "green on both runtimes" as two named checks.
- **Alternatives considered**: Self-hosted runner on the VPS (load on the production server); another CI service (extra account).
- **Check at install time**: action versions (`actions/checkout`, `oven-sh/setup-bun`, `actions/setup-node`), pinned by commit SHA.

## R10. Configuration and secrets

- **Decision**: Each app validates its environment at startup with a Zod schema in `src/env.ts` and exits with the missing variable names. `deploy/.env.example` lists every variable with a comment; the real `deploy/.env` is git-ignored and lives only on the server.
- **Rationale**: FR-018. Zod is already the project's schema library (protocol, draft section 3).
- **Alternatives considered**: Docker secrets files (more setup for a single-server deployment; revisit if the threat model needs it).

## R11. Native-client readiness of the web app (shell route only)

- **Context**: Store apps for iOS and Android may come later as a native client, whether a rewrite in another framework (currently the owner's most likely choice, with a game framework chosen later) or a shell around the web interface. The constraints that hold for both routes (token sessions, token connections, origin allow-list, a language-neutral protocol) are in 003 and 004.
- **Decision (relevant only to the shell route)**: Keep the game shell (lobby, match and settings screens) free of server-only load functions so it could also be built as static files (for example with SvelteKit's static adapter) and run without the server-side renderer; public pages stay server-rendered. Shell routes fetch data from `/api` through the typed client, not through `+page.server.ts`.
- **Rationale**: A shell bundles the interface and cannot depend on the server renderer. The discipline costs nothing now; no task is added, and a static build is added only if the shell route is chosen.
