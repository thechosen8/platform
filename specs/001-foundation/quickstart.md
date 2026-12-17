# Quickstart: Foundation

**Feature**: 001-foundation | **Date**: 2026-12-17

Validation guide for milestone M0. Running sections B, C and D for real and recording the results is the acceptance check (spec SC-001). Command names are defined in [contracts/operations.md](./contracts/operations.md).

## A. Prerequisites

- Developer machine: Git, Node 24.18.0 or newer (the floor in the root `package.json`; `bun run boundaries` needs it), Bun (install at the start of this milestone; record the version), Docker Desktop or Docker Engine with Compose.
- Server: a Linux VPS with Docker Engine and Compose, ports 80 and 443 open, DNS `A`/`AAAA` records for the domain pointing at it.
- Machine load: before running the Compose stack locally, check free RAM (about 2 GB free is the floor); stop the stack and remove its volumes when done.

## B. Developer checks (Stories 1 and 2)

```bash
git clone git@github.com:thechosen8/platform.git && cd platform
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run boundaries
```

Expected: every command exits 0. `bun run test` includes the conquest rules and bots suites and the server integration tests on Bun and Node.

Boundary check (Story 2), on a scratch branch:

1. In `packages/db/src/schema.ts` (any non-game package works) add `import '@chosen8/conquest-rules'` and run `bun run boundaries`: fails naming the rule.
2. In `apps/server/src/app.ts` add `Bun.version`: the lint rule fails naming the file and line.
3. Revert both; the check passes. Delete the scratch branch.

CI (Stories 1 and 2): open a pull request with a deliberately failing test; the `ci` workflow shows `test (bun)` and/or `test (node)` failing. Close the PR and delete its branch.

## C. Stack with HTTPS (Stories 3 and 4)

On the server:

```bash
cd platform/deploy
cp .env.example .env    # fill DOMAIN, ACME_EMAIL, SERVER_RUNTIME=bun, passwords
docker compose up -d
docker compose ps       # all services healthy, migrate exited 0
curl -sS https://$DOMAIN/api/health
curl -sSI http://$DOMAIN/ | head -1   # 301/308 to https
```

Expected: health returns `200` with `"status":"ok"` and `"runtime":"bun"` within 10 minutes of `up`.

Further checks:

- `docker compose stop postgres`; within 30 s health returns `503` naming `database`; `docker compose start postgres`; health returns to `ok`.
- Set `SERVER_RUNTIME=node`, `docker compose up -d server`; health returns `"runtime":"node"` (SC-007: time it).
- `docker compose run --rm migrate` a second time reports nothing to apply.
- Remove one variable from `.env` and recreate `server`: Compose refuses and names the variable, and the running container is left as it was. Started without it directly (`docker run` on the image), the service exits and its log names the variable, never a value. Restore `.env`.

## D. Backup and restore (Story 5)

```bash
docker compose exec backup /backup/backup.sh
docker compose exec backup /backup/list.sh
docker compose exec postgres createdb -U postgres restore_check
docker compose exec backup /backup/restore.sh <takenAt> restore_check
docker compose exec backup /backup/drill.sh
curl -sS https://$DOMAIN/api/health   # backup.state "ok" once an off-server copy exists
docker compose exec postgres dropdb -U postgres restore_check
```

Expected: the restore reports matching schema version and row counts for every table; the drill records `ok: true`; the scratch database is dropped afterwards. Restoring into the non-empty live database without `--force` is refused.

## E. Recording the acceptance check

Record in the PR that closes this milestone: date, server size, Bun and Node versions, the health response, the CI run links for both runtimes, and the drill result file.
