# Data Model: Foundation

**Feature**: 001-foundation | **Date**: 2026-12-17

This feature stores almost no application data. It defines the records that make schema versions and backups checkable.

## MigrationRecord

Stored in the database by the migration tool (Drizzle's ledger table; exact table name confirmed at install time).

| Field | Type | Rules |
|---|---|---|
| `id` | integer, ascending | Assigned by the tool; order of application. |
| `hash` | text | Checksum of the migration file; a changed file after application is an error. |
| `created_at` | bigint (epoch ms) | The migration's `when` from the journal, which is Drizzle's own convention: its tooling compares this value with the journal to decide what is applied, so the ledger stays readable by it. The time of applying is in the migrate job's log. (Changed 2026-12-17 in the review of PR #23; it said "when the migration was applied".) |

- The ordered list of records is the schema version. The latest `hash` is copied into every backup manifest as `schemaVersion`.
- Records are only ever appended; a migration is never edited after it reaches `main`.

## BackupManifest

A JSON file stored next to each dump (`<timestamp>.dump` and `<timestamp>.json`) in the backup volume and in the off-server copy.

| Field | Type | Rules |
|---|---|---|
| `takenAt` | ISO 8601 UTC string | Start of the dump transaction. Also the file name stem. |
| `file` | string | Dump file name. |
| `sizeBytes` | integer | > 0. |
| `sha256` | hex string, 64 chars | Of the dump file. |
| `schemaVersion` | string | Latest migration hash at dump time. |
| `rowCounts` | object: table name -> integer | Counted inside the same transaction as the dump; every table in the public schema. |
| `generation` | `daily` \| `weekly` | `weekly` for any backup taken on a Sunday (UTC), whoever started it; `daily` otherwise. Used for retention. |
| `offsite` | `null` \| `{ target, copiedAt }` \| `{ target, copiedAt: null, error }` | `null` when no copy is configured or none was made yet; `copiedAt` is a time once copied; `error` when the copy failed. `target` is the label of `BACKUP_OFFSITE_TARGET`, never an address. |

As built (PR #29):

- File names: the stem is `takenAt` without colons (`2026-12-18T020004Z`). Only `<stem>.dump` with `<stem>.json` is a backup. A **whole backup** is a valid manifest named after its `takenAt` with its dump present; only a whole backup counts for the schedule, retention, the drill and `lastBackupAt`.
- Other files in the volume: `backup-error.json` (`{ at, error }`, written by a failed run, removed by the next good one, possibly empty when the volume is full); `drill-latest.json` and `drill-<ranAt without colons>.json`; the lock files `.backup.lock`, `.drill.lock`, `.restore.lock` (empty, they stay); hidden work files (`.…tmp`, `.offsite.*`), removed at the next start. Checks for half-written files leave the lock files out.
- `takenAt` is the start of the dump transaction as PostgreSQL reports it; rows written while the backup waits on a lock are in neither the counts nor the dump.

Retention: one generation per day (the newest whole backup of the day; a second backup on the same day replaces the first, also when only the first had its off-server copy, which stays off the server while the status reports `failing` until the new copy works); keep the newest 7 days with a `daily` and the newest 4 with a `weekly`; prune only after a new dump has been written and verified. A manifest without its dump, an unreadable manifest and a dump without a manifest hold no day's place and are removed once older than 28 days (`backup_pruned_unreadable`).

## DrillResult

A JSON file `drill-latest.json` (and a dated history file) in the backup volume.

| Field | Type | Rules |
|---|---|---|
| `ranAt` | ISO 8601 UTC string | |
| `backup` | string | `takenAt` of the dump restored. |
| `ok` | boolean | |
| `checks` | object | `{ checksum: boolean, schemaVersion: boolean, rowCounts: boolean }` |
| `error` | string \| null | Reason when `ok` is false. |

## Derived: BackupStatus (on the health endpoint)

Computed by the server from the latest manifest and drill result (see [contracts/operations.md](./contracts/operations.md)).

| State | Condition |
|---|---|
| `ok` | Neither of the below. |
| `stale` | Not `failing`, and: no backup, the newest is older than 26 h, no drill has run, or the latest drill is older than 8 days. |
| `failing` | The volume cannot be listed; the newest manifest is not a whole backup (unreadable, not named after its `takenAt`, dump missing); its checksum is not a SHA-256; its `offsite` has no `copiedAt` (including no copy configured, FR-027); `backup-error.json` is unreadable, or as new as the newest backup, or there is no backup; `drill-latest.json` is unreadable or says the drill failed. |

`lastBackupAt` is the `takenAt` of the newest whole backup, with or without its copy.
