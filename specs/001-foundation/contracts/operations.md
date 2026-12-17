# Operations Contract: Foundation

**Feature**: 001-foundation | **Date**: 2026-12-17

The interfaces this feature exposes to the operator, to monitoring and to other features' code. Names of scripts and variables are fixed here; later features may add variables but not rename these.

## 1. Health endpoint

`GET /api/health` (through the proxy, and directly on the server's internal port for container health checks).

Response `200` when `status` is `ok`, `503` otherwise. Body:

```json
{
  "status": "ok",
  "runtime": "bun",
  "version": "0.1.0+<git sha>",
  "checks": {
    "database": { "ok": true, "latencyMs": 3 },
    "cache":    { "ok": true, "latencyMs": 1 }
  },
  "backup": {
    "state": "ok",
    "lastBackupAt": "2026-12-18T02:00:04Z",
    "lastDrillAt": "2026-12-14T03:00:10Z",
    "lastDrillOk": true
  }
}
```

- `status` is `ok` only when `database` and `cache` are both ok. Each check times out after 2 s; checks are refreshed at most every 5 s and cached in between, so the endpoint cannot be used to load the database.
- `backup.state` is `ok`, `stale` or `failing` (see [data-model.md](../data-model.md), BackupStatus). It is reported but does **not** change `status`, so a fresh stack with no backup yet is still healthy and the container is not restarted for a backup problem. External monitoring alerts on `backup.state != "ok"`.
- The body never contains secrets, connection strings or host names.

## 2. Environment variables

Listed in `deploy/.env.example`. Missing required values stop the service at startup with the variable's name in the log (FR-018).

| Variable | Used by | Required | Meaning |
|---|---|---|---|
| `DOMAIN` | caddy | yes | Public domain, for example `chosen8.com`. |
| `ACME_EMAIL` | caddy | yes | Contact address for the certificate authority. |
| `SERVER_RUNTIME` | compose | yes | `bun` or `node`; selects the server image tag. |
| `DATABASE_URL` | server, worker, migrate | yes | PostgreSQL connection string (internal network). |
| `MIGRATIONS_FOLDER` | migrate | no | Another folder of migrations for the migrate command, used by its tests. The stack never sets it; the image runs the migrations it was built with. |
| `POSTGRES_PASSWORD` | postgres, backup | yes | Database superuser password. |
| `REDIS_URL` | server, worker | yes | Redis connection string (internal network). |
| `PORT` | server, web | no | Listen port for a run outside the stack; defaults 3000 (server) and 3001 (web). In the stack the Compose file sets these two ports and the proxy routes to them, so `PORT` is not in `.env`. |
| `API_URL` | web | yes in the stack | Where the web app reaches the server for its own calls while it renders a page (003): `http://server:3000` in the Compose file, not in `.env`. |
| `ADDRESS_HEADER`, `XFF_DEPTH`, `PROTOCOL_HEADER`, `HOST_HEADER` | web | set by the Compose file | The headers in which the web app reads the client address and the public origin from the proxy: `x-forwarded-for` at depth 1, `x-forwarded-proto`, `x-forwarded-host`. The proxy replaces whatever a client sent in them. The web app passes the address on to the server, which limits guest creation by it, and refuses a request that changes something unless its `Origin` is that public origin. Not in `.env`; a run without the proxy leaves them unset. |
| `HOST` | server | no | Address the server binds to. Unset in the stack, where it listens on every interface of its container; tests set `127.0.0.1`. |
| `LOG_LEVEL` | server, worker | no | `info` by default. |
| `AUTH_SECRET` | server | yes | Signs session cookies and tokens: a random value of at least 32 characters. Empty in `.env.example` on purpose; the server refuses a blank or placeholder value. Changing it signs everyone out. |
| `ALLOWED_ORIGINS` | server | yes | Origins allowed to send requests that change something, comma-separated, the site's own first. Each is exactly what a browser sends as `Origin`; `https` only, plain `http` for this machine alone. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | server | no, both or neither | Google sign-in is offered only when both are set. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | server | no, both or neither | Discord sign-in is offered only when both are set. |
| `SMTP_HOST` | server | yes | Mail server for verification, password reset and email-change notices: a host name or an IP address. The development overlay points it at the local Mailpit. |
| `SMTP_PORT` | server | no | 587 by default. |
| `SMTP_SECURE` | server | no | `true` for TLS from the first byte (port 465); `false` by default: the connection starts in clear and is upgraded with STARTTLS before anything is sent. |
| `SMTP_REQUIRE_TLS` | server | no | `true` by default: no mail leaves over a connection that is not encrypted. `false` only for a mail server without TLS on the stack's own network; the development overlay sets it for Mailpit. Refused together with a login, and `deploy/compose.yaml` does not pass it on, so the production stack cannot switch it off. |
| `SMTP_USER`, `SMTP_PASSWORD` | server | no, both or neither | Login for the mail server. |
| `MAIL_FROM` | server | yes | Sender of every message: an address, or `Name <address>`. |
| `NODE_ENV` | server | no | The images set `production`. Only `development` or `test`, with no mail login and without `SMTP_SECURE`, lets the server use the development mailer, which sends without TLS to the local Mailpit. |
| `MIN_ACCOUNT_AGE` | server | no | Age in years a person confirms at sign-up; 16 by default (003 FR-030, the owner's decision). |
| `ROOM_TOOL_GAMES` | server | no | Only the exact value `1` lets a room be made for a game registered for tools, such as the reference game (004 research R15); any other value is off. The development overlay and the tests set it; `deploy/compose.yaml` does not pass it on, so the production stack cannot switch it on. |
| `NODE_ID` | server | no | This process among the servers: a segment of the match socket's path and the value of the room directory (004). `a` by default; 1 to 16 lower-case letters and digits. |
| `TERMS_VERSION`, `PRIVACY_VERSION` | server | no | Version labels recorded with each acceptance; `draft-1` by default. Change one whenever its text changes. |
| `BACKUP_TIME_UTC` | backup | no | `02:00` by default; `HH:MM` with two digits each, anything else and the service refuses to start. The scheduled backup runs once this time has passed and the day (UTC) has no whole backup taken at or after it. |
| `BACKUP_TIMEOUT_SECONDS` | backup | no | `7200` by default. The longest one backup, one drill or one restore by hand may take; past it the run ends with `time_limit_exceeded`. |
| `BACKUP_RETRY_SECONDS` | backup | no | `3600` by default. Wait before a failed scheduled backup, or a drill that did not pass, is tried again. Not in `compose.yaml` or `.env.example`. |
| `BACKUP_OFFSITE_CMD` | backup | no | Command that copies a file off the server, called once per file as `sh -c "$BACKUP_OFFSITE_CMD" backup-offsite <path>` (the path is `$1`; its file name, `<stem>.dump.age` then `<stem>.json.age`, is the one to keep). Exit 0 means copied; output is discarded; it runs in the backup container as `postgres`. Empty means no off-server copy and `backup.state` reports `failing` once a backup exists (FR-027). |
| `BACKUP_OFFSITE_TARGET` | backup | no | `offsite` by default. A label written to the manifest's `offsite.target`: 1 to 64 letters, digits, `.`, `-` or `_`. Never an address. |
| `BACKUP_ENCRYPTION_RECIPIENT` | backup | when `BACKUP_OFFSITE_CMD` is set | An `age` recipient (public key) used to encrypt off-server copies. |
| `BACKUP_DIR` | backup, server | no | `/backups` by default; mounted read-only in the server, which reads the backup status from it. |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGCONNECT_TIMEOUT` | backup | no | `postgres`, `5432`, `postgres`, `chosen8`, `10` seconds. |
| `HEARTBEAT_FILE` | backup | no | `/tmp/backup-heartbeat` by default; written at least every 30 s while idle and every 5 s during a backup or drill. The container's health check reads it. |

Test-only settings read by `deploy/backup/schedule.sh`, never in `compose.yaml`: `SCHEDULE_TICK_SECONDS` (the nightly stack sets 86400 so its scheduler stays idle), `BACKUP_SCRIPT_DIR` and `SCHEDULE_RULES_ONLY`.

## 3. Runtime adapter (server code)

```ts
// apps/server/src/runtime/adapter.ts
import type { Hono } from 'hono';

export interface RuntimeAdapter {
  readonly name: 'bun' | 'node';
  /** Start listening; resolves when the port is bound. */
  serve(app: Hono, port: number): Promise<{ close(): Promise<void> }>;
  /** Hono middleware that upgrades a request to a WebSocket (used by 004). */
  upgradeWebSocket: unknown; // exact type taken from Hono's helper; confirmed at install time
}
```

- `bun.ts` and `node.ts` are the only implementations. `bun.ts` is the only file in the repository allowed to reference the `Bun` global (FR-010).
- `main.ts` chooses the adapter from `SERVER_RUNTIME` (or from the runtime it detects when the variable is unset in development).

## 4. Commands

Root scripts (developer):

| Command | Does |
|---|---|
| `bun install --frozen-lockfile` | Install all workspaces; fails if the lockfile would change. |
| `bun run typecheck` | Typecheck every workspace. |
| `bun run test` | Every workspace's tests, two workers at most. |
| `bun run boundaries` | dependency-cruiser and the runtime-global lint rule. |
| `bun run db:generate` | Generate a SQL migration from schema changes. |
| `bun run db:migrate` | Apply pending migrations to `DATABASE_URL`. |

Deployment (operator, from `deploy/`):

| Command | Does |
|---|---|
| `docker compose up -d` | Start the stack; `migrate` runs first, `server` and `worker` start after it succeeds. |
| `docker compose exec backup /backup/backup.sh` | Take a backup now. |
| `docker compose exec backup /backup/list.sh` | List backups with date, size and checksum status. |
| `docker compose exec backup /backup/restore.sh <takenAt> <target-db> [--force]` | Restore a backup; refuses a non-empty target without `--force`. |
| `docker compose exec backup /backup/drill.sh` | Run the restore drill now. |

Backup commands (as built in wave 6, PR #29):

- Every script prints JSON lines. A failure prints `backup_failed`, `drill_failed` or `restore_failed` with an `error` reason: `database_auth_failed`, `database_unreachable`, `database_connection_lost`, `no_space_left`, `read_only_volume`, `time_limit_exceeded`, `interrupted` (exit 130 or 143), `target_not_empty` (with `objects`), `target_unreachable`, `manifest_invalid`, `checksum_mismatch`, `row_count_mismatch`, `offsite_copy_failed`.
- One run of each kind at a time, held by a kernel lock (`flock`) on `.backup.lock`, `.drill.lock` or `.restore.lock` in the volume; the lock ends with its process, so there is never a stale lock. A refused run prints `backup_already_running`, `drill_already_running` or `restore_already_running`, exits 1 and records nothing.
- `restore.sh` counts a target as not empty when it holds any relation, function, type or further schema outside the system schemas, and then refuses without `--force`.
- `list.sh` shows each backup's status (`OK`, `UNREADABLE`, `NO_MANIFEST`) and off-server state (`none`, `failed`, or the copy's time).
- The drill restores into a scratch database named `restore_drill_<14 digits of its start>_<pid>` and drops only databases so named.
- The scheduler takes the daily backup by the rule of `BACKUP_TIME_UTC`; a pending retry runs once its wait is over, whatever the time of day. A drill is due whenever a whole backup exists and the latest drill result is missing, unreadable, failed or older than 7 days, and on a Sunday once that day's backup exists; after a drill that did not pass, the next waits `BACKUP_RETRY_SECONDS` (`drill_retry_scheduled`). Its reasons are in [research.md](../research.md) R8.
