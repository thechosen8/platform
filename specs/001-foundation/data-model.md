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
| `generation` | `daily` \| `weekly` | Weekly = the Sunday dump; used for retention. |
| `offsite` | object `{ target: string, copiedAt: string } \| null` | `null` until the copy succeeds. |

Retention: keep the newest 7 `daily` and the newest 4 `weekly`; prune only after a new dump has been written and verified.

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
| `ok` | Latest manifest younger than 26 h, checksum present, latest drill `ok`. |
| `stale` | No manifest, or latest manifest older than 26 h. |
| `failing` | Latest drill not `ok`, or latest backup run recorded an error. |
