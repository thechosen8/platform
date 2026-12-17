#!/bin/sh
# Restores one listed backup into a database and checks it against the manifest.
#
#   /backup/restore.sh <takenAt> <target-db> [--force]
#
# The target must hold nothing outside the system schemas unless --force is given (FR-029). The
# restore is one transaction: it is applied whole or not at all. `restore_completed` is printed
# only after the schema version and the row count of every table match the manifest.
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

fail() {
  # $1: reason, then optional KEY VALUE pairs for the failure line
  _reason="$1"
  shift 1
  log_line error restore_failed error "$_reason" "$@" >&2 || printf '{"level":"error","msg":"restore_failed"}\n' >&2
  [ -z "${WORK_DIR:-}" ] || rm -rf "$WORK_DIR" 2>/dev/null || true
  exit 1
}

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
  fail unknown_option
fi

use_password || fail missing_POSTGRES_PASSWORD

STEM=$(printf '%s' "$TAKEN_AT" | tr -d ':')
is_stem "$STEM" || fail invalid_takenAt
MANIFEST="$BACKUP_DIR/$STEM.json"
[ -f "$MANIFEST" ] || fail manifest_not_found takenAt "$TAKEN_AT"
# A manifest that is not JSON, or has no row counts to check against, restores nothing.
manifest_valid "$STEM" || fail manifest_invalid takenAt "$TAKEN_AT"

EXPECTED_SHA=$(jq -r '.sha256' "$MANIFEST")
EXPECTED_SCHEMA=$(jq -r '.schemaVersion' "$MANIFEST")
DUMP_PATH="$BACKUP_DIR/$STEM.dump"
[ -f "$DUMP_PATH" ] || fail dump_file_missing takenAt "$TAKEN_AT"
ACTUAL_SHA=$(sha256sum "$DUMP_PATH" | awk '{print $1}') || fail dump_file_unreadable
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || fail checksum_mismatch takenAt "$TAKEN_AT"

WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/c8-restore.work.XXXXXX") || fail work_dir_failed
TOOL_ERR="$WORK_DIR/tool.err"
TOOL_OUT="$WORK_DIR/tool.out"
trap 'rm -rf "$WORK_DIR" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Anything at all outside the system schemas makes the target non-empty: tables, views,
# sequences and indexes of every schema, not only `public`.
RELATIONS=$(psql "$(conninfo "$TARGET_DB")" -X -q -At -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%';" \
  2>"$TOOL_ERR") || fail "$(classify_failure "$TOOL_ERR" target_unreachable)" targetDb "$TARGET_DB"
is_whole_number "$RELATIONS" || fail target_unreachable targetDb "$TARGET_DB"

if [ "$RELATIONS" -gt 0 ] && [ "$FORCE" != "true" ]; then
  fail target_not_empty targetDb "$TARGET_DB" relations "$RELATIONS" hint "pass --force to restore over it"
fi

if [ "$FORCE" = "true" ]; then
  pg_restore -d "$(conninfo "$TARGET_DB")" --single-transaction --clean --if-exists --no-owner --no-privileges "$DUMP_PATH" \
    >/dev/null 2>"$TOOL_ERR" || fail "$(classify_failure "$TOOL_ERR" pg_restore_failed)" targetDb "$TARGET_DB"
else
  pg_restore -d "$(conninfo "$TARGET_DB")" --single-transaction --no-owner --no-privileges "$DUMP_PATH" \
    >/dev/null 2>"$TOOL_ERR" || fail "$(classify_failure "$TOOL_ERR" pg_restore_failed)" targetDb "$TARGET_DB"
fi

# The restored schema version and the row count of every table, against the manifest.
printf '%s\n%s\n' "$SCHEMA_VERSION_SQL" "$ROW_COUNT_SQL" >"$WORK_DIR/verify.sql" || fail work_dir_failed
psql "$(conninfo "$TARGET_DB")" -X -q -At -v ON_ERROR_STOP=1 -f "$WORK_DIR/verify.sql" >"$TOOL_OUT" 2>"$TOOL_ERR" \
  || fail "$(classify_failure "$TOOL_ERR" verification_query_failed)" targetDb "$TARGET_DB"

RESTORED_SCHEMA=$(first_marked 'SCHEMA:' "$TOOL_OUT")
[ "$RESTORED_SCHEMA" = "$EXPECTED_SCHEMA" ] || fail schema_version_mismatch targetDb "$TARGET_DB"

ACTUAL_COUNTS=$(counts_from_output "$TOOL_OUT") || fail row_count_missing targetDb "$TARGET_DB"
# With --force the target may keep tables the backup does not know; they are not the backup's to
# count. Without it the target was empty, so the two sets of tables must be the same.
if [ "$FORCE" = "true" ]; then
  COMPARE='.rowCounts as $expected | ($actual | with_entries(select(.key as $t | $expected | has($t)))) == $expected'
else
  COMPARE='.rowCounts == $actual'
fi
if ! jq -e --argjson actual "$ACTUAL_COUNTS" "$COMPARE" "$MANIFEST" >/dev/null 2>&1; then
  DIFFERING=$(jq -r --argjson actual "$ACTUAL_COUNTS" '
    .rowCounts as $expected
    | [($expected | keys[]), ($actual | keys[])] | unique
    | map(select(. as $t | $expected[$t] != $actual[$t])) | join(", ")
  ' "$MANIFEST" 2>/dev/null || true)
  fail row_count_mismatch targetDb "$TARGET_DB" tables "$DIFFERING"
fi

TABLES=$(jq '.rowCounts | length' "$MANIFEST")
log_line info restore_completed takenAt "$TAKEN_AT" targetDb "$TARGET_DB" schemaVersion "$RESTORED_SCHEMA" tables "$TABLES"
