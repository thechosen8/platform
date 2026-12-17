#!/bin/sh
set -eu

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "Usage: /backup/restore.sh <takenAt> <target-db> [--force]" >&2
  exit 1
fi

TAKEN_AT="$1"
TARGET_DB="$2"
FORCE="false"
if [ "${3:-}" = "--force" ]; then
  FORCE="true"
elif [ "$#" -eq 3 ]; then
  echo "Unknown option: $3" >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-/backups}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"

if [ -z "${POSTGRES_PASSWORD:-}" ]; then
  echo '{"level":"error","msg":"restore_failed","error":"Missing required environment variable: POSTGRES_PASSWORD"}' >&2
  exit 1
fi
export PGPASSWORD="$POSTGRES_PASSWORD"

STEM=$(echo "$TAKEN_AT" | tr -d ':')
MANIFEST_PATH="${BACKUP_DIR}/${STEM}.json"
if [ ! -f "$MANIFEST_PATH" ]; then
  echo "Backup manifest not found for ${TAKEN_AT}" >&2
  exit 1
fi

DUMP_FILE=$(jq -r '.file' "$MANIFEST_PATH")
EXPECTED_SHA=$(jq -r '.sha256' "$MANIFEST_PATH")
EXPECTED_SCHEMA=$(jq -r '.schemaVersion // ""' "$MANIFEST_PATH")
DUMP_PATH="${BACKUP_DIR}/${DUMP_FILE}"

if [ ! -f "$DUMP_PATH" ]; then
  echo "Backup dump file missing: ${DUMP_FILE}" >&2
  exit 1
fi

ACTUAL_SHA=$(sha256sum "$DUMP_PATH" | awk '{print $1}')
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "Checksum mismatch for ${DUMP_FILE}" >&2
  exit 1
fi

# Refuse to restore into a non-empty database unless --force is supplied (FR-029).
EXISTING_TABLES=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" -X -At -c \
  "SELECT count(*) FROM pg_tables WHERE schemaname IN ('public', 'drizzle');")

if [ "${EXISTING_TABLES:-0}" -gt 0 ] && [ "$FORCE" != "true" ]; then
  echo "Refusing to restore into non-empty database '${TARGET_DB}' (${EXISTING_TABLES} tables exist). Pass --force to override." >&2
  exit 1
fi

if [ "$FORCE" = "true" ]; then
  pg_restore -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" --clean --if-exists --no-owner --no-privileges "$DUMP_PATH"
else
  pg_restore -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" --no-owner --no-privileges "$DUMP_PATH"
fi

# Verify restored schemaVersion and per-table rowCounts match the manifest.
RESTORED_SCHEMA=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" -X -At -c \
  "SELECT COALESCE((SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 1), '');" 2>/dev/null || echo "")

if [ "$RESTORED_SCHEMA" != "$EXPECTED_SCHEMA" ]; then
  echo "Schema version mismatch after restore: expected '${EXPECTED_SCHEMA}', got '${RESTORED_SCHEMA}'" >&2
  exit 1
fi

for tbl in $(jq -r '.rowCounts | keys[]' "$MANIFEST_PATH"); do
  expected_cnt=$(jq -r --arg t "$tbl" '.rowCounts[$t]' "$MANIFEST_PATH")
  actual_cnt=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" -X -At -c \
    "SELECT count(*) FROM public.\"${tbl}\";")
  if [ "$actual_cnt" != "$expected_cnt" ]; then
    echo "Row count mismatch on table '${tbl}': expected ${expected_cnt}, got ${actual_cnt}" >&2
    exit 1
  fi
done

echo "{\"level\":\"info\",\"msg\":\"restore_completed\",\"takenAt\":\"${TAKEN_AT}\",\"targetDb\":\"${TARGET_DB}\",\"schemaVersion\":\"${RESTORED_SCHEMA}\"}"
